import type { FelloIPCSchema } from "../shared/schema";
import { generateUUID } from "./lib/utils";
import { showWebUIAuthErrorPage } from "./lib/webui-auth-error";
import {
  getWebUIConnectionState,
  markWebUIConnected,
  markWebUIReconnecting,
  type WebUIConnectionReason,
} from "./lib/webui-connection";

// --- Typed event emitter ---

export type BackendEvents = FelloIPCSchema["events"];

type Listener<T> = (data: T) => void;

const listeners = new Map<string, Set<Listener<any>>>();

function on<K extends keyof BackendEvents>(event: K, fn: Listener<BackendEvents[K]>) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event)!.add(fn);
}

function off<K extends keyof BackendEvents>(event: K, fn: Listener<BackendEvents[K]>) {
  listeners.get(event)?.delete(fn);
}

function emit<K extends keyof BackendEvents>(event: K, data: BackendEvents[K]) {
  listeners.get(event)?.forEach((fn) => fn(data));
}

// --- Public API ---

type Requests = FelloIPCSchema["requests"];

type RequestClient = {
  [K in keyof Requests]: (params: Requests[K]["params"]) => Promise<Requests[K]["response"]>;
};

const fallbackBridge = {
  invoke: async () => {
    throw new Error("Electron bridge is not available");
  },
  on: () => {},
  off: () => {},
};

export const isWebUI = typeof window.fello === "undefined";
const bridge = window.fello ?? fallbackBridge;

export const clientId = generateUUID();

/**
 * WebUI 模式下的 HTTP base URL（如 http://192.168.1.100:9090）。
 * Electron 模式下为 null。
 * 可直接用于拼接文件服务 URL，无需走 React store。
 *
 * 统一用页面同源：生产环境页面本来就由 backend 提供；dev 环境页面由 Vite 提供，
 * 由 Vite dev server 的 server.proxy 把 /project、/share 转发给 backend。这样隧道只需要
 * 暴露 Vite 一个入口，文件/附件在隧道下也能正常加载。
 */
export const webUIBaseUrl: string | null = (() => {
  if (!isWebUI) return null;
  return window.location.origin;
})();

let ws: WebSocket | null = null;
let wsReadyPromise: Promise<void> | null = null;
let msgId = 0;
const wsCallbacks = new Map<number, { resolve: (val: any) => void; reject: (err: any) => void }>();

/** 客户端心跳：隧道 / 移动端下的半开连接不会触发 onclose，只能靠 ping/pong 发现。 */
const WS_HEARTBEAT_INTERVAL_MS = 20_000;
const WS_HEARTBEAT_TIMEOUT_MS = 10_000;
/** 回到前台时的即时检查超时：页面刚从后台回来，等太久会像「没反应」。 */
const WS_RESUME_TIMEOUT_MS = 5_000;
/** 首次握手超时：网络黑洞时 WebSocket 可能既不给 open 也不给 error。 */
const WS_CONNECT_TIMEOUT_MS = 10_000;
/** 自动重连：首次等待 1s，每次失败翻倍，封顶 15s，另加随机抖动避免同一时刻一起重连。 */
const WS_RECONNECT_BASE_DELAY_MS = 1_000;
const WS_RECONNECT_MAX_DELAY_MS = 15_000;

let heartbeatTimer: number | null = null;
let pongTimeoutTimer: number | null = null;
let awaitingPong = false;
/** 本次握手 Promise 的 reject；握手结束后置空（已 resolve 时调用是空操作）。 */
let rejectWsReady: ((reason: unknown) => void) | null = null;

/** 待执行的重连定时器。 */
let reconnectTimer: number | null = null;
/** 连续建连失败次数（成功建连后清零），决定退避时长。 */
let reconnectFailures = 0;
/** 是否成功连上过：决定下一次成功建连算不算「断线恢复」。 */
let hasConnectedOnce = false;
/** 4001 鉴权失败后不再重连（需要换新链接），避免对失效 token 空转。 */
let authFailed = false;

function clearPongTimeout(): void {
  if (pongTimeoutTimer === null) return;
  window.clearTimeout(pongTimeoutTimer);
  pongTimeoutTimer = null;
}

function stopHeartbeat(): void {
  if (heartbeatTimer !== null) {
    window.clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  clearPongTimeout();
  awaitingPong = false;
}

function clearReconnectTimer(): void {
  if (reconnectTimer === null) return;
  window.clearTimeout(reconnectTimer);
  reconnectTimer = null;
}

/** 下一次重连的等待时长：指数退避 + ±25% 抖动。 */
function nextReconnectDelay(failures: number): number {
  const base = Math.min(
    WS_RECONNECT_MAX_DELAY_MS,
    WS_RECONNECT_BASE_DELAY_MS * 2 ** Math.min(Math.max(failures - 1, 0), 10),
  );
  return Math.round(base * (0.75 + Math.random() * 0.5));
}

function sendHeartbeatPing(timeoutMs = WS_HEARTBEAT_TIMEOUT_MS): void {
  const socket = ws;
  if (!socket || socket.readyState !== WebSocket.OPEN) return;
  if (awaitingPong) return;
  awaitingPong = true;
  try {
    socket.send(JSON.stringify({ type: "ping" }));
  } catch {
    handleSocketDown(socket, "heartbeat");
    return;
  }
  clearPongTimeout();
  pongTimeoutTimer = window.setTimeout(() => {
    pongTimeoutTimer = null;
    if (!awaitingPong) return;
    handleSocketDown(socket, "heartbeat");
  }, timeoutMs);
}

function handlePong(): void {
  awaitingPong = false;
  clearPongTimeout();
}

function startHeartbeat(): void {
  stopHeartbeat();
  heartbeatTimer = window.setInterval(() => {
    // 页面在后台时定时器会被浏览器抑制，回前台时由 visibilitychange 立刻补一次检查。
    if (document.hidden) return;
    sendHeartbeatPing();
  }, WS_HEARTBEAT_INTERVAL_MS);
}

/** 摘掉 socket 上的回调：之后迟到的 open/message/close 都会被忽略。 */
function detachSocket(socket: WebSocket): void {
  socket.onopen = null;
  socket.onmessage = null;
  socket.onerror = null;
  socket.onclose = null;
}

/** 关闭当前连接（不触发重连）：重连前清场、鉴权失败收尾都用它。 */
function discardSocket(): void {
  const socket = ws;
  ws = null;
  if (!socket) return;
  detachSocket(socket);
  if (socket.readyState !== WebSocket.CLOSING && socket.readyState !== WebSocket.CLOSED) {
    try {
      socket.close();
    } catch {
      // already closing
    }
  }
}

/** 让所有挂起的请求立刻失败：连接断了它们不可能再有响应。 */
function rejectPendingRequests(error: Error): void {
  rejectWsReady?.(error);
  rejectWsReady = null;
  for (const cb of wsCallbacks.values()) cb.reject(error);
  wsCallbacks.clear();
}

/**
 * WebSocket 意外断开：清掉当前连接、reject 挂起请求，并排一次自动重连。
 * 4001 鉴权失败不走这里。`socket !== ws` 保证同一代连接只处理一次
 * （error + close、心跳超时 + close 会连续触发）。
 */
function handleSocketDown(socket: WebSocket, reason: WebUIConnectionReason): void {
  if (socket !== ws) return;
  ws = null;
  detachSocket(socket);
  if (socket.readyState !== WebSocket.CLOSING && socket.readyState !== WebSocket.CLOSED) {
    try {
      socket.close();
    } catch {
      // already closing
    }
  }
  stopHeartbeat();
  rejectPendingRequests(new Error("Connection to Fello was lost."));
  if (authFailed) return;
  scheduleReconnect(reason);
}

/** 排一次自动重连：失败次数递增、指数退避 + 抖动，到点调用 openSocket。 */
function scheduleReconnect(reason: WebUIConnectionReason): void {
  reconnectFailures += 1;
  const delay = nextReconnectDelay(reconnectFailures);
  console.warn(`[webui] Connection lost (${reason}), reconnecting in ${delay}ms`);
  markWebUIReconnecting(reason);
  clearReconnectTimer();
  reconnectTimer = window.setTimeout(() => {
    reconnectTimer = null;
    openSocket();
  }, delay);
}

function readWebUIToken(): string | null {
  if (!isWebUI) return null;
  return new URLSearchParams(window.location.search).get("token");
}

/**
 * 建一条新连接（断线重连也走这里）。统一用页面同源 + 固定路径 /ws：
 * dev 环境下由 Vite dev server 的 server.proxy 转发到 backend；生产环境下 backend 的
 * WebSocketServer 也只挂 /ws。这样隧道只需要暴露页面入口，不再要求 backend 端口可直连。
 * clientId 放进 query：服务端建连时就能识别客户端，重连后终端归属不变，且省掉一次
 * registerClient 往返。
 */
function openSocket(): void {
  const token = readWebUIToken();
  if (!token) {
    console.error("WebUI mode: No token found in URL");
    return;
  }
  clearReconnectTimer();
  discardSocket();
  stopHeartbeat();

  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const url =
    proto +
    "//" +
    window.location.host +
    "/ws?token=" +
    encodeURIComponent(token) +
    "&clientId=" +
    encodeURIComponent(clientId);
  let socket: WebSocket;
  try {
    socket = new WebSocket(url);
  } catch {
    // 构造失败（URL / 浏览器安全策略等）：按一次建连失败继续退避重试，别把循环打断。
    scheduleReconnect("connect-failed");
    return;
  }
  ws = socket;

  let opened = false;
  let connectTimer: number | null = null;
  const clearConnectTimer = (): void => {
    if (connectTimer === null) return;
    window.clearTimeout(connectTimer);
    connectTimer = null;
  };

  wsReadyPromise = new Promise<void>((resolve, reject) => {
    rejectWsReady = reject;
    socket.onopen = () => {
      if (socket !== ws) return;
      opened = true;
      clearConnectTimer();
      rejectWsReady = null;
      resolve();
      startHeartbeat();
      // 首次建连只把状态归零；断线后的恢复才让 epoch 自增（App 据此原地重同步）。
      const recovered = hasConnectedOnce || reconnectFailures > 0;
      hasConnectedOnce = true;
      reconnectFailures = 0;
      markWebUIConnected({ recovered });
    };
    socket.onerror = () => {
      if (socket !== ws) return;
      // 首次连接失败时某些浏览器不一定再给 close 事件，这里直接按断开处理。
      if (socket.readyState !== WebSocket.OPEN) {
        handleSocketDown(socket, opened ? "error" : "connect-failed");
      }
    };
  });
  // 避免无人 await 时产生 unhandled rejection（invokeIPC 仍会各自 await 到它）。
  void wsReadyPromise.catch(() => {});
  connectTimer = window.setTimeout(() => {
    connectTimer = null;
    if (socket !== ws || socket.readyState === WebSocket.OPEN) return;
    handleSocketDown(socket, "connect-failed");
  }, WS_CONNECT_TIMEOUT_MS);

  socket.onmessage = (event) => {
    if (socket !== ws) return;
    try {
      const msg = JSON.parse(event.data);
      if (msg.type === "pong") {
        handlePong();
      } else if (msg.type === "event") {
        emit(msg.channel, msg.payload);
      } else if (msg.type === "response") {
        const cb = wsCallbacks.get(msg.id);
        if (cb) {
          if (msg.error) cb.reject(new Error(msg.error));
          else cb.resolve(msg.response);
          wsCallbacks.delete(msg.id);
        }
      }
    } catch (err) {
      console.error("Failed to parse WS message", err);
    }
  };

  socket.onclose = (event) => {
    if (socket !== ws) return;
    if (event.code === 4001) {
      authFailed = true;
      clearConnectTimer();
      ws = null;
      detachSocket(socket);
      stopHeartbeat();
      clearReconnectTimer();
      rejectPendingRequests(new Error("Unauthorized"));
      showWebUIAuthErrorPage();
      return;
    }
    handleSocketDown(socket, opened ? "closed" : "connect-failed");
  };
}

/**
 * 跳过退避立即重连一次（用户点「重新连接」/ 网络恢复 / 回到前台时）。
 * 已有连接或正在握手时不做任何事。
 */
export function requestReconnectNow(): void {
  if (!isWebUI || authFailed) return;
  if (ws && ws.readyState !== WebSocket.CLOSED) return;
  clearReconnectTimer();
  openSocket();
}

/** 回到前台 / 页面恢复：补一次心跳检查，或从退避里立刻重连。 */
function checkConnectionOnResume(): void {
  if (document.hidden || authFailed) return;
  if (getWebUIConnectionState().status === "reconnecting") {
    requestReconnectNow();
    return;
  }
  const socket = ws;
  if (!socket) return;
  if (socket.readyState === WebSocket.CLOSING || socket.readyState === WebSocket.CLOSED) {
    handleSocketDown(socket, "closed");
    return;
  }
  // 还在握手时不要误判：交给 onopen / onerror 自己收尾。
  if (socket.readyState !== WebSocket.OPEN) return;
  sendHeartbeatPing(WS_RESUME_TIMEOUT_MS);
}

/** WebUI 模式下 URL 是否缺少 token（由 main.tsx 在挂载 App 前拦截，避免页面空转）。 */
export const webUIMissingToken = (() => {
  if (!isWebUI) return false;
  return !new URLSearchParams(window.location.search).get("token");
})();

if (isWebUI && readWebUIToken()) {
  openSocket();
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) checkConnectionOnResume();
  });
  window.addEventListener("online", () => {
    if (getWebUIConnectionState().status === "reconnecting") {
      requestReconnectNow();
      return;
    }
    // 网络恢复时连接可能已经半开：立刻发一次心跳确认，别等下一个 20s 周期。
    const socket = ws;
    if (socket && socket.readyState === WebSocket.OPEN) sendHeartbeatPing(WS_RESUME_TIMEOUT_MS);
  });
  window.addEventListener("pageshow", () => {
    checkConnectionOnResume();
  });
}

async function invokeIPC(channel: unknown, params?: unknown): Promise<unknown> {
  if (isWebUI) {
    // 重连期间立刻失败：请求属于断掉的那条连接，不能挂在等不到响应的 socket 上。
    if (getWebUIConnectionState().status === "reconnecting") {
      throw new Error("Connection to Fello was lost.");
    }
    try {
      await wsReadyPromise;
    } catch {
      throw new Error("Failed to connect to Fello.");
    }
    const socket = ws;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      throw new Error("Connection to Fello was lost.");
    }
    return new Promise((resolve, reject) => {
      const id = ++msgId;
      wsCallbacks.set(id, { resolve, reject });
      try {
        socket.send(JSON.stringify({ type: "request", id, channel, params }));
      } catch (error) {
        wsCallbacks.delete(id);
        reject(error);
      }
    });
  }
  // @ts-ignore
  return bridge.invoke(channel, params);
}

export const request = new Proxy(
  {},
  {
    get(_target, prop) {
      return (params: unknown) => invokeIPC(prop, params);
    },
  },
) as RequestClient;

export const subscribe = { on, off };

bridge.on("session-changed", (payload) => emit("session-changed", payload));
bridge.on("session-update", (payload) => emit("session-update", payload));
bridge.on("assistants-changed", (payload) => emit("assistants-changed", payload));
bridge.on("assistant-status-changed", (payload) => emit("assistant-status-changed", payload));
bridge.on("assistant-reminders-changed", (payload) => emit("assistant-reminders-changed", payload));
bridge.on("assistant-workers-changed", (payload) => emit("assistant-workers-changed", payload));
bridge.on("assistant-worker-update", (payload) => emit("assistant-worker-update", payload));
bridge.on("ask-user-request", (payload) => emit("ask-user-request", payload));
bridge.on("ask-user-response", (payload) => emit("ask-user-response", payload));
bridge.on("elicitation-request", (payload) => emit("elicitation-request", payload));
bridge.on("elicitation-response", (payload) => emit("elicitation-response", payload));
bridge.on("open-session-requested", (payload) => emit("open-session-requested", payload));
bridge.on("open-assistant-requested", (payload) => emit("open-assistant-requested", payload));
bridge.on("open-automation-task-requested", (payload) =>
  emit("open-automation-task-requested", payload),
);
bridge.on("mcp-oauth-open-url", (payload) => emit("mcp-oauth-open-url", payload));
bridge.on("mcp-oauth-status-changed", (payload) => emit("mcp-oauth-status-changed", payload));
bridge.on("terminal-output", (payload) => emit("terminal-output", payload));
bridge.on("terminal-exit", (payload) => emit("terminal-exit", payload));
bridge.on("agent-terminal-output", (payload) => emit("agent-terminal-output", payload));
bridge.on("webui-status-changed", (payload) => emit("webui-status-changed", payload));
bridge.on("tunnel-status-changed", (payload) => emit("tunnel-status-changed", payload));
bridge.on("fs-changed", (payload) => emit("fs-changed", payload));
bridge.on("git-changed", (payload) => emit("git-changed", payload));
bridge.on("projects-changed", (payload) => emit("projects-changed", payload));
bridge.on("sessions-changed", (payload) => emit("sessions-changed", payload));
bridge.on("ilink-status-changed", (payload) => emit("ilink-status-changed", payload));
bridge.on("ilink-active-session-changed", (payload) =>
  emit("ilink-active-session-changed", payload),
);
bridge.on("prompt-start", (payload) => emit("prompt-start", payload));
bridge.on("prompt-end", (payload) => emit("prompt-end", payload));
bridge.on("pending-prompts-changed", (payload) => emit("pending-prompts-changed", payload));
bridge.on("pending-prompt-failed", (payload) => emit("pending-prompt-failed", payload));
bridge.on("schedules-changed", (payload) => emit("schedules-changed", payload));
bridge.on("task-update", (payload) => emit("task-update", payload));
bridge.on("tasks-changed", (payload) => emit("tasks-changed", payload));
bridge.on("asr-transcript", (payload) => emit("asr-transcript", payload));
bridge.on("asr-error", (payload) => emit("asr-error", payload));
bridge.on("asr-closed", (payload) => emit("asr-closed", payload));
bridge.on("tts-audio", (payload) => emit("tts-audio", payload));
bridge.on("tts-error", (payload) => emit("tts-error", payload));
bridge.on("tts-closed", (payload) => emit("tts-closed", payload));
// 外设事件只在 Electron 下产生（WebUI 不装载外设运行时，这些 channel 永远不会到达）。
bridge.on("peripheral-status", (payload) => emit("peripheral-status", payload));
bridge.on("peripheral-key", (payload) => emit("peripheral-key", payload));
bridge.on("peripheral-audio", (payload) => emit("peripheral-audio", payload));
bridge.on("peripheral-audio-state", (payload) => emit("peripheral-audio-state", payload));
// Register client identity
void invokeIPC("registerClient", { clientId }).catch(() => {});
