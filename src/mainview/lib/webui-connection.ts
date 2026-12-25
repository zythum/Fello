/**
 * WebUI 连接态（仅浏览器形态使用）。
 *
 * backend.ts 在 WebSocket 断开 / 心跳超时 / 首次连接失败时写入这里，App 根部的提示面板
 * 通过 useSyncExternalStore 订阅。独立成模块而不是放进 store.ts：backend.ts 需要写它，
 * 而 store.ts 不依赖 backend.ts，避免形成循环依赖。
 */

export type WebUIConnectionStatus = "connected" | "disconnected";

/** 断开原因，仅用于日志诊断。 */
export type WebUIConnectionReason = "closed" | "error" | "connect-failed" | "heartbeat";

export interface WebUIConnectionState {
  status: WebUIConnectionStatus;
  reason: WebUIConnectionReason | null;
}

let state: WebUIConnectionState = { status: "connected", reason: null };
const listeners = new Set<() => void>();

function emitChange(): void {
  for (const listener of [...listeners]) listener();
}

export function getWebUIConnectionState(): WebUIConnectionState {
  return state;
}

export function subscribeWebUIConnection(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function markWebUIDisconnected(reason: WebUIConnectionReason): void {
  if (state.status === "disconnected") return;
  state = { status: "disconnected", reason };
  emitChange();
}
