/**
 * Service Worker 注册。`/sw.js` 同时负责 Web Push 与 `/assets/*` 静态资源缓存（见 public/sw.js）。
 *
 * 只在 WebUI / PWA 下使用：Electron 桌面端直接读本地文件，不需要 service worker。
 */
export const SERVICE_WORKER_URL = "/sw.js";

/**
 * 注册 / 更新 service worker。只判断 service worker 能力，不要求 Push API——
 * 未开启推送的浏览器也要用它缓存 /assets/*。
 * URL 带上应用版本号：版本变了 sw.js 会重新安装，旧资源缓存在 activate 时清掉。
 */
export async function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!("serviceWorker" in navigator)) return null;
  return navigator.serviceWorker.register(
    `${SERVICE_WORKER_URL}?v=${encodeURIComponent(__APP_VERSION__)}`,
  );
}
