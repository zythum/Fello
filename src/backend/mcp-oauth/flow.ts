import { createServer, type IncomingMessage, type Server, type ServerResponse } from "http";
import { auth, createMCPClient, UnauthorizedError, type OAuthClientProvider } from "@ai-sdk/mcp";
import type {
  HttpMcpServerInfo,
  McpOAuthStatusInfo,
  McpServerInfo,
  SseMcpServerInfo,
} from "../../shared/schema";
import { getSettings } from "../storage/settings";
import { extractErrorMessage } from "../utils";
import type { McpAuthChallenge } from "./challenge";
import {
  clearMcpOAuthTransientState,
  deleteMcpOAuthCredentials,
  hasMcpOAuthCredentials,
  normalizeMcpServerUrl,
  readMcpOAuthTokens,
  stateToServer,
} from "./credentials";
import { emitMcpOAuthEvent } from "./events";
import { isMcpOAuthFailure } from "./errors";
import { clearLatestMcpHttpChallenge, getMcpOAuthFetch, getMcpOAuthRoutedFetch } from "./fetch";
import {
  createMcpOAuthProvider,
  MCP_OAUTH_CALLBACK_PORT,
  setMcpOAuthRedirectHandler,
} from "./provider";

const MCP_OAUTH_CALLBACK_TIMEOUT_MS = 10 * 60 * 1000;

interface FlowIntent {
  serverId: string;
  serverUrl: string;
  resourceMetadataUrl?: string;
  scope?: string;
}

interface AuthorizationWaiter {
  resolve: () => void;
  reject: (error: unknown) => void;
  timer: NodeJS.Timeout;
}

const flowIntents = new Map<string, FlowIntent>();
const pendingServers = new Set<string>();
const statusErrors = new Map<string, string>();
const waiters = new Map<string, Set<AuthorizationWaiter>>();
const activeAuth = new Map<string, Promise<"AUTHORIZED" | "REDIRECT">>();
const probes = new Map<string, Promise<McpOAuthStatusInfo>>();

let callbackServer: Server | null = null;
let callbackServerPromise: Promise<void> | null = null;
let callbackServerClosing: Promise<void> | null = null;
let callbackServerCloseTimer: NodeJS.Timeout | null = null;

function findMcpServerConfig(serverId: string): HttpMcpServerInfo | SseMcpServerInfo | null {
  const config: McpServerInfo | undefined = getSettings().mcpServers.find(
    (server) => server.id === serverId,
  );
  if (!config || config.type === "stdio") return null;
  return config;
}

function mergeScopes(...values: Array<string | undefined>): string | undefined {
  const scopes: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (!value) continue;
    for (const scope of value.split(/\s+/)) {
      if (!scope || seen.has(scope)) continue;
      seen.add(scope);
      scopes.push(scope);
    }
  }
  return scopes.length > 0 ? scopes.join(" ") : undefined;
}

function computeStatus(serverId: string): McpOAuthStatusInfo {
  const updatedAt = Date.now();
  const config = findMcpServerConfig(serverId);
  const hasCredentials = config ? hasMcpOAuthCredentials(serverId, config.url) : false;
  if (pendingServers.has(serverId)) {
    return { serverId, status: "authorizing", hasCredentials, updatedAt };
  }
  const error = statusErrors.get(serverId);
  if (error) {
    return { serverId, status: "error", hasCredentials, error, updatedAt };
  }
  if (hasCredentials) {
    return { serverId, status: "authorized", hasCredentials, updatedAt };
  }
  return { serverId, status: "unauthorized", hasCredentials, updatedAt };
}

export function getMcpOAuthStatus(serverId: string): McpOAuthStatusInfo {
  return computeStatus(serverId);
}

export function listMcpOAuthStatuses(): Record<string, McpOAuthStatusInfo> {
  const statuses: Record<string, McpOAuthStatusInfo> = {};
  for (const server of getSettings().mcpServers) {
    if (server.type === "stdio") continue;
    if (server.auth !== "oauth") continue;
    statuses[server.id] = computeStatus(server.id);
  }
  return statuses;
}

export function notifyMcpOAuthStatus(serverId: string): void {
  emitMcpOAuthEvent("mcp-oauth-status-changed", computeStatus(serverId));
}

/** 内部 MCP 工具层用：判断某个 server 是否配置了 OAuth，并确认配置里的 URL 与当前一致。 */
export function resolveMcpOAuthServer(
  serverName: string | undefined,
  serverUrl: string | undefined,
): { serverId: string; serverUrl: string } | null {
  if (!serverName || !serverUrl) return null;
  const config = findMcpServerConfig(serverName);
  if (!config) return null;
  if (config.auth !== "oauth") return null;
  if (normalizeMcpServerUrl(config.url) !== normalizeMcpServerUrl(serverUrl)) return null;
  return { serverId: serverName, serverUrl: config.url };
}

/**
 * 会话启动时发现某个 OAuth server 需要授权：记为 error 状态让设置页能看到
 * （即使本地还留着已失效的凭证），并返回 true 表示调用方应跳过该 server。
 * 不是 OAuth 失败（或该 server 没开 OAuth）时返回 false，由调用方按原错误处理。
 */
export function skipMcpServerForOAuth(
  server: { name?: string; url?: string },
  error: unknown,
): boolean {
  const oauth = resolveMcpOAuthServer(server.name, server.url);
  if (!oauth || !isMcpOAuthFailure(error)) return false;
  const message = extractErrorMessage(error);
  // 授权流程进行中不覆盖状态；错误没变化时也不重复通知，避免每轮对话都刷事件。
  if (!pendingServers.has(oauth.serverId) && statusErrors.get(oauth.serverId) !== message) {
    statusErrors.set(oauth.serverId, message);
    notifyMcpOAuthStatus(oauth.serverId);
  }
  console.warn(`[MCP] Skipping "${server.name}": OAuth authorization required.`);
  return true;
}

/** server 已用现有凭证连上：清掉之前"需要授权"留下的错误状态。 */
export function reportMcpServerConnected(server: { name?: string; url?: string }): void {
  const oauth = resolveMcpOAuthServer(server.name, server.url);
  if (!oauth) return;
  if (pendingServers.has(oauth.serverId) || !statusErrors.has(oauth.serverId)) return;
  statusErrors.delete(oauth.serverId);
  notifyMcpOAuthStatus(oauth.serverId);
}

/** server 当前是否已授权（有凭证，且没有进行中的授权或错误状态）。 */
export function isMcpServerAuthorized(server: { name?: string; url?: string }): boolean {
  const oauth = resolveMcpOAuthServer(server.name, server.url);
  return !!oauth && computeStatus(oauth.serverId).status === "authorized";
}

/** 授权流程失败（回调报错 / 回调服务起不来 / 没有窗口能打开授权页）时的统一清理。 */
function failPendingAuthorization(serverId: string, error: unknown): void {
  pendingServers.delete(serverId);
  flowIntents.delete(serverId);
  clearMcpOAuthTransientState(serverId);
  statusErrors.set(serverId, extractErrorMessage(error));
  notifyMcpOAuthStatus(serverId);
  notifyWaiters(serverId, error);
  scheduleCallbackServerClose();
}

function notifyWaiters(serverId: string, error?: unknown): void {
  const group = waiters.get(serverId);
  if (!group) return;
  waiters.delete(serverId);
  for (const waiter of group) {
    clearTimeout(waiter.timer);
    if (error) waiter.reject(error);
    else waiter.resolve();
  }
}

function waitForCallbackCompletion(serverId: string, signal?: AbortSignal): Promise<void> {
  if (!pendingServers.has(serverId)) {
    const error = statusErrors.get(serverId);
    return error ? Promise.reject(new Error(error)) : Promise.resolve();
  }
  if (signal?.aborted) return Promise.reject(abortReason(signal));
  return new Promise<void>((resolveWait, rejectWait) => {
    let group = waiters.get(serverId);
    if (!group) {
      group = new Set();
      waiters.set(serverId, group);
    }
    const onAbort = () => {
      clearTimeout(timer);
      group?.delete(waiter);
      if (group && group.size === 0) {
        waiters.delete(serverId);
        // 调用方不再等了，但用户可能仍在浏览器里授权：挂一个不带信号的 waiter，
        // 让超时清理照常生效，授权完成后凭证也照常保存。
        if (pendingServers.has(serverId)) void waitForCallbackCompletion(serverId).catch(() => {});
      }
      rejectWait(abortReason(signal));
    };
    const resolve = () => {
      signal?.removeEventListener("abort", onAbort);
      resolveWait();
    };
    const reject = (error: unknown) => {
      signal?.removeEventListener("abort", onAbort);
      rejectWait(error);
    };
    const timer = setTimeout(() => {
      group?.delete(waiter);
      if (group && group.size === 0) {
        waiters.delete(serverId);
        pendingServers.delete(serverId);
        flowIntents.delete(serverId);
        clearMcpOAuthTransientState(serverId);
        statusErrors.set(serverId, "OAuth authorization timed out.");
        notifyMcpOAuthStatus(serverId);
        scheduleCallbackServerClose();
      }
      reject(new Error("MCP OAuth authorization timed out. Please try again."));
    }, MCP_OAUTH_CALLBACK_TIMEOUT_MS);
    timer.unref?.();
    const waiter: AuthorizationWaiter = { resolve, reject, timer };
    group.add(waiter);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function abortReason(signal: AbortSignal | undefined): Error {
  return signal?.reason instanceof Error
    ? signal.reason
    : new Error("MCP OAuth authorization wait was aborted.");
}

export function hasPendingMcpOAuthRedirect(serverId: string): boolean {
  return pendingServers.has(serverId);
}

export async function waitForPendingMcpOAuthCompletion(
  serverId: string,
  signal?: AbortSignal,
): Promise<void> {
  if (!pendingServers.has(serverId)) return;
  await waitForCallbackCompletion(serverId, signal);
}

function isCallbackServerBusy(): boolean {
  return pendingServers.size > 0 || activeAuth.size > 0 || waiters.size > 0;
}

function closeCallbackServer(): void {
  const server = callbackServer;
  if (!server) return;
  callbackServer = null;
  const closing = new Promise<void>((resolve) => {
    server.close(() => resolve());
    // 回调页面可能保持 keep-alive 连接；等响应刷完后关掉空闲连接，server.close 才能完成。
    const timer = setTimeout(() => server.closeIdleConnections?.(), 50);
    timer.unref?.();
  });
  let tracked: Promise<void>;
  tracked = closing.finally(() => {
    if (callbackServerClosing === tracked) callbackServerClosing = null;
  });
  callbackServerClosing = tracked;
}

function scheduleCallbackServerClose(): void {
  if (callbackServerCloseTimer) return;
  if (!callbackServer || isCallbackServerBusy()) return;
  callbackServerCloseTimer = setTimeout(() => {
    callbackServerCloseTimer = null;
    if (isCallbackServerBusy()) return;
    closeCallbackServer();
  }, 100);
  callbackServerCloseTimer.unref?.();
}

function ensureCallbackServer(): Promise<void> {
  if (callbackServerCloseTimer) {
    clearTimeout(callbackServerCloseTimer);
    callbackServerCloseTimer = null;
  }
  const closing = callbackServerClosing;
  return (async () => {
    if (closing) await closing.catch(() => {});
    if (callbackServer) return;
    if (callbackServerPromise) return callbackServerPromise;
    callbackServerPromise = new Promise<void>((resolve, reject) => {
      const server = createServer((req, res) => {
        void handleCallbackRequest(req, res);
      });
      server.once("error", (error) => {
        callbackServerPromise = null;
        reject(
          new Error(`Failed to start MCP OAuth callback server: ${extractErrorMessage(error)}`),
        );
      });
      server.listen(MCP_OAUTH_CALLBACK_PORT, "127.0.0.1", () => {
        callbackServer = server;
        callbackServerPromise = null;
        resolve();
      });
    });
    await callbackServerPromise;
  })();
}

async function beginAuthorization(params: {
  serverId: string;
  serverUrl: string;
  resourceMetadataUrl?: string;
  scope?: string;
  waitForCallback: boolean;
  signal?: AbortSignal;
}): Promise<"AUTHORIZED" | "REDIRECT"> {
  const { serverId, serverUrl, resourceMetadataUrl, scope, waitForCallback, signal } = params;
  const existing = activeAuth.get(serverId);
  if (existing) {
    const result = await existing;
    if (result === "REDIRECT" && waitForCallback) {
      await waitForCallbackCompletion(serverId, signal);
    }
    return result;
  }
  flowIntents.set(serverId, { serverId, serverUrl, resourceMetadataUrl, scope });
  statusErrors.delete(serverId);
  const provider = createMcpOAuthProvider(serverId, serverUrl);
  const run = auth(provider, {
    serverUrl,
    resourceMetadataUrl: resourceMetadataUrl ? new URL(resourceMetadataUrl) : undefined,
    scope,
    fetchFn: getMcpOAuthRoutedFetch(serverId, serverUrl),
  }).finally(() => {
    activeAuth.delete(serverId);
  });
  activeAuth.set(serverId, run);

  let result: "AUTHORIZED" | "REDIRECT";
  try {
    result = await run;
  } catch (error) {
    pendingServers.delete(serverId);
    flowIntents.delete(serverId);
    statusErrors.set(serverId, extractErrorMessage(error));
    notifyMcpOAuthStatus(serverId);
    scheduleCallbackServerClose();
    throw error;
  }

  if (result === "AUTHORIZED") {
    pendingServers.delete(serverId);
    statusErrors.delete(serverId);
    flowIntents.delete(serverId);
    clearMcpOAuthTransientState(serverId);
    notifyMcpOAuthStatus(serverId);
    scheduleCallbackServerClose();
    return result;
  }

  if (waitForCallback) {
    await waitForCallbackCompletion(serverId, signal);
  }
  return result;
}

export async function startMcpOAuth(serverId: string): Promise<McpOAuthStatusInfo> {
  const config = findMcpServerConfig(serverId);
  if (!config) throw new Error(`MCP server not found: ${serverId}`);
  if (config.auth !== "oauth") {
    throw new Error(`MCP server "${serverId}" is not configured for OAuth.`);
  }
  // 授权已在进行（含设置保存后的自动探测）时不重复发起：第二次 auth() 会覆盖 state / verifier，
  // 让先打开的授权页回调时 state 不匹配。
  if (pendingServers.has(serverId) || probes.has(serverId)) return computeStatus(serverId);
  statusErrors.delete(serverId);
  clearLatestMcpHttpChallenge(serverId);
  await ensureCallbackServer();
  await beginAuthorization({
    serverId,
    serverUrl: config.url,
    waitForCallback: false,
  });
  if (pendingServers.has(serverId)) {
    // 手动授权没有调用方等待；挂一个 waiter 让统一的超时清理生效，结果不消费。
    void waitForCallbackCompletion(serverId).catch(() => {});
  }
  return computeStatus(serverId);
}

export function clearMcpOAuth(serverId: string): void {
  deleteMcpOAuthCredentials(serverId);
  clearMcpOAuthTransientState(serverId);
  pendingServers.delete(serverId);
  statusErrors.delete(serverId);
  flowIntents.delete(serverId);
  clearLatestMcpHttpChallenge(serverId);
  notifyWaiters(serverId, new Error("MCP OAuth authorization was cancelled."));
  notifyMcpOAuthStatus(serverId);
  scheduleCallbackServerClose();
}

async function connectMcpServerOnce(
  serverId: string,
  config: HttpMcpServerInfo | SseMcpServerInfo,
): Promise<void> {
  const authProvider = createMcpOAuthProvider(serverId, config.url);
  const client = await createMCPClient({
    transport: {
      type: config.type,
      url: config.url,
      headers: { ...config.headers },
      authProvider,
      fetch: getMcpOAuthFetch(serverId, config.url),
    },
    clientName: "fello-mcp-probe",
    version: "0.1.0",
  });
  try {
    await client.listTools();
  } finally {
    await client.close().catch(() => {});
  }
}

async function runMcpServerProbe(
  serverId: string,
  config: HttpMcpServerInfo | SseMcpServerInfo,
): Promise<McpOAuthStatusInfo> {
  const markError = (error: unknown): McpOAuthStatusInfo => {
    statusErrors.set(serverId, extractErrorMessage(error));
    notifyMcpOAuthStatus(serverId);
    return computeStatus(serverId);
  };

  // 用户已经在授权时（例如刚点了"授权登录"又保存了设置），先等它结束，
  // 不能再发起一次 auth() 去覆盖进行中的 state / verifier。
  if (pendingServers.has(serverId)) {
    try {
      await waitForCallbackCompletion(serverId);
    } catch (error) {
      return markError(error);
    }
  }

  try {
    await connectMcpServerOnce(serverId, config);
    statusErrors.delete(serverId);
    notifyMcpOAuthStatus(serverId);
    return computeStatus(serverId);
  } catch (error) {
    const pendingAuth = hasPendingMcpOAuthRedirect(serverId);
    if (!isMcpOAuthFailure(error) || (!pendingAuth && !(error instanceof UnauthorizedError))) {
      return markError(error);
    }
    try {
      await waitForPendingMcpOAuthCompletion(serverId);
      await connectMcpServerOnce(serverId, config);
      statusErrors.delete(serverId);
      notifyMcpOAuthStatus(serverId);
      return computeStatus(serverId);
    } catch (retryError) {
      return markError(retryError);
    }
  }
}

/** 保存 MCP Server 配置后立即尝试连接；需要授权时会自动走 OAuth 流程。 */
export async function verifyMcpOAuthServer(serverId: string): Promise<McpOAuthStatusInfo> {
  const config = findMcpServerConfig(serverId);
  if (!config || config.auth !== "oauth") return computeStatus(serverId);
  const existing = probes.get(serverId);
  if (existing) return existing;
  const probe = runMcpServerProbe(serverId, config).finally(() => {
    if (probes.get(serverId) === probe) probes.delete(serverId);
  });
  probes.set(serverId, probe);
  return probe;
}

/**
 * 工具结果 / HTTP 失败带来认证挑战时调用：
 * - 有 refresh_token 且无需升级 scope → SDK 自动 refresh；
 * - 需要用户授权 → 打开浏览器并等回调完成（最多 10 分钟，见 MCP_OAUTH_CALLBACK_TIMEOUT_MS）。
 */
export async function authorizeMcpServerForChallenge(params: {
  serverId: string;
  serverUrl: string;
  challenge: McpAuthChallenge;
  forceReauth?: boolean;
  /** 调用方（工具调用）被取消时中止等待；授权流程本身不受影响。 */
  signal?: AbortSignal;
}): Promise<void> {
  const { serverId, serverUrl, challenge, forceReauth, signal } = params;
  const config = findMcpServerConfig(serverId);
  if (!config) throw new Error(`MCP server not found: ${serverId}`);
  if (config.auth !== "oauth") {
    throw new Error(`MCP server "${serverId}" is not configured for OAuth.`);
  }
  if (pendingServers.has(serverId)) {
    await waitForCallbackCompletion(serverId, signal);
    return;
  }
  await ensureCallbackServer();

  const provider = createMcpOAuthProvider(serverId, serverUrl);
  const storedTokens = readMcpOAuthTokens(serverId, serverUrl);
  const existingScopes = new Set(
    (storedTokens?.scope ?? "").split(/\s+/).filter((scope) => scope.length > 0),
  );
  const challengeScopes = (challenge.scope ?? "").split(/\s+/).filter((scope) => scope.length > 0);
  const needsScopeUpgrade = challengeScopes.some((scope) => !existingScopes.has(scope));
  const mergedScope = mergeScopes(storedTokens?.scope, challenge.scope);

  if (forceReauth || challenge.error === "insufficient_scope" || needsScopeUpgrade) {
    if (storedTokens) provider.invalidateCredentials?.("tokens");
  }

  clearLatestMcpHttpChallenge(serverId);
  await beginAuthorization({
    serverId,
    serverUrl,
    resourceMetadataUrl: challenge.resourceMetadataUrl,
    scope: mergedScope,
    waitForCallback: true,
    signal,
  });
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function respondHtml(
  res: ServerResponse,
  statusCode: number,
  title: string,
  message: string,
): void {
  const body = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; background: #0b0b0c; color: #e5e5e5; }
  main { max-width: 420px; padding: 32px; border: 1px solid #2a2a2d; border-radius: 12px; background: #141416; }
  h1 { font-size: 18px; margin: 0 0 12px; }
  p { font-size: 14px; line-height: 1.6; margin: 0; color: #a1a1aa; white-space: pre-wrap; word-break: break-word; }
</style>
</head>
<body>
<main>
  <h1>${escapeHtml(title)}</h1>
  <p>${escapeHtml(message)}</p>
</main>
</body>
</html>`;
  res.writeHead(statusCode, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.once("finish", () => scheduleCallbackServerClose());
  res.end(body);
}

async function handleCallbackRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!req.url) {
    respondHtml(res, 400, "无效请求", "缺少 URL。");
    return;
  }
  const url = new URL(req.url, `http://127.0.0.1:${MCP_OAUTH_CALLBACK_PORT}`);
  if (url.pathname !== "/oauth/callback") {
    respondHtml(res, 404, "Not Found", "Not Found");
    return;
  }

  const state = url.searchParams.get("state") ?? undefined;
  const code = url.searchParams.get("code") ?? undefined;
  const issuer = url.searchParams.get("iss") ?? undefined;
  const error = url.searchParams.get("error") ?? undefined;
  const errorDescription = url.searchParams.get("error_description") ?? undefined;

  const serverId = state ? stateToServer.get(state) : undefined;
  const config = serverId ? findMcpServerConfig(serverId) : null;
  const intent = serverId ? flowIntents.get(serverId) : undefined;
  const serverUrl = intent?.serverUrl ?? config?.url;

  if (!serverId || !serverUrl) {
    respondHtml(res, 400, "授权回调无效", "state 校验失败，请回到 Fello 重新发起授权。");
    return;
  }

  if (error) {
    const message = errorDescription ? `${error}: ${errorDescription}` : error;
    statusErrors.set(serverId, message);
    pendingServers.delete(serverId);
    flowIntents.delete(serverId);
    clearMcpOAuthTransientState(serverId);
    notifyMcpOAuthStatus(serverId);
    notifyWaiters(serverId, new Error(`MCP OAuth authorization failed: ${message}`));
    respondHtml(res, 400, "授权失败", message);
    return;
  }

  if (!code) {
    respondHtml(res, 400, "授权回调无效", "回调中缺少授权码。");
    return;
  }

  try {
    const provider: OAuthClientProvider = createMcpOAuthProvider(serverId, serverUrl);
    await auth(provider, {
      serverUrl,
      authorizationCode: code,
      callbackState: state,
      callbackIssuer: issuer,
      resourceMetadataUrl: intent?.resourceMetadataUrl
        ? new URL(intent.resourceMetadataUrl)
        : undefined,
      scope: intent?.scope,
      fetchFn: getMcpOAuthRoutedFetch(serverId, serverUrl),
    });
    pendingServers.delete(serverId);
    statusErrors.delete(serverId);
    flowIntents.delete(serverId);
    clearMcpOAuthTransientState(serverId);
    clearLatestMcpHttpChallenge(serverId);
    notifyMcpOAuthStatus(serverId);
    notifyWaiters(serverId);
    respondHtml(res, 200, "授权成功", "授权已完成，可以关闭此页面并返回 Fello。");
  } catch (callbackError) {
    const message = extractErrorMessage(callbackError);
    statusErrors.set(serverId, message);
    pendingServers.delete(serverId);
    flowIntents.delete(serverId);
    clearMcpOAuthTransientState(serverId);
    notifyMcpOAuthStatus(serverId);
    notifyWaiters(serverId, callbackError);
    respondHtml(res, 400, "授权失败", message);
  }
}

// 由 provider 在 redirectToAuthorization 时回调：标记 pending、通知 UI 打开浏览器。
setMcpOAuthRedirectHandler((serverId, serverUrl, authorizationUrl) => {
  const alreadyPending = pendingServers.has(serverId);
  const intent = flowIntents.get(serverId) ?? { serverId, serverUrl };
  flowIntents.set(serverId, intent);
  pendingServers.add(serverId);
  statusErrors.delete(serverId);
  notifyMcpOAuthStatus(serverId);
  if (alreadyPending) return;
  // 传输层 401 触发的授权不会经过 startMcpOAuth，这里也要确保回调服务已就绪，
  // 监听成功后再让浏览器打开授权页，避免回调打到未监听的端口。
  void ensureCallbackServer()
    .then(() => {
      if (!pendingServers.has(serverId)) return;
      const delivered = emitMcpOAuthEvent("mcp-oauth-open-url", {
        serverId,
        url: authorizationUrl.toString(),
      });
      // 没有任何窗口 / 客户端收到事件，授权页不会被打开：立刻失败，别让调用方干等到超时。
      if (!delivered) {
        failPendingAuthorization(
          serverId,
          new Error("No Fello window is available to open the authorization page."),
        );
      }
    })
    .catch((error) => {
      failPendingAuthorization(serverId, error);
      console.warn("[mcp-oauth] Callback server failed to start:", error);
    });
});
