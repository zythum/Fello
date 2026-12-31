/* Fello service worker.
 *
 * 两件事：
 * 1. Web Push（push / notificationclick）。
 * 2. 缓存构建产物 /assets/*：只缓存服务端返回 immutable（内容哈希命名）的响应，cache-first。
 *
 * Plain JS on purpose: it is copied to the site root as-is (not bundled), because a worker's
 * scope is the directory it is served from.
 *
 * 页面用 `/sw.js?v=<应用版本>` 注册：版本变了缓存名就变，旧的资源缓存在 activate 时清掉。
 * 只拦截同源 /assets/*：页面导航、manifest、/project /share 文件流以及 /ws 一律不碰，
 * 保持原有 HTTP 缓存与鉴权行为。
 */

const ASSETS_CACHE_PREFIX = "fello-assets-";
const ASSETS_CACHE = `${ASSETS_CACHE_PREFIX}${new URL(self.location.href).searchParams.get("v") || "v1"}`;

self.addEventListener("install", () => {
  void self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      // 旧版本的资源缓存不再使用：/assets 文件名带内容哈希，删掉不影响当前页面。
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith(ASSETS_CACHE_PREFIX) && key !== ASSETS_CACHE)
          .map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (!url.pathname.startsWith("/assets/")) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(ASSETS_CACHE);
      const cached = await cache.match(request);
      if (cached) return cached;
      const response = await fetch(request);
      // 是否可长期缓存交给服务端判断（backend/webui.ts 对内容哈希命名的产物返回
      // `Cache-Control: ... immutable`）——不用文件名正则猜，避免 `get-proxy-list.js`
      // 这种带连字符的固定名文件被误当成哈希产物永久缓存。
      // 401 等鉴权失败不是 immutable、不会进缓存；写入失败（如配额满）不影响本次响应。
      const cacheControl = response.headers.get("cache-control") || "";
      if (response.ok && response.type === "basic" && cacheControl.includes("immutable")) {
        cache.put(request, response.clone()).catch(() => {});
      }
      return response;
    })(),
  );
});

/* ── Web Push ─────────────────────────────────────────────────────── */

/*
 * Every push must end in a visible notification. Safari revokes subscriptions that receive
 * pushes without showing one, so nothing here skips showing.
 */

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    // Unreadable payload: still show something generic below.
  }
  const title = typeof data.title === "string" && data.title ? data.title : "Fello";
  event.waitUntil(
    self.registration.showNotification(title, {
      body: typeof data.body === "string" ? data.body : "",
      // Same tag replaces the earlier notification (same session / task finishing again).
      tag: typeof data.tag === "string" ? data.tag : undefined,
      data: {
        route: typeof data.route === "string" ? data.route : "",
        token: typeof data.token === "string" ? data.token : "",
      },
    }),
  );
});

/* The WebUI page is served at "/" (hash routing keeps the pathname). File previews and share
 * links are also same-origin ("/project/...", "/share/...") but are plain files with no app
 * listener, so only "/" counts as the app page. */
function isAppClient(client) {
  try {
    const url = new URL(client.url);
    return url.origin === self.location.origin && url.pathname === "/";
  } catch {
    return false;
  }
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const { route, token } = event.notification.data || {};
  // The entry URL only accepts ?token= (a cookie alone is not enough).
  const openWindow = () =>
    self.clients.openWindow(`/?token=${encodeURIComponent(token || "")}${route || ""}`);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      // matchAll lists focused clients first, then by creation order.
      const existing = windows.find(isAppClient);
      if (existing) {
        // Message the page first: focus() rejects without transient activation (Safari, and
        // some embedded browsers), and awaiting it used to swallow the navigation entirely.
        // The page navigates itself: no reload, and it keeps its WebSocket.
        try {
          existing.postMessage({ type: "fello-navigate", route });
        } catch {
          // Client went away between matchAll and postMessage: fall back to opening one.
          await openWindow();
          return;
        }
        try {
          await existing.focus();
        } catch {
          // Focus was refused; the page was already told where to go.
        }
        return;
      }
      await openWindow();
    })(),
  );
});
