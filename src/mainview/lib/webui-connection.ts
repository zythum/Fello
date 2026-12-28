import { useSyncExternalStore } from "react";

/**
 * WebUI 连接态（仅浏览器形态使用）。
 *
 * backend.ts 在 WebSocket 断开 / 重连成功时写入这里，App 根部的提示面板通过
 * useSyncExternalStore 订阅；断线恢复后 `epoch` 自增，App 据此做原地数据重同步。
 * 独立成模块而不是放进 store.ts：backend.ts 需要写它，而 store.ts 不依赖 backend.ts，
 * 避免形成循环依赖。
 */

export type WebUIConnectionStatus = "connected" | "reconnecting";

/** 脱网原因，仅用于日志诊断。 */
export type WebUIConnectionReason = "closed" | "error" | "connect-failed" | "heartbeat";

export interface WebUIConnectionState {
  status: WebUIConnectionStatus;
  reason: WebUIConnectionReason | null;
  /** 本轮自动重连已连续失败的次数；connected 时为 0。 */
  attempt: number;
  /** 本轮脱网开始的时间戳（毫秒）；connected 时为 null。 */
  since: number | null;
  /** 每「断线后重新连上」一次自增；首次建连不算恢复，保持 0。 */
  epoch: number;
}

let state: WebUIConnectionState = {
  status: "connected",
  reason: null,
  attempt: 0,
  since: null,
  epoch: 0,
};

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

/** 连接断开、进入自动重连。`since` 只在脱网起点记录一次（后续失败不重置）。 */
export function markWebUIReconnecting(reason: WebUIConnectionReason): void {
  state = {
    status: "reconnecting",
    reason,
    attempt: state.status === "reconnecting" ? state.attempt + 1 : 1,
    since: state.since ?? Date.now(),
    epoch: state.epoch,
  };
  emitChange();
}

/**
 * 订阅「断线重连恢复」的 React hook：epoch 变化即表示需要做一次数据重同步。
 * Electron 模式下恒为 0（不会触发重同步）。
 */
export function useWebUIConnectionEpoch(): number {
  return useSyncExternalStore(
    subscribeWebUIConnection,
    () => state.epoch,
    () => state.epoch,
  );
}

/**
 * 建连成功。首次建连只把状态归零；断线后的恢复才让 epoch 自增。
 * 首次连上本来就是初始状态，直接 early return，避免无意义地通知订阅者。
 */
export function markWebUIConnected({ recovered }: { recovered: boolean }): void {
  if (
    state.status === "connected" &&
    state.reason === null &&
    state.attempt === 0 &&
    state.since === null
  ) {
    return;
  }
  state = {
    status: "connected",
    reason: null,
    attempt: 0,
    since: null,
    epoch: recovered ? state.epoch + 1 : state.epoch,
  };
  emitChange();
}
