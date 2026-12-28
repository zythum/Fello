import type { AddressInfo } from "net";
import { createServer, type Server } from "http";
import { WebSocketServer, type WebSocket } from "ws";
import { randomBytes, createHash } from "crypto";
import { networkInterfaces } from "os";
import { basename, join } from "path";
import { createReadStream, type Stats } from "fs";
import { readFile, stat } from "fs/promises";
import { parseFileRoute, serveRoute } from "./file-routes";
import type { FelloIPCSchema } from "../shared/schema";
import { buildWebUIAuthErrorHtml } from "../shared/webui-auth-error-html";
import { getLanguage, t } from "./i18n";
import { extractErrorMessage } from "./utils";
import * as mimeTypes from "mime-types";
import type { BackendHandlers } from "./types";

// ── Static asset caching ─────────────────────────────────────────────

/**
 * 只有「文件名里带内容哈希」的构建产物才允许长缓存：内容一变文件名就变，
 * 旧 URL 永远不会再返回新内容，所以不会出现「发版后浏览器还在跑旧代码」。
 * 固定名字的文件（index.html 等）必须每次协商。
 * 判据故意写得保守：匹配不上就按不可长缓存处理（只是多一次协商，不会出错）。
 */
const CONTENT_HASHED_NAME_RE = /[-.][A-Za-z0-9_-]{6,}\.[a-z0-9]{2,5}$/;

/**
 * 非内容哈希命名的文件用「内容 MD5」做 ETag。打包进 app.asar 后，asar 内所有文件的
 * mtime 都是同一个值（实测等于 app.asar 的 mtime），而 index.html 每次发版的字节数
 * 几乎不变，size+mtime 很容易撞车 —— 一旦撞车浏览器就永远拿到旧 index.html。
 * 超过这个大小退回 size+mtime，避免每次协商都整份读文件。
 */
const CONTENT_ETAG_MAX_BYTES = 2 * 1024 * 1024;

/** 内容哈希命名 → 浏览器端永久缓存；private 避免被代理/隧道边缘等共享缓存留存。 */
const IMMUTABLE_CACHE_CONTROL = "private, max-age=31536000, immutable";
/** 固定名字的文件 → 每次都要协商（可用 304 省流量，但不能省掉校验）。 */
const REVALIDATE_CACHE_CONTROL = "no-cache";

/**
 * WebSocket 心跳间隔：定期发协议层 ping（浏览器自动回 pong）。
 * 既用来清掉已经死掉的连接（触发浏览器 onclose，由前端提示重新连接），
 * 也给隧道 / 代理持续的保活流量，减少空闲超时把连接掐掉。
 */
const WS_HEARTBEAT_INTERVAL_MS = 25_000;

/**
 * `index.html` 里只有 WebUI 需要的 `<head>` 内容的占位符。桌面端用 `loadFile` 直接读这个
 * 文件，占位符只是一条注释；经本服务提供时才替换成下面的标记。
 */
const WEBUI_HEAD_PLACEHOLDER = "<!--fello:webui-head-->";
/**
 * PWA / Web Push：manifest 由本服务动态生成（带当前 token），所以要带凭据去取。
 * iOS 添加到主屏幕需要 apple-touch-icon。
 */
const WEBUI_HEAD_MARKUP = [
  '<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials" />',
  '<link rel="apple-touch-icon" href="/apple-touch-icon.png" />',
].join("\n    ");

// ── Types ────────────────────────────────────────────────────────────

export interface WebUIModule {
  broadcastEvent: <K extends keyof FelloIPCSchema["events"]>(
    channel: K,
    payload: FelloIPCSchema["events"][K],
  ) => boolean;
  start: (options?: { port?: number; token?: string }) => Promise<{ url: string }>;
  stop: () => void;
  getStatus: () => { enabled: boolean; url: string | null };
  /**
   * 供 tunnel 模块读取监听端口与访问 token（不经过 IPC 暴露）。
   * dev 下返回的是 Vite dev server 端口：页面由 Vite 提供，/ws 与文件路由再由 Vite 代理回本服务。
   */
  getAccessInfo: () => { enabled: boolean; port: number | null; token: string | null };
  setHandlers: (handlers: BackendHandlers) => void;
}

// ── Factory ──────────────────────────────────────────────────────────

export function createWebUIModule(): WebUIModule {
  let backendHandlers: BackendHandlers | null = null;

  let httpServer: Server | null = null;
  let wss: WebSocketServer | null = null;
  let currentToken: string | null = null;
  let isEnabled = false;

  const connectedClients = new Set<WebSocket>();
  const clientIdsBySocket = new WeakMap<WebSocket, string>();

  /**
   * 断线后延迟回收终端：WebUI 断线多半只是隧道 / 网络抖动，或者用户切到别的 App 一会儿
   * 再切回来（移动端页面被后台挂起，重连可能拖好几分钟），客户端都会自动重连。
   * 立刻杀终端会变成「只是掉了一下线，终端全没了」。同一个 clientId 在宽限期内
   * 重新连上就取消回收。
   */
  const TERMINAL_RECONNECT_GRACE_MS = 15 * 60_000;
  const pendingTerminalKills = new Map<string, ReturnType<typeof setTimeout>>();

  const COOKIE_NAME = "fello_token";

  /** 是否还有存活连接属于这个 clientId（重连后的新 socket 也算）。 */
  function hasLiveClient(clientId: string): boolean {
    for (const socket of connectedClients) {
      if (clientIdsBySocket.get(socket) === clientId) return true;
    }
    return false;
  }

  function cancelPendingTerminalKill(clientId: string): void {
    const timer = pendingTerminalKills.get(clientId);
    if (timer === undefined) return;
    clearTimeout(timer);
    pendingTerminalKills.delete(clientId);
  }

  function scheduleTerminalKill(clientId: string): void {
    cancelPendingTerminalKill(clientId);
    const timer = setTimeout(() => {
      pendingTerminalKills.delete(clientId);
      // 宽限期里同一个客户端又连上了：终端保持存活。
      if (hasLiveClient(clientId)) return;
      void backendHandlers?.killTerminalsByClient({ clientId }, { transport: "internal" });
    }, TERMINAL_RECONNECT_GRACE_MS);
    pendingTerminalKills.set(clientId, timer);
  }

  /** Extract token from Cookie header. */
  function getTokenFromCookie(req: {
    headers: Record<string, string | string[] | undefined>;
  }): string | null {
    const cookieHeader = req.headers["cookie"];
    if (!cookieHeader) return null;
    const cookies = (Array.isArray(cookieHeader) ? cookieHeader.join("; ") : cookieHeader).split(
      ";",
    );
    for (const cookie of cookies) {
      const [name, ...rest] = cookie.trim().split("=");
      if (name === COOKIE_NAME) {
        return rest.join("=") || null;
      }
    }
    return null;
  }

  /** Check whether the request carries a valid token (via cookie or query param). */
  function isAuthenticated(
    req: { headers: Record<string, string | string[] | undefined> },
    url: URL,
  ): boolean {
    const fromCookie = getTokenFromCookie(req);
    if (fromCookie && fromCookie === currentToken) return true;
    const fromQuery = url.searchParams.get("token");
    if (fromQuery && fromQuery === currentToken) return true;

    // ── Dev mode: Vite serves the page, use refer for Auth ──
    if (process.env.ELECTRON_RENDERER_URL) {
      const referer = String(req.headers.referer);
      if (referer.startsWith(process.env.ELECTRON_RENDERER_URL)) {
        return true;
      }
    }
    return false;
  }

  function getLocalIP() {
    const nets = networkInterfaces();
    for (const name of Object.keys(nets)) {
      for (const net of nets[name] || []) {
        if (net.family === "IPv4" && !net.internal) {
          return net.address;
        }
      }
    }
    return "localhost";
  }

  function broadcastEvent<K extends keyof FelloIPCSchema["events"]>(
    channel: K,
    payload: FelloIPCSchema["events"][K],
  ): boolean {
    if (!isEnabled || !wss) return false;
    // Fast check: does any authenticated WS client exist?
    let hasClients = false;
    for (const client of connectedClients) {
      if (client.readyState === 1 /* OPEN */) {
        hasClients = true;
        break;
      }
    }
    if (!hasClients) return false;

    const message = JSON.stringify({ type: "event", channel, payload });
    for (const client of connectedClients) {
      if (client.readyState === 1 /* OPEN */) {
        client.send(message);
      }
    }
    return true;
  }

  async function start(options?: { port?: number; token?: string }): Promise<{ url: string }> {
    if (isEnabled && httpServer) {
      return { url: getWebUIUrl(httpServer.address()) };
    }

    stop();

    currentToken =
      options?.token && options.token.trim() !== ""
        ? options.token.trim()
        : randomBytes(16).toString("hex");

    httpServer = createServer(async (req, res) => {
      // CORS for dev environment
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");

      if (req.method === "GET" && req.url === "/favicon.ico") {
        res.writeHead(404);
        res.end("No Favicon");
        return;
      }

      if (req.method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
      }

      const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

      // ── Helper: write a 401 response ──────────────────────────────
      const unauthorized = () => {
        res.writeHead(401, { "Content-Type": "text/plain" });
        res.end("Unauthorized");
      };

      // 浏览器页面请求未通过 token 校验：返回可读的 HTML 错误页（非机器调用）
      const unauthorizedPage = () => {
        res.writeHead(401, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end(
          buildWebUIAuthErrorHtml({
            lang: getLanguage(),
            title: t("webUI.authErrorTitle"),
            body: t("webUI.authErrorBody"),
          }),
        );
      };

      // ── Authenticate all requests ─────────────────────────────────
      // Page requests (SPA routes served via index.html) must carry a valid
      // `?token=` in the URL — if valid, a session cookie is set so subsequent
      // asset requests (JS, CSS, project files, WebSocket) can authenticate via cookie.
      //
      // All non-page requests authenticate via cookie (or ?token= as fallback).
      const isPageRequest = url.pathname === "/";

      const tokenFromQuery = url.searchParams.get("token");

      if (isPageRequest) {
        // Page request: must have a valid ?token= in the URL (cookie is NOT accepted)
        if (!tokenFromQuery || tokenFromQuery !== currentToken) {
          unauthorizedPage();
          return;
        }
        // Valid token → set session cookie for subsequent requests
        res.setHeader(
          "Set-Cookie",
          `${COOKIE_NAME}=${tokenFromQuery}; Path=/; HttpOnly; SameSite=Lax`,
        );
      } else if (!isAuthenticated(req, url)) {
        // Non-page request (assets, project files): authenticate via cookie or ?token=
        unauthorized();
        return;
      }

      // Static assets and file routes are read-only. HEAD is used by FileDetail
      // for size/Content-Type preflight; other methods are not part of this API.
      const isHead = req.method === "HEAD";
      if (req.method !== "GET" && !isHead) {
        res.writeHead(405, { "Content-Type": "text/plain" });
        res.end("Method Not Allowed");
        return;
      }

      // ── PWA manifest ──
      // 动态生成：页面请求只认 URL 里的 ?token=（cookie 不算），所以 start_url 必须带上当前
      // token，从主屏幕图标打开才不会 401。不指定固定 --token 时重启会换 token，已安装的
      // 图标随之失效。
      if (url.pathname === "/manifest.webmanifest") {
        const manifest = {
          name: "Fello",
          short_name: "Fello",
          start_url: `/?token=${encodeURIComponent(currentToken ?? "")}`,
          scope: "/",
          display: "standalone",
          background_color: "#ffffff",
          theme_color: "#ffffff",
          icons: [
            { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
            { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
          ],
        };
        res.writeHead(200, {
          "Content-Type": "application/manifest+json; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end(isHead ? undefined : JSON.stringify(manifest));
        return;
      }

      // ── 统一文件服务路由 ──
      // 由 file-routes.ts 统一解析，支持:
      //   /project/<projectId>/<relativePath>
      //   /share/<projectId>/<sessionId>/<sharePath>
      {
        const route = parseFileRoute(url);
        if (route) {
          const ifNoneMatch = Array.isArray(req.headers["if-none-match"])
            ? req.headers["if-none-match"].join(", ")
            : (req.headers["if-none-match"] ?? null);
          const ifRange = Array.isArray(req.headers["if-range"])
            ? req.headers["if-range"].join(", ")
            : (req.headers["if-range"] ?? null);
          const result = await serveRoute(route, {
            range: req.headers.range,
            head: isHead,
            ifNoneMatch,
            ifRange,
          });
          const headers: Record<string, string> = {
            "Content-Type": result.mimeType,
            ...result.headers,
          };
          // Successful file responses use ETag + no-cache; errors must not be
          // cached, otherwise a newly created file can keep returning 404.
          if (!headers["Cache-Control"]) {
            headers["Cache-Control"] = "no-store";
            headers.Pragma = "no-cache";
            headers.Expires = "Thu, 01 Jan 1970 00:00:00 GMT";
          }
          res.writeHead(result.status, headers);
          if (isHead || result.status === 304) {
            res.end();
          } else if (result.stream) {
            // 分片流式回传：音视频拖动进度条时只读请求的那一段，不整份进内存。
            // 流中途出错（客户端提前断开等）直接销毁响应，避免挂着一个半截连接。
            result.stream.on("error", () => res.destroy());
            result.stream.pipe(res);
          } else {
            res.end(result.body ?? "");
          }
          return;
        }
      }

      // In prod, serve the static files from the renderer directory
      try {
        const isFile = url.pathname !== "/" && !url.pathname.endsWith("/");
        let reqPath = url.pathname;
        if (!isFile) {
          reqPath = "/index.html";
        }

        const baseDir = process.rendererPath;
        const indexHtmlPath = join(baseDir, "index.html");
        // /assets/* 只放构建产物，命中就是真的文件；没命中说明是旧版本留下的引用，
        // 必须 404 —— 绝不能回退成 index.html，否则这段 HTML 会被当成这个 JS/CSS
        // 缓存下来（长缓存），前端从此一直加载到一份 HTML。
        const isAssetPath = url.pathname.startsWith("/assets/");

        let filePath = join(baseDir, reqPath);

        let fileStat: Stats | null = await stat(filePath).catch(() => null);
        if (!fileStat || fileStat.isDirectory()) {
          if (isAssetPath) {
            res.writeHead(404, { "Content-Type": "text/plain", "Cache-Control": "no-store" });
            res.end("Not found");
            return;
          }
          // SPA 路由 / 目录请求回退到 index.html
          filePath = indexHtmlPath;
          fileStat = await stat(filePath).catch(() => null);
        }
        if (!fileStat) throw new Error(`renderer asset not found: ${reqPath}`);

        const mime = mimeTypes.lookup(filePath) || "application/octet-stream";

        // ── index.html：替换 WebUI 专属的 <head> 占位符 ──
        // 内容与磁盘上的预压缩文件不再一致，所以不走下面的 br / gzip 协商；
        // 文件只有几 KB，明文回传即可。
        if (filePath === indexHtmlPath) {
          const html = (await readFile(indexHtmlPath, "utf8")).replace(
            WEBUI_HEAD_PLACEHOLDER,
            WEBUI_HEAD_MARKUP,
          );
          const body = Buffer.from(html, "utf8");
          const etag = `"${createHash("md5").update(body).digest("hex")}"`;
          const validators = { ETag: etag, "Cache-Control": REVALIDATE_CACHE_CONTROL };
          if (req.headers["if-none-match"] === etag) {
            res.writeHead(304, validators);
            res.end();
            return;
          }
          res.writeHead(200, {
            "Content-Type": mime,
            ...validators,
            "Content-Length": String(body.length),
          });
          res.end(isHead ? undefined : body);
          return;
        }

        // ── Negotiate content encoding (brotli > gzip > identity) ──
        const acceptEncoding = (req.headers["accept-encoding"] as string) || "";
        let encoding: string | null = null;
        let encodedPath: string | null = null;
        let encodedStat: Stats | null = null;

        if (/\bbr\b/.test(acceptEncoding)) {
          const brPath = filePath + ".br";
          const brStat = await stat(brPath).catch(() => null);
          if (brStat?.isFile()) {
            encoding = "br";
            encodedPath = brPath;
            encodedStat = brStat;
          }
        }

        if (!encodedPath && /\bgzip\b/.test(acceptEncoding)) {
          const gzPath = filePath + ".gz";
          const gzStat = await stat(gzPath).catch(() => null);
          if (gzStat?.isFile()) {
            encoding = "gzip";
            encodedPath = gzPath;
            encodedStat = gzStat;
          }
        }

        // ── ETag / Cache-Control ──
        // 内容哈希命名的产物：文件名已经唯一标识内容，走 stat 生成的 ETag 即可，
        // 不必把上 MB 的文件读进内存（以前每个请求都算一次 MD5，且无法流式回传）。
        // 其余文件（index.html、SPA 回退）按内容算 ETag，保证内容一变就一定不会被 304
        // 掉——这是「发版后能及时更新」的关键，size+mtime 在 asar 里并不可靠。
        const actualPath = encodedPath ?? filePath;
        const servedStat = encodedStat ?? fileStat;
        const contentHashed = isAssetPath && CONTENT_HASHED_NAME_RE.test(basename(filePath));

        let etag: string;
        if (contentHashed || servedStat.size > CONTENT_ETAG_MAX_BYTES) {
          etag = `"${servedStat.size.toString(16)}-${Math.floor(servedStat.mtimeMs).toString(16)}"`;
        } else {
          const content = await readFile(actualPath);
          etag = `"${createHash("md5").update(content).digest("hex")}"`;
        }

        const validators: Record<string, string> = {
          ETag: etag,
          "Cache-Control": contentHashed ? IMMUTABLE_CACHE_CONTROL : REVALIDATE_CACHE_CONTROL,
          // 同一个 URL 会因 Accept-Encoding 返回 br / gzip / 原文三种实体，
          // 必须声明，否则共享缓存可能把 br 的实体回给不支持 br 的客户端。
          Vary: "Accept-Encoding",
        };
        if (encoding) validators["Content-Encoding"] = encoding;

        if (req.headers["if-none-match"] === etag) {
          res.writeHead(304, validators);
          res.end();
          return;
        }

        const headers: Record<string, string> = {
          "Content-Type": mime,
          ...validators,
          "Content-Length": String(servedStat.size),
        };
        res.writeHead(200, headers);
        if (isHead) {
          res.end();
          return;
        }
        // 流式回传，避免把上 MB 的 chunk 整份读进内存。
        createReadStream(actualPath)
          .on("error", () => res.destroy())
          .pipe(res);
      } catch (err) {
        console.error("WebUI request error:", err);
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("Not found");
      }
    });

    wss = new WebSocketServer({
      server: httpServer,
      // 唯一 WS 入口：前后端（含 dev 下经 Vite 代理）都连 /ws。
      path: "/ws",
      // 首屏 listSessions 就有数百 KB 明文 JSON（含各会话的 models/modes/usage 缓存），
      // 跨隧道时尤其贵；小消息（事件推送）不压缩，避免 CPU 开销。
      perMessageDeflate: { threshold: 1024 },
    });

    // path 不匹配时 ws 只是不处理，握手 socket 会一直挂着直到超时；直接销毁。
    httpServer.on("upgrade", (req, socket) => {
      const pathname = (req.url || "").split("?")[0];
      if (pathname !== "/ws") socket.destroy();
    });

    wss.on("connection", (ws, req) => {
      // Authenticate via cookie (browser sends it automatically) or ?token= fallback
      const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
      const token = url.searchParams.get("token") || getTokenFromCookie(req);

      if (token !== currentToken) {
        ws.close(4001, "Unauthorized");
        return;
      }

      connectedClients.add(ws);

      // 客户端把 clientId 放在 query 里：建连即可识别，重连后终端归属不变，
      // 也不必等一条 registerClient 请求才登记（registerClient 仍然兼容保留）。
      const initialClientId = url.searchParams.get("clientId");
      if (initialClientId) {
        clientIdsBySocket.set(ws, initialClientId);
        cancelPendingTerminalKill(initialClientId);
      }

      // 心跳：间隔内没有收到 pong 就判死并终止连接（浏览器会收到 onclose，前端据此提示）。
      let alive = true;
      const heartbeat = setInterval(() => {
        if (!alive) {
          clearInterval(heartbeat);
          ws.terminate();
          return;
        }
        alive = false;
        try {
          ws.ping();
        } catch {
          clearInterval(heartbeat);
          ws.terminate();
        }
      }, WS_HEARTBEAT_INTERVAL_MS);
      ws.on("pong", () => {
        alive = true;
      });

      ws.on("message", async (data) => {
        try {
          const msg = JSON.parse(data.toString());
          if (msg.type === "ping") {
            // 前端应用层心跳：确认这条连接还能双向往返（协议层 ping 浏览器不可见）。
            ws.send(JSON.stringify({ type: "pong" }));
            return;
          }
          if (msg.type === "request") {
            const { id, channel, params } = msg;
            try {
              if (channel === "registerClient") {
                const clientId = params?.clientId;
                if (typeof clientId === "string" && clientId.length > 0) {
                  clientIdsBySocket.set(ws, clientId);
                }
              }
              if (!backendHandlers) throw new Error("Handlers not initialized");
              const handler = (backendHandlers as Record<string, unknown>)[channel];
              if (typeof handler !== "function") {
                throw new Error(`Handler for ${channel} not found`);
              }
              const response = await handler(params, { transport: "webui" });
              ws.send(JSON.stringify({ type: "response", id, response }));
            } catch (err) {
              ws.send(JSON.stringify({ type: "response", id, error: extractErrorMessage(err) }));
            }
          }
        } catch (err) {
          console.error("WebUI WS message error:", err);
        }
      });

      ws.on("close", () => {
        clearInterval(heartbeat);
        connectedClients.delete(ws);
        const clientId = clientIdsBySocket.get(ws);
        if (!clientId) return;
        // WebUI 已被主动关闭：客户端不会再重连，不等宽限期直接回收终端。
        if (!isEnabled) {
          cancelPendingTerminalKill(clientId);
          void backendHandlers?.killTerminalsByClient({ clientId }, { transport: "internal" });
          return;
        }
        // 断线不立刻杀终端：客户端在宽限期内自动重连（同一 clientId）时终端保留。
        if (!hasLiveClient(clientId)) {
          scheduleTerminalKill(clientId);
        }
      });
    });

    // dev 下端口写死（Vite 配置写回 FELLO_WEBUI_PORT，Electron 子进程继承），
    // Vite 代理按同一个值转发；随机端口会让代理在 backend 启动前就固定成错误目标。
    let listenPort = 0;
    if (process.env.ELECTRON_RENDERER_URL) {
      // 端口由 Vite 配置写回 env（见 electron.vite.config.ts）；缺失时退回随机端口。
      const devPort = Number(process.env.FELLO_WEBUI_PORT);
      listenPort = Number.isInteger(devPort) && devPort > 0 ? devPort : 0;
      if (options?.port && options.port !== listenPort) {
        console.warn(
          `[webui] dev mode ignores custom port ${options.port}; listening on ${listenPort}.`,
        );
      }
    } else if (options?.port && options.port > 0) {
      listenPort = options.port;
    }

    return new Promise((resolve, reject) => {
      httpServer!.listen(listenPort, "0.0.0.0", () => {
        isEnabled = true;
        resolve({ url: getWebUIUrl(httpServer!.address()) });
      });
      httpServer!.on("error", reject);
    });
  }

  function stop() {
    isEnabled = false;
    currentToken = null;
    for (const client of connectedClients) {
      client.close();
    }
    connectedClients.clear();

    // 主动停止 WebUI 不会再有重连：不再等 15 分钟宽限期，立刻回收还在等回收的终端。
    for (const clientId of [...pendingTerminalKills.keys()]) {
      cancelPendingTerminalKill(clientId);
      void backendHandlers?.killTerminalsByClient({ clientId }, { transport: "internal" });
    }

    if (wss) {
      wss.close();
      wss = null;
    }
    if (httpServer) {
      httpServer.close();
      httpServer = null;
    }
  }

  function getStatus() {
    if (!isEnabled || !httpServer) return { enabled: false, url: null };
    return { enabled: true, url: getWebUIUrl(httpServer.address()) };
  }

  /** dev 模式下 Vite dev server 的端口；生产环境返回 null。 */
  function getRendererPort(): number | null {
    const renderUrl = process.env.ELECTRON_RENDERER_URL;
    if (!renderUrl) return null;
    try {
      const port = Number(new URL(renderUrl).port);
      return Number.isInteger(port) && port > 0 ? port : null;
    } catch {
      return null;
    }
  }

  function getAccessInfo() {
    if (!isEnabled || !httpServer) return { enabled: false, port: null, token: null };
    const address = httpServer.address();
    const port = address && typeof address !== "string" ? address.port : null;
    // dev 下隧道必须指向 Vite：页面由 Vite 提供，/ws 与文件路由由它代理回本服务。
    // 指向 backend 端口只会拿到 out/renderer 的旧构建，WS 自然连不上。
    return { enabled: true, port: getRendererPort() ?? port, token: currentToken };
  }

  function getWebUIUrl(addressInfo: string | AddressInfo | null) {
    const isDev = Boolean(process.env.ELECTRON_RENDERER_URL);
    if (!addressInfo) {
      return "";
    }
    // For a server listening on a pipe or Unix domain socket, the name is returned as a string.
    if (typeof addressInfo === "string") {
      return `file:///${addressInfo}?token=${currentToken}`;
    }
    if (isDev) {
      // 页面、WS、文件路由都收敛到 Vite 的同源入口，URL 只需要 token。
      const renderUrl = new URL(process.env.ELECTRON_RENDERER_URL!);
      renderUrl.searchParams.set("token", currentToken!);
      return renderUrl.toString();
    } else {
      // In production, the WebUI is just the frontend built files,
      // but right now it's just the electron renderer.
      // Since we don't serve static files from this node server yet,
      // this url is mostly useful if we later serve the vite build output.
      // For now, we return the websocket base address or a placeholder.
      return `http://${getLocalIP()}:${addressInfo.port}/?token=${currentToken}`;
    }
  }

  return {
    broadcastEvent,
    start,
    stop,
    getStatus,
    getAccessInfo,
    setHandlers: (handlers: BackendHandlers) => {
      backendHandlers = handlers;
    },
  };
}
