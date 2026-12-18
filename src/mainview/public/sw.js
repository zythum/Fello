/* Fello Web Push service worker.
 *
 * Plain JS on purpose: it is copied to the site root as-is (not bundled), because a worker's
 * scope is the directory it is served from.
 *
 * Every push must end in a visible notification. Safari revokes subscriptions that receive
 * pushes without showing one, so nothing here skips showing.
 */

self.addEventListener("install", () => {
  void self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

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

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const { route, token } = event.notification.data || {};
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const existing = windows.find((client) => new URL(client.url).origin === self.location.origin);
      if (existing) {
        await existing.focus();
        // The page navigates itself: no reload, and it keeps its WebSocket.
        existing.postMessage({ type: "fello-navigate", route });
        return;
      }
      // No open page: the entry URL only accepts ?token= (a cookie alone is not enough).
      const url = `/?token=${encodeURIComponent(token || "")}${route || ""}`;
      await self.clients.openWindow(url);
    })(),
  );
});
