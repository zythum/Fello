import type { FelloIPCSchema } from "../shared/schema";
import { generateUUID } from "./lib/utils";
import { showWebUIAuthErrorPage } from "./lib/webui-auth-error";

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

    wsReadyPromise = new Promise((resolve, reject) => {
      ws!.onopen = () => resolve();
      ws!.onerror = (err) => reject(err);
    });

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === "event") {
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
      if (event.code !== 4001) return;
      for (const cb of wsCallbacks.values()) cb.reject(new Error("Unauthorized"));
      wsCallbacks.clear();
      showWebUIAuthErrorPage();
    };
  } else {
    console.error("WebUI mode: No token found in URL");
  }
}

async function invokeIPC(channel: unknown, params?: unknown): Promise<unknown> {
  if (isWebUI && ws) {
    await wsReadyPromise;
    return new Promise((resolve, reject) => {
      const id = ++msgId;
      wsCallbacks.set(id, { resolve, reject });
      ws!.send(JSON.stringify({ type: "request", id, channel, params }));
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
