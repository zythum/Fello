import { request } from "../backend";
import { registerServiceWorker, SERVICE_WORKER_URL } from "./service-worker";

/**
 * Browser-side Web Push: support detection, the current subscription state, subscribe and
 * unsubscribe. The server keeps its own record per subscription, and the two are reconciled
 * whenever the state is read.
 */

export type WebPushStatus =
  /** 正在读取状态。 */
  | "loading"
  /** 浏览器不支持（HTTP 访问、iOS 没添加到主屏幕等）。 */
  | "unsupported"
  /** 用户在浏览器里拒绝了通知权限，页面无法重新弹窗。 */
  | "denied"
  | "unsubscribed"
  | "subscribed";

export type WebPushUnsupportedReason = "insecure" | "no-service-worker" | "no-push" | "ios-install";

export function getUnsupportedReason(): WebPushUnsupportedReason | null {
  if (!window.isSecureContext) return "insecure";
  if (!("serviceWorker" in navigator)) return "no-service-worker";
  if (!("PushManager" in window) || !("Notification" in window)) {
    // iOS Safari only exposes PushManager to a page that was added to the home screen.
    return /iPad|iPhone|iPod/.test(navigator.userAgent) ? "ios-install" : "no-push";
  }
  return null;
}

function urlBase64ToUint8Array(value: string): Uint8Array<ArrayBuffer> {
  const padded = value + "=".repeat((4 - (value.length % 4)) % 4);
  const raw = atob(padded.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

async function getSubscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.getRegistration(SERVICE_WORKER_URL);
  return registration ? registration.pushManager.getSubscription() : null;
}

function toInput(subscription: PushSubscription) {
  const json = subscription.toJSON();
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;
  if (!json.endpoint || !p256dh || !auth) throw new Error("Incomplete push subscription");
  return { endpoint: json.endpoint, keys: { p256dh, auth } };
}

/** 当前浏览器的推送订阅 endpoint；不支持 / 没有订阅 / 读取失败时返回 null。 */
export async function getCurrentPushEndpoint(): Promise<string | null> {
  try {
    if (getUnsupportedReason()) return null;
    const subscription = await getSubscription();
    return subscription?.endpoint ?? null;
  } catch {
    return null;
  }
}

/** 读取当前状态，并在浏览器有订阅而服务端没有记录时补交一次。 */
export async function readWebPushStatus(): Promise<WebPushStatus> {
  if (getUnsupportedReason()) return "unsupported";
  if (Notification.permission === "denied") return "denied";

  const subscription = await getSubscription();
  if (!subscription) return "unsubscribed";

  const state = await request.getWebPushState({ endpoint: subscription.endpoint });
  if (!state.registered) {
    await request.subscribeWebPush({
      subscription: toInput(subscription),
    });
  }
  return "subscribed";
}

export async function subscribeWebPush(): Promise<WebPushStatus> {
  if (getUnsupportedReason()) return "unsupported";

  // Must run from a click: browsers ignore permission prompts that are not user-initiated.
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return permission === "denied" ? "denied" : "unsubscribed";

  const registration = await registerServiceWorker();
  if (!registration) return "unsupported";
  await navigator.serviceWorker.ready;
  const { publicKey } = await request.getWebPushState({});
  const subscription =
    (await registration.pushManager.getSubscription()) ??
    (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    }));
  await request.subscribeWebPush({
    subscription: toInput(subscription),
  });
  return "subscribed";
}

export async function unsubscribeWebPush(): Promise<WebPushStatus> {
  const subscription = await getSubscription();
  if (subscription) {
    // Tell the server first: if the browser-side call fails, the server must not keep pushing.
    await request.unsubscribeWebPush({ endpoint: subscription.endpoint });
    await subscription.unsubscribe();
  }
  return "unsubscribed";
}
