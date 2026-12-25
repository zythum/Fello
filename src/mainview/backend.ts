import type { FelloIPCSchema } from "../shared/schema";
import { generateUUID } from "./lib/utils";
import { showWebUIAuthErrorPage } from "./lib/webui-auth-error";
import {
  getWebUIConnectionState,
  markWebUIDisconnected,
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
/** 「重新连接」探测超时。 */
const WS_PROBE_TIMEOUT_MS = 5_000;

let heartbeatTimer: number | null = null;
let pongTimeoutTimer: number | null = null;
let awaitingPong = false;
/** 首次握手 Promise 的 reject；握手结束后置空（已 resolve 时调用是空操作）。 */
let rejectWsReady: ((reason: unknown) => void) | null = null;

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

function sendHeartbeatPing(timeoutMs = WS_HEARTBEAT_TIMEOUT_MS): void {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  if (awaitingPong) return;
  awaitingPong = true;
  try {
    ws.send(JSON.stringify({ type: "ping" }));
  } catch {
    handleWebUISocketDown("heartbeat");
    return;
  }
  clearPongTimeout();
  pongTimeoutTimer = window.setTimeout(() => {
    pongTimeoutTimer = null;
    if (!awaitingPong) return;
    handleWebUISocketDown("heartbeat");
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

/**
 * WebSocket 意外断开：标记连接态、reject 所有挂起请求（让调用方立刻收尾，不再无限转圈
 * 或一直占着 session-lifecycle 的锁），并停掉心跳。4001 鉴权失败不走这里。
 */
function handleWebUISocketDown(reason: WebUIConnectionReason): void {
  stopHeartbeat();
  const error = new Error("Connection to Fello was lost.");
  // 还没握手完成的请求也在等这个 Promise，必须一起 reject 掉，否则它们会继续挂着。
  rejectWsReady?.(error);
  rejectWsReady = null;
  if (getWebUIConnectionState().status === "disconnected") return;
  console.warn("[webui] Connection lost:", reason);
  markWebUIDisconnected(reason);
  for (const cb of wsCallbacks.values()) cb.reject(error);
  wsCallbacks.clear();
  if (ws && ws.readyState !== WebSocket.CLOSING && ws.readyState !== WebSocket.CLOSED) {
    try {
      ws.close();
    } catch {
      // already closing
    }
  }
}

/** WebUI 模式下 URL 是否缺少 token（由 main.tsx 在挂载 App 前拦截，避免页面空转）。 */
export const webUIMissingToken = (() => {
  if (!isWebUI) return false;
  return !new URLSearchParams(window.location.search).get("token");
})();

if (isWebUI) {
  const urlParams = new URLSearchParams(window.location.search);
  const token = urlParams.get("token");

  if (token) {
    // 同源 + 固定路径 /ws：dev 下由 Vite dev server 的 server.proxy 转发到 backend；
    // 生产下 backend 的 WebSocketServer 也只挂 /ws。这样隧道只需要暴露页面入口，
    // 不再要求 backend 端口可直连。
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${proto}//${window.location.host}/ws?token=${token}`;
    ws = new WebSocket(wsUrl);

    let connectTimer: number | null = null;
    let opened = false;

    wsReadyPromise = new Promise((resolve, reject) => {
      rejectWsReady = reject;
      ws!.onopen = () => {
        opened = true;
        rejectWsReady = null;
        if (connectTimer !== null) {
          window.clearTimeout(connectTimer);
          connectTimer = null;
        }
        resolve();
        startHeartbeat();
      };
      ws!.onerror = (err) => {
        reject(err);
        if (connectTimer !== null) {
          window.clearTimeout(connectTimer);
          connectTimer = null;
        }
        // 首次连接失败时某些浏览器不一定再给 close 事件，这里直接标记断开。
        if (ws?.readyState !== WebSocket.OPEN) {
          handleWebUISocketDown(opened ? "error" : "connect-failed");
        }
      };
    });
    // 避免无人 await 时产生 unhandled rejection（invokeIPC 仍会各自 await 到它）。
    void wsReadyPromise.catch(() => {});
    connectTimer = window.setTimeout(() => {
      connectTimer = null;
      if (ws && ws.readyState !== WebSocket.OPEN) handleWebUISocketDown("connect-failed");
    }, WS_CONNECT_TIMEOUT_MS);

    ws.onmessage = (event) => {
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

    ws.onclose = (event) => {
      if (event.code === 4001) {
        stopHeartbeat();
        for (const cb of wsCallbacks.values()) cb.reject(new Error("Unauthorized"));
        wsCallbacks.clear();
        showWebUIAuthErrorPage();
        return;
      }
      handleWebUISocketDown("closed");
    };

    // 回到前台时检查连接是否还活着：后台期间心跳定时器被抑制，半开连接靠这里发现。
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) return;
      if (!ws) return;
      if (ws.readyState === WebSocket.CLOSING || ws.readyState === WebSocket.CLOSED) {
        handleWebUISocketDown("closed");
        return;
      }
      // 还在首连握手时不要误判：交给 onopen / onerror 自己收尾。
      if (ws.readyState !== WebSocket.OPEN) return;
      if (getWebUIConnectionState().status === "disconnected") return;
      sendHeartbeatPing(WS_RESUME_TIMEOUT_MS);
    });
  } else {
    console.error("WebUI mode: No token found in URL");
  }
}

async function invokeIPC(channel: unknown, params?: unknown): Promise<unknown> {
  if (isWebUI && ws) {
    // 已断开时立刻失败，不能把请求发到已关闭的 socket 上永挂（send 会被静默丢弃）。
    if (getWebUIConnectionState().status === "disconnected") {
      throw new Error("Connection to Fello was lost.");
    }
    try {
      await wsReadyPromise;
    } catch {
      throw new Error("Failed to connect to Fello.");
    }
    if (ws.readyState !== WebSocket.OPEN) {
      throw new Error("Connection to Fello was lost.");
    }
    return new Promise((resolve, reject) => {
      const id = ++msgId;
      wsCallbacks.set(id, { resolve, reject });
      try {
        ws!.send(JSON.stringify({ type: "request", id, channel, params }));
      } catch (error) {
        wsCallbacks.delete(id);
        reject(error);
      }
    });
  }
  // @ts-ignore
  return bridge.invoke(channel, params);
}

/**
 * 探测 WebUI 后端是否可达（只建一条临时 WS，不替换当前连接）：
 * - ok：后端与 token 都正常，可以整页 reload 重新初始化；
 * - unauthorized：token 失效（4001），应展示鉴权错误页；
 * - unreachable：网络 / 隧道 / 后端仍不可用。
 */
export function probeWebUIConnection(): Promise<"ok" | "unauthorized" | "unreachable"> {
  if (!isWebUI) return Promise.resolve("unreachable");
  const token = new URLSearchParams(window.location.search).get("token");
  if (!token) return Promise.resolve("unauthorized");
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const url = proto + "//" + window.location.host + "/ws?token=" + encodeURIComponent(token);
  return new Promise((resolve) => {
    let settled = false;
    const socket = new WebSocket(url);
    const finish = (result: "ok" | "unauthorized" | "unreachable"): void => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      socket.onopen = null;
      socket.onclose = null;
      socket.onerror = null;
      try {
        socket.close();
      } catch {
        // ignore
      }
      resolve(result);
    };
    const timer = window.setTimeout(() => finish("unreachable"), WS_PROBE_TIMEOUT_MS);
    socket.onopen = () => finish("ok");
    socket.onclose = (event) => finish(event.code === 4001 ? "unauthorized" : "unreachable");
    socket.onerror = () => finish("unreachable");
  });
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
