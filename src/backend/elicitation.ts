import { randomUUID } from "crypto";
import type {
  CompleteElicitationNotification,
  CreateElicitationRequest,
  CreateElicitationResponse,
} from "@agentclientprotocol/sdk";
import type { ElicitationAction, ElicitationRequest } from "../shared/schema";
import type { BackendContext } from "./types";

/**
 * ACP elicitation（url 模式）在 Fello 侧的实现。
 *
 * Agent 通过 `elicitation/create` 请求用户去浏览器完成站外交互（典型是 OAuth 授权）：
 * 客户端只负责把用户送到这个 URL 并留下知情同意，凭据全程在 Agent 侧，
 * 不经过 ACP，也不进渲染层。
 */
export interface ElicitationPresentation {
  /** 协议侧的 elicitation 标识（由 Agent 提供）；缺省时自动生成。 */
  elicitationId?: string;
  /** Fello 会话 id；null 表示不属于任何会话（request 作用域）。 */
  sessionId: string | null;
  agentId: string | null;
  /** 会话标题等来源展示名，让用户知道是谁在请求。 */
  title: string | null;
  message: string;
  url: string;
}

export interface ElicitationModule {
  /** 呈递一次 URL elicitation，等待用户选择 accept / decline / cancel。 */
  present: (presentation: ElicitationPresentation) => Promise<ElicitationAction>;
  /** Agent 通知站外交互完成（`elicitation/complete`）：撤掉仍在等待的卡片。 */
  complete: (elicitationId: string) => void;
  getPendingElicitations: () => ElicitationRequest[];
  respondElicitation: (params: { elicitationId: string; action: ElicitationAction }) => void;
}

/**
 * 用户迟迟不点击时自动以 cancel 结束：否则 Agent 的这次请求会一直悬着。
 * 取值与 askUser 对齐（5 分钟）。
 */
const ELICITATION_TIMEOUT_MS = 5 * 60 * 1000;

export function createElicitationModule(ctx: BackendContext): ElicitationModule {
  const { sendEvent } = ctx;

  const pending = new Map<
    string,
    {
      resolve: (action: ElicitationAction) => void;
      timeoutId: ReturnType<typeof setTimeout>;
      request: ElicitationRequest;
    }
  >();

  function settle(elicitationId: string, action: ElicitationAction): void {
    const entry = pending.get(elicitationId);
    if (!entry) return;
    clearTimeout(entry.timeoutId);
    pending.delete(elicitationId);
    entry.resolve(action);
    // 多端同开：所有窗口都要跟着收起卡片。
    sendEvent("elicitation-response", { elicitationId, action });
  }

  function present(presentation: ElicitationPresentation): Promise<ElicitationAction> {
    const elicitationId = presentation.elicitationId ?? randomUUID();
    // 协议要求 Agent 保证未完成的 elicitationId 唯一；重复到达时丢弃新请求，避免覆盖正在等用户的选择。
    if (pending.has(elicitationId)) {
      console.warn("[elicitation] Duplicate elicitationId, responding cancel:", elicitationId);
      return Promise.resolve("cancel");
    }

    const request: ElicitationRequest = {
      elicitationId,
      sessionId: presentation.sessionId,
      agentId: presentation.agentId,
      title: presentation.title,
      message: presentation.message,
      url: presentation.url,
    };

    return new Promise<ElicitationAction>((resolve) => {
      const timeoutId = setTimeout(() => settle(elicitationId, "cancel"), ELICITATION_TIMEOUT_MS);
      pending.set(elicitationId, { resolve, timeoutId, request });
      // 没有任何窗口 / 客户端能展示卡片（如无头的 server、WebUI 没有在线客户端）：
      // 立刻按 cancel 结束，别让 Agent 的请求一直悬着等到超时（不广播 elicitation-response，
      // 因为压根没人收到 request）。
      if (!sendEvent("elicitation-request", request)) {
        console.warn(
          `[elicitation] No window/client to present ${elicitationId}, responding cancel.`,
        );
        clearTimeout(timeoutId);
        pending.delete(elicitationId);
        resolve("cancel");
      }
    });
  }

  function complete(elicitationId: string): void {
    // 未知 / 已完成（请求早已响应）的 id 按协议忽略；仍在等待的（用户还没点）直接撤掉并以 cancel 收尾。
    if (!pending.has(elicitationId)) return;
    settle(elicitationId, "cancel");
  }

  function getPendingElicitations(): ElicitationRequest[] {
    return [...pending.values()].map((entry) => entry.request);
  }

  function respondElicitation({
    elicitationId,
    action,
  }: {
    elicitationId: string;
    action: ElicitationAction;
  }): void {
    // 并发响应（两端同时点、或已超时）时 settle 是幂等的：第二个找不到 pending 就静默忽略。
    settle(elicitationId, action);
  }

  return { present, complete, getPendingElicitations, respondElicitation };
}

export interface ElicitationBridgeHandlers {
  onElicitationRequest: (params: CreateElicitationRequest) => Promise<CreateElicitationResponse>;
  onElicitationComplete: (params: CompleteElicitationNotification) => void;
}

/**
 * 把 ACPBridge 的 elicitation 回调接到 Fello 的 elicitation 模块。
 * `getSessionId` / `getTitle` 每次请求时求值（入参是协议侧的 ACP sessionId）：
 * 会话作用域的 elicitation 带上 Fello 会话 id 与展示标题，便于卡片显示来源。
 */
export function createElicitationBridgeHandlers(options: {
  elicitation: ElicitationModule;
  agentId: string;
  getSessionId: (acpSessionId: string) => string | null;
  getTitle: (acpSessionId: string) => string | null;
}): ElicitationBridgeHandlers {
  const { elicitation, agentId, getSessionId, getTitle } = options;
  return {
    onElicitationRequest: async (request) => {
      // 只声明了 url 模式；其它 mode（如 form）不支持，agent-bridge 层已按协议回 -32602，这里兜底 decline。
      // 联合类型里的「未来 mode」分支带索引签名，按 mode 收窄不掉，这里直接校验字段。
      const url = "url" in request ? request.url : undefined;
      const elicitationId = "elicitationId" in request ? request.elicitationId : undefined;
      if (request.mode !== "url" || typeof url !== "string" || typeof elicitationId !== "string") {
        return { action: "decline" };
      }
      const acpSessionId = "sessionId" in request ? String(request.sessionId) : null;
      const action = await elicitation.present({
        elicitationId,
        sessionId: acpSessionId ? getSessionId(acpSessionId) : null,
        agentId,
        title: acpSessionId ? getTitle(acpSessionId) : null,
        message: request.message,
        url,
      });
      return { action };
    },
    onElicitationComplete: (notification) => {
      elicitation.complete(notification.elicitationId);
    },
  };
}
