import { randomUUID } from "crypto";
import type {
  ContentBlock,
  SessionNotification,
  InitializeResponse,
} from "@agentclientprotocol/sdk";
import type { Usage } from "@agentclientprotocol/sdk/unstable";
import type { BackendContext } from "../types";
import type { BridgeConnectModule } from "../bridge-connect";
import type { AskUserModule } from "../ask-user";
import type { ShareToUserModule } from "../share-to-user";
import type { SkillsModule } from "../skills";
import type { SearchModule } from "../search";
import type {
  Feature,
  ProjectInfo,
  SessionModelState,
  SessionModeState,
  SessionThoughtLevelState,
  SessionNotificationFelloExt,
  SessionTokenUsage,
  FelloIPCSchema,
  PendingPromptInfo,
  PendingPromptsState,
} from "../../shared/schema";
import { ALL_FEATURES, NOTIFICATION_SUMMARY_LENGTH } from "../../shared/constants";
import { normalizeSessionTitle, resolveSessionTitle } from "../../shared/session-title";
import {
  buildConversationDocument,
  buildConversationTurns,
  stringifyConversationDocument,
} from "../../shared/conversation";
import { startSocketServer, generateSocketPath, type SocketServer } from "../socket-server";
import { writeActiveSessionId } from "../ilink/ilink-bridge";
import { t } from "../i18n";
import { buildMcpServersConfig } from "./mcp-config";
import type { FeatureModules } from "../feature-modules";
import {
  createNotificationHandler,
  flushIlinkMedia,
  flushIlinkReply,
  startIlinkTyping,
} from "./notifications";
import type { IlinkState } from "../ilink";
import type { ImageGenerationModule } from "../image-generation";
import type { ToolboxModule } from "../toolbox";
import type { AssistantManager } from "../assistant";
import { isAssistantBusyError } from "../assistant/errors";
import { markIlinkErrorReported } from "./ilink-error";

// ── Types ────────────────────────────────────────────────────────────

export interface SessionResult {
  sessionId: string;
  initializeInfo: InitializeResponse | null;
  models: SessionModelState | null;
  modes: SessionModeState | null;
  thoughtLevels: SessionThoughtLevelState | null;
}

export interface SessionModule {
  broadcastAndSaveSessionUpdate: (sessionId: string, notification: SessionNotification) => void;
  clearSession: () => void;
  newSession: (params: {
    projectId: string;
    agentId: string;
    mcpServers?: string[];
    permissionMode?: "ask" | "allow-all";
    features?: Feature[];
  }) => Promise<SessionResult>;
  loadSession: (params: { sessionId: string; force?: boolean }) => Promise<SessionResult>;
  getSessionHistorySegment: (params: { sessionId: string; segmentId?: number }) => Promise<{
    segmentId: number;
    previousSegmentId?: number;
    messages: SessionNotificationFelloExt[];
  }>;
  getSessionTokenUsage: (params: {
    sessionId: string;
  }) => Promise<{ records: SessionTokenUsage[] }>;
  /** Serialized conversation (JSON) for the download button in the session header. */
  exportConversation: (sessionId: string) => Promise<{ filename: string; json: string }>;
  sendPrompt: (params: {
    sessionId: string;
    contents: ContentBlock[];
    /**
     * 外部渠道（iLink）发起。会暂停待发送队列（保留内容），因为微信端看不到、也管不了
     * 桌面队列；助理正在 Dream 时先取消它再发送，避免手机端等完整一轮沉淀。
     */
    source?: "ilink";
  }) => Promise<{
    stopReason: string;
    usage?: Usage | null;
    error?: string;
    /** 这一轮没有开始：消息已进入待发送队列（助理 Dream 竞态）。 */
    queued?: boolean;
  }>;
  /** 取消当前回合；一定会暂停待发送队列（autoSend 置 false）。 */
  cancelPrompt: (params: { sessionId: string }) => Promise<void>;
  enqueuePendingPrompt: (params: {
    sessionId: string;
    contents: ContentBlock[];
  }) => PendingPromptsState;
  listPendingPrompts: (params: { sessionId: string }) => PendingPromptsState;
  cancelPendingPrompt: (params: { sessionId: string; id: string }) => PendingPromptsState;
  /** 登记立即发送指定待发送项；是否可执行由 flush 判断（streaming / Dream / wake），剩余项在该轮正常结束后继续 FIFO。 */
  sendPendingPromptNow: (params: { sessionId: string; id: string }) => void;
  /** 会话被关闭 / 删除时清空它的待发送队列（不广播给已不存在的会话）。 */
  clearPendingPrompts: (sessionId: string) => void;
  /**
   * 暂停自动发送（保留队列内容）。用于「用户主动停止」类操作：
   * 停止回合（cancelPrompt）与从输入区停止 Dream。
   */
  pausePendingPrompts: (sessionId: string) => void;
  updateSession: (params: { sessionId: string; [key: string]: unknown }) => Promise<void>;
  changeWorkDir: () => Promise<{ ok: boolean; cwd: null }>;
  closeSession: (params: { sessionId: string }) => Promise<void>;
  deleteSession: (sessionId: string) => Promise<void>;
  getSessionDataSystemPath: (params: { sessionId: string }) => string | null;
  resetAgentSessions: (agentId: string) => Promise<number>;
  deleteAgentSessions: (agentId: string) => Promise<string[]>;
  getModels: (params: { sessionId: string }) => Promise<SessionModelState | null>;
  setModel: (params: { sessionId: string; modelId: string }) => Promise<void>;
  getModes: (params: { sessionId: string }) => Promise<SessionModeState | null>;
  setMode: (params: { sessionId: string; modeId: string }) => Promise<void>;
  getThoughtLevels: (params: { sessionId: string }) => Promise<SessionThoughtLevelState | null>;
  setThoughtLevel: (params: { sessionId: string; thoughtLevelId: string }) => Promise<void>;
  /** Whether the session (or the assistant pseudo session) is currently running a turn. */
  isSessionStreaming: (sessionId: string) => boolean;
}

import type { MemoryModule } from "../memory";

export interface SessionDeps {
  bridgeConnect: BridgeConnectModule;
  askUser: AskUserModule;
  shareToUser: ShareToUserModule;
  skills: SkillsModule;
  search: SearchModule;
  memory: MemoryModule;
  imageGeneration: ImageGenerationModule;
  toolbox: ToolboxModule;
  ilink: IlinkState;
  assistant: AssistantManager;
}

// ── Factory ──────────────────────────────────────────────────────────

export function createSessionModule(ctx: BackendContext, deps: SessionDeps): SessionModule {
  const { sendEvent, storage } = ctx;
  const {
    bridgeConnect,
    askUser,
    shareToUser,
    skills,
    search,
    memory,
    imageGeneration,
    toolbox,
    ilink: ilinkState,
    assistant,
  } = deps;

  const featureModules: FeatureModules = {
    skills,
    askUser,
    shareToUser,
    search,
    memory,
    imageGeneration,
    toolbox,
  };
  // ── Pending Prompts ────────────────────────────────────────────────
  // 流式生成期间用户提交的 Prompt 暂存在 backend 内存：关闭 / 重开窗口不丢，
  // backend 进程退出才清空。队列带 autoSend 标记，只有正常 end_turn 才按 FIFO 续发；
  // 取消 / 报错 / iLink 接管会暂停，等用户手动继续。

  interface PendingPrompt {
    id: string;
    contents: ContentBlock[];
    createdAt: number;
  }

  const pendingPrompts = new Map<string, PendingPrompt[]>();
  const flushingPendingSessions = new Set<string>();
  /**
   * 自动发送被暂停的 session。队列为空时移除；缺省视为可自动发送。
   * 非正常 end_turn / iLink 接管会暂停；手动发送或队列清空会恢复。
   */
  const pausedPendingPrompts = new Set<string>();
  /** 空闲事件监听（pending 队列只消费这个，不再轮询）。 */
  const idleListeners = new Map<string, Set<() => void>>();
  const pendingIdleUnsubs = new Map<string, () => void>();
  const assistantIdleUnsubs = new Map<string, () => void>();
  /**
   * 每次清空队列时递增。自动发送失败时用它判断队列是否已被主动清空（关闭 / 删除 /
   * 禁用），避免对已经清理的会话再弹失败提示。
   */
  const pendingPromptEpochs = new Map<string, number>();

  function toPendingPromptInfo(item: PendingPrompt): PendingPromptInfo {
    const textBlock = item.contents.find((content) => content.type === "text");
    return {
      id: item.id,
      text: textBlock?.type === "text" ? textBlock.text : "",
      attachmentCount: item.contents.filter((content) => content.type !== "text").length,
      createdAt: item.createdAt,
    };
  }

  function pendingPromptInfos(sessionId: string): PendingPromptInfo[] {
    return (pendingPrompts.get(sessionId) ?? []).map(toPendingPromptInfo);
  }

  function isPendingAutoSend(sessionId: string): boolean {
    return !pausedPendingPrompts.has(sessionId);
  }

  function pendingPromptsState(sessionId: string): PendingPromptsState {
    return {
      prompts: pendingPromptInfos(sessionId),
      autoSend: isPendingAutoSend(sessionId),
    };
  }

  function broadcastPendingPrompts(sessionId: string): void {
    sendEvent("pending-prompts-changed", {
      sessionId,
      ...pendingPromptsState(sessionId),
    });
  }

  /** 暂停自动发送；队列为空时保持缺省的可自动发送。 */
  function pausePendingQueue(sessionId: string): void {
    if ((pendingPrompts.get(sessionId)?.length ?? 0) === 0) return;
    if (pausedPendingPrompts.has(sessionId)) return;
    pausedPendingPrompts.add(sessionId);
    broadcastPendingPrompts(sessionId);
  }

  /** 手动发送 / 队列清空后恢复自动发送；返回是否真的从暂停状态恢复。 */
  function resumePendingQueue(sessionId: string): boolean {
    return pausedPendingPrompts.delete(sessionId);
  }

  function assertPendingPromptOwner(sessionId: string): void {
    if (assistant.isAssistantSession(sessionId)) return;
    if (!storage.getSession(sessionId)) throw new Error("Session does not exist");
  }

  /** 只有正常 end_turn 才自动续发队列；取消 / 报错 / 达到上限时留给用户决定。 */
  function isNormalTurnEnd(
    response: { stopReason?: string; error?: string } | undefined,
    promptError?: string,
  ): boolean {
    return !promptError && response?.stopReason === "end_turn" && !response.error;
  }

  /** 会话与助理统一的回合收尾：iLink 回复收尾 + 待发送队列状态迁移。 */
  function finishPromptTurn(
    sessionId: string,
    promptResponse: PromptTurnResult | undefined,
    promptError?: string,
    source?: "ilink",
    queued = false,
  ): void {
    finishIlinkTurn(sessionId, { promptResponse, promptError }, source);
    if (isNormalTurnEnd(promptResponse, promptError) || queued) {
      // queued 表示这一轮没有开始、消息已重新入队（助理 Dream / 流式竞态），
      // 队列要像正常结束一样继续，而不是被暂停。
      notifyChatIdle(sessionId);
    } else {
      pausePendingQueue(sessionId);
    }
  }

  /** 新用户轮次开始前，清掉上一轮遗留的 ask-user 请求（会话与助理一致）。 */
  async function clearPendingAskUser(sessionId: string): Promise<void> {
    const pending = await askUser.getPendingAskUserRequests({ sessionId });
    for (const req of pending) {
      try {
        await askUser.respondAskUser({
          sessionId,
          askUserId: req.askUserId,
          value: null,
          reason: "",
        });
      } catch (err) {
        console.warn("[SendPrompt] Respond Previous Ask User Error", err);
      }
    }
  }

  /** 会话与助理统一的前置：待发送队列暂停/恢复 + 清 ask-user + iLink 等 Dream。 */
  async function preparePromptTurn(sessionId: string, source?: "ilink"): Promise<void> {
    if (source === "ilink") {
      // 外部接管：保留已写好的队列，但暂停自动发送，避免 Dream 结束后自动续发抢先。
      pausePendingQueue(sessionId);
      if (assistant.isAssistantSession(sessionId)) {
        // 微信消息优先于记忆沉淀：取消正在进行的 Dream，等它收尾（取消后几乎立即结束）
        // 再发送这条消息。桌面端消息仍走待发送队列，等 Dream 自然结束。
        assistant.cancelDream(sessionId);
        await assistant.waitForDream(sessionId);
      }
    } else if (resumePendingQueue(sessionId)) {
      // 用户直接发新消息：解除暂停；该轮正常结束后队列继续 FIFO。
      broadcastPendingPrompts(sessionId);
    }

    if (isSessionStreaming(sessionId)) await clearPendingAskUser(sessionId);
  }

  function enqueuePendingPrompt({
    sessionId,
    contents,
  }: {
    sessionId: string;
    contents: ContentBlock[];
  }): PendingPromptsState {
    assertPendingPromptOwner(sessionId);
    if (contents.length === 0) return pendingPromptsState(sessionId);
    const queue = pendingPrompts.get(sessionId) ?? [];
    // 新一批消息从可自动发送开始；暂停状态只属于已有队列。
    if (queue.length === 0) resumePendingQueue(sessionId);
    queue.push({ id: randomUUID(), contents, createdAt: Date.now() });
    pendingPrompts.set(sessionId, queue);
    broadcastPendingPrompts(sessionId);
    ensurePendingIdleListener(sessionId);
    // 已经空闲时立即尝试；忙时等 onChatIdle。
    if (isPendingAutoSend(sessionId)) void flushNextPendingPrompt(sessionId);
    return pendingPromptsState(sessionId);
  }

  function listPendingPrompts({ sessionId }: { sessionId: string }): PendingPromptsState {
    return pendingPromptsState(sessionId);
  }

  function cancelPendingPrompt({
    sessionId,
    id,
  }: {
    sessionId: string;
    id: string;
  }): PendingPromptsState {
    const queue = pendingPrompts.get(sessionId);
    if (queue) {
      const next = queue.filter((item) => item.id !== id);
      if (next.length === 0) {
        pendingPrompts.delete(sessionId);
        resumePendingQueue(sessionId);
        disposeChatIdle(sessionId);
      } else {
        pendingPrompts.set(sessionId, next);
      }
      broadcastPendingPrompts(sessionId);
    }
    return pendingPromptsState(sessionId);
  }

  /**
   * 立即发送指定的待发送项（用户在待发送列表点「发送」）。
   *
   * 把它移到队首后走统一的 flush 路径，复用并发保护与失败处理；剩余项仍在队列里，
   * 这一轮正常 end_turn 后会继续 FIFO。
   */
  function sendPendingPromptNow({ sessionId, id }: { sessionId: string; id: string }): void {
    const queue = pendingPrompts.get(sessionId);
    const index = queue?.findIndex((item) => item.id === id) ?? -1;
    if (!queue || index === -1) return;

    if (index > 0) {
      const [item] = queue.splice(index, 1);
      queue.unshift(item);
      pendingPrompts.set(sessionId, queue);
    }
    // 手动发送即恢复自动发送：这一轮正常结束后，剩余项继续 FIFO。
    resumePendingQueue(sessionId);
    broadcastPendingPrompts(sessionId);
    ensurePendingIdleListener(sessionId);
    // 只登记发送意图；忙时等 onChatIdle 再尝试。
    void flushNextPendingPrompt(sessionId);
  }

  function pendingPromptEpoch(sessionId: string): number {
    return pendingPromptEpochs.get(sessionId) ?? 0;
  }

  function clearPendingPrompts(sessionId: string): void {
    // 即使队列为空（某条正在发送、已出队）也要递增，让失败回调知道队列已被主动清空。
    pendingPromptEpochs.set(sessionId, pendingPromptEpoch(sessionId) + 1);
    resumePendingQueue(sessionId);
    disposeChatIdle(sessionId);
    if (!pendingPrompts.delete(sessionId)) return;
    broadcastPendingPrompts(sessionId);
  }

  type PendingQueueBlocker = "closing" | "flushing" | "streaming" | "dreaming" | "wake";

  /** 当前阻塞待发送队列的原因；null 表示可以开始下一条。 */
  function pendingQueueBlocker(sessionId: string): PendingQueueBlocker | null {
    if (closingSessionIds.has(sessionId)) return "closing";
    if (flushingPendingSessions.has(sessionId)) return "flushing";
    if (isSessionStreaming(sessionId)) return "streaming";
    if (!assistant.isAssistantSession(sessionId)) return null;

    const status = assistant.getStatus(sessionId);
    if (status.dreaming) return "dreaming";
    // wake（提醒 / worker 事件）优先于用户待发送队列：等活跃 wake 结束再发送。
    if (assistant.hasPendingWakes(sessionId)) return "wake";
    return null;
  }

  /** 聊天是否真正空闲（closing / flushing / streaming / Dream / wake 都算忙）。 */
  function isChatIdle(sessionId: string): boolean {
    return pendingQueueBlocker(sessionId) === null;
  }

  function notifyChatIdle(sessionId: string): void {
    if (!isChatIdle(sessionId)) return;
    const listeners = idleListeners.get(sessionId);
    if (!listeners) return;
    for (const listener of [...listeners]) {
      if (!isChatIdle(sessionId)) break;
      listener();
    }
  }

  function onChatIdle(sessionId: string, listener: () => void): () => void {
    let listeners = idleListeners.get(sessionId);
    if (!listeners) {
      listeners = new Set();
      idleListeners.set(sessionId, listeners);
    }
    listeners.add(listener);
    // 注册时已经空闲也要补一次；否则入队 / 手动发送可能等不到下一次状态变化。
    if (isChatIdle(sessionId)) queueMicrotask(listener);
    return () => {
      const current = idleListeners.get(sessionId);
      current?.delete(listener);
      if (current && current.size === 0) idleListeners.delete(sessionId);
    };
  }

  /** assistant 的 wake / Dream 结束会主动通知；session 由 finishPromptTurn 通知。 */
  function ensureAssistantIdleBridge(sessionId: string): void {
    if (!assistant.isAssistantSession(sessionId)) return;
    if (assistantIdleUnsubs.has(sessionId)) return;
    assistantIdleUnsubs.set(
      sessionId,
      assistant.onIdle(sessionId, () => notifyChatIdle(sessionId)),
    );
  }

  function ensurePendingIdleListener(sessionId: string): void {
    if (pendingIdleUnsubs.has(sessionId)) return;
    ensureAssistantIdleBridge(sessionId);
    pendingIdleUnsubs.set(
      sessionId,
      onChatIdle(sessionId, () => {
        void flushNextPendingPrompt(sessionId);
      }),
    );
  }

  function disposeChatIdle(sessionId: string): void {
    pendingIdleUnsubs.get(sessionId)?.();
    pendingIdleUnsubs.delete(sessionId);
    assistantIdleUnsubs.get(sessionId)?.();
    assistantIdleUnsubs.delete(sessionId);
    idleListeners.delete(sessionId);
  }

  async function flushNextPendingPrompt(sessionId: string): Promise<void> {
    const queue = pendingPrompts.get(sessionId);
    if (!queue || queue.length === 0) return;
    if (!isPendingAutoSend(sessionId)) return;
    // 忙时直接返回；状态变化时会通过 notifyChatIdle 再触发。
    if (!isChatIdle(sessionId)) return;

    const next = queue[0];
    if (!next) return;
    queue.shift();
    if (queue.length === 0) {
      pendingPrompts.delete(sessionId);
      resumePendingQueue(sessionId);
      disposeChatIdle(sessionId);
    }
    broadcastPendingPrompts(sessionId);

    flushingPendingSessions.add(sessionId);
    const epoch = pendingPromptEpoch(sessionId);
    try {
      const result = await sendPrompt({ sessionId, contents: next.contents });
      // 有些失败是正常 resolve（max_tokens / refusal / agent 级 error），不会进 catch；
      // 这里补一次失败提示，但不打扰用户主动取消的 cancelled。
      if (!isNormalTurnEnd(result) && result.stopReason !== "cancelled") {
        const ownerExists =
          assistant.isAssistantSession(sessionId) || Boolean(storage.getSession(sessionId));
        if (
          !closingSessionIds.has(sessionId) &&
          ownerExists &&
          pendingPromptEpoch(sessionId) === epoch
        ) {
          // 不在 backend 做文案映射：前端按自己的语言与 stopReason 文案展示。
          sendEvent("pending-prompt-failed", {
            sessionId,
            ...(result.error ? { error: result.error } : {}),
            stopReason: result.stopReason,
          });
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[backend] Failed to send pending prompt for ${sessionId}:`, message);
      // 不把消息放回队列：sendPrompt 抛错前可能已经广播并持久化了用户消息，放回会重复发送；
      // 静默排到队首但不再自动重试，也只会留下一条卡住的条目。
      // 会话已关闭 / 删除 / 队列被主动清空时不提示；否则通知渲染层弹 toast。
      const ownerExists =
        assistant.isAssistantSession(sessionId) || Boolean(storage.getSession(sessionId));
      if (
        !closingSessionIds.has(sessionId) &&
        ownerExists &&
        pendingPromptEpoch(sessionId) === epoch
      ) {
        sendEvent("pending-prompt-failed", { sessionId, error: message });
        // 失败后暂停剩余队列，避免连续失败；用户可手动发送。
        pausePendingQueue(sessionId);
      }
    } finally {
      flushingPendingSessions.delete(sessionId);
      // finishPromptTurn 触发 notifyChatIdle 时 flushing 还是 true，会被当成忙；
      // 清掉 flushing 后再补一次，让正常结束后的剩余项继续 FIFO。
      if ((pendingPrompts.get(sessionId)?.length ?? 0) > 0) notifyChatIdle(sessionId);
    }
  }

  const notif = createNotificationHandler(ctx, { ilink: ilinkState });

  // Wire broadcastAndSaveSessionUpdate into bridgeConnect
  bridgeConnect.setBroadcast(notif.broadcastAndSaveSessionUpdate);

  // ── Session Socket Servers ─────────────────────────────────────────

  const sessionSocketServers = new Map<string, SocketServer>();

  async function createSessionSocketServer(
    sessionId: string,
    options: {
      socketPath: string;
      project: ProjectInfo;
    },
  ): Promise<SocketServer> {
    const existing = sessionSocketServers.get(sessionId);
    if (existing && existing.socketPath === options.socketPath) return existing;
    if (existing) {
      existing.stop();
      sessionSocketServers.delete(sessionId);
    }
    const server = await startSocketServer(options.socketPath);
    toolbox.registerToolboxRoute(server, options.project.cwd);
    skills.registerSkillsRoute(server, options.project.cwd);
    search.registerSearchRoute(server, options.project.cwd);
    imageGeneration.registerImageGenerationRoute(server, sessionId);
    memory.registerMemoryRoute(server, options.project.id, sessionId);
    askUser.registerAskUserRoute(server, sessionId);
    shareToUser.registerShareToUserRoute(server, sessionId);
    sessionSocketServers.set(sessionId, server);
    return server;
  }

  function stopSessionSocketServer(sessionId: string) {
    const ss = sessionSocketServers.get(sessionId);
    if (ss) ss.stop();
    sessionSocketServers.delete(sessionId);
  }

  // ── Handlers ───────────────────────────────────────────────────────

  function clearSession() {
    for (const ss of sessionSocketServers.values()) ss.stop();
    sessionSocketServers.clear();
    for (const sessionId of new Set([
      ...pendingPrompts.keys(),
      ...flushingPendingSessions,
      ...pendingIdleUnsubs.keys(),
      ...assistantIdleUnsubs.keys(),
      ...idleListeners.keys(),
    ])) {
      pendingPromptEpochs.set(sessionId, pendingPromptEpoch(sessionId) + 1);
      disposeChatIdle(sessionId);
    }
    pendingPrompts.clear();
    flushingPendingSessions.clear();
    pausedPendingPrompts.clear();
    idleListeners.clear();
    pendingIdleUnsubs.clear();
    assistantIdleUnsubs.clear();
    notif.clear();
  }

  async function newSession({
    projectId,
    agentId,
    mcpServers,
    permissionMode,
    features,
  }: {
    projectId: string;
    agentId: string;
    mcpServers?: string[];
    permissionMode?: "ask" | "allow-all";
    features?: Feature[];
  }) {
    const project = storage.getProject(projectId);
    if (!project) throw new Error("Project does not exist");

    // Use a temporary key for the bridge; will be re-keyed to sessionInfo.id after
    const tempKey = `pending:${randomUUID()}`;
    const b = await bridgeConnect.ensureBridge(tempKey, agentId, project.cwd);

    const socketPath = generateSocketPath(randomUUID());
    const sessionMcpIds =
      mcpServers ??
      (storage.getSettings().mcpServers || []).filter((s) => !s.disabled).map((s) => s.id);
    const effectiveFeatures: Feature[] = features ?? ALL_FEATURES;
    const activeMcpServers = buildMcpServersConfig(
      sessionMcpIds,
      { project, socketPath, features: effectiveFeatures },
      ctx,
      featureModules,
    );

    const {
      sessionId: resumeId,
      models,
      modes,
      thoughtLevels,
    } = await b.newSession({ cwd: project.cwd, mcpServers: activeMcpServers });
    const sessionInfo = storage.createSession(project.id, resumeId, agentId, {
      mcpServers: sessionMcpIds,
      features: effectiveFeatures,
      permissionMode: permissionMode ?? "ask",
      models: models ?? null,
      modes: modes ?? null,
      thoughtLevels: thoughtLevels ?? null,
      initializeInfo: b.initializeInfo,
    });

    // Bridge is already connected at this point (onSessionConnect fired during b.newSession)
    storage.updateSession(sessionInfo.id, { connectionStatus: "connected" }, false);

    // Re-key bridge from tempKey to the real sessionId
    bridgeConnect.rekeyBridge(tempKey, sessionInfo.id);

    await createSessionSocketServer(sessionInfo.id, {
      socketPath,
      project,
    });
    sendEvent("sessions-changed", undefined);
    return {
      sessionId: sessionInfo.id,
      initializeInfo: b.initializeInfo,
      models: models ?? null,
      modes: modes ?? null,
      thoughtLevels: thoughtLevels ?? null,
    };
  }

  /** Each assistant has its own bridge; a load is just "make sure it is connected". */
  async function loadAssistantSession(assistantId: string): Promise<SessionResult> {
    await assistant.start(assistantId);
    const status = assistant.getStatus(assistantId);
    return {
      sessionId: assistantId,
      initializeInfo: null,
      models: status.models,
      modes: null,
      thoughtLevels: status.thoughtLevels,
    };
  }

  const sessionLoadPromiseMap = new Map<string, ReturnType<typeof _loadSession>>();
  const closingSessionIds = new Set<string>();
  async function loadSession({ sessionId, force }: { sessionId: string; force?: boolean }) {
    if (closingSessionIds.has(sessionId)) throw new Error("Session is closing");
    if (assistant.isAssistantSession(sessionId)) return loadAssistantSession(sessionId);
    const last = sessionLoadPromiseMap.get(sessionId);
    if (last) {
      if (force) throw new Error("Session is already loading");
      return last;
    }
    const current = _loadSession({ sessionId, force });
    sessionLoadPromiseMap.set(sessionId, current);
    current.finally(() => {
      sessionLoadPromiseMap.delete(sessionId);
    });
    return current;
  }

  async function _loadSession({ sessionId, force }: { sessionId: string; force?: boolean }) {
    const session = storage.getSession(sessionId);
    if (!session) throw new Error("Session does not exist");
    const project = storage.getProject(session.projectId);
    if (!project) throw new Error("Project does not exist");

    let b = await bridgeConnect.ensureBridge(session.id, session.agentId, session.cwd);

    if (b.isSessionLoaded(session.resumeId) && !force) {
      return {
        sessionId: session.id,
        initializeInfo: b.initializeInfo,
        models: b.getModelState(session.resumeId) ?? session.models,
        modes: b.getModeState(session.resumeId) ?? session.modes,
        thoughtLevels: b.getThoughtLevelState(session.resumeId) ?? session.thoughtLevels,
      };
    }

    if (session.isStreaming) {
      storage.updateSession(sessionId, { isStreaming: false });
      session.isStreaming = false;
      sendEvent("session-changed", { session });
    }

    // Force: kill the entire bridge connection and re-establish
    if (force) {
      if (b.isSessionLoaded(session.resumeId)) {
        await b.closeSession(session.resumeId);
      }
      await bridgeConnect.killBridge(session.id);
      await stopSessionSocketServer(session.id);
      b = await bridgeConnect.ensureBridge(session.id, session.agentId, session.cwd);
    }

    const existingSocketServer = sessionSocketServers.get(session.id);
    const socketPath = existingSocketServer
      ? existingSocketServer.socketPath
      : generateSocketPath(randomUUID());
    const activeMcpServers = buildMcpServersConfig(
      session.mcpServers,
      { project, socketPath, features: session.features },
      ctx,
      featureModules,
    );

    notif.addRestoring(session.id);
    let loadResult;
    try {
      loadResult = await b.loadSession({
        sessionId: session.resumeId,
        cwd: session.cwd,
        mcpServers: activeMcpServers,
      });
      await createSessionSocketServer(session.id, {
        socketPath,
        project,
      });
    } finally {
      notif.removeRestoring(session.id);
    }

    let finalModels = loadResult?.models ?? null;
    let finalModes = loadResult?.modes ?? null;
    let finalThoughtLevels = loadResult?.thoughtLevels ?? null;
    let shouldUpdateCache = false;

    if (finalModels) {
      shouldUpdateCache = true;
    } else {
      const c = b.getModelState(session.resumeId);
      if (c) {
        finalModels = c;
        shouldUpdateCache = true;
      } else finalModels = session.models;
    }

    if (finalModes) {
      shouldUpdateCache = true;
    } else {
      const c = b.getModeState(session.resumeId);
      if (c) {
        finalModes = c;
        shouldUpdateCache = true;
      } else finalModes = session.modes;
    }

    if (finalThoughtLevels) {
      shouldUpdateCache = true;
    } else {
      const c = b.getThoughtLevelState(session.resumeId);
      if (c) {
        finalThoughtLevels = c;
        shouldUpdateCache = true;
      } else finalThoughtLevels = session.thoughtLevels;
    }

    // Some agents (e.g., CodeBuddy) don't persist model/mode/thought_level
    // selection across session resume — they return the default currentValue.
    // If the cached SessionInfo has a valid selection that's still in the
    // available list, prefer it over the agent's reset value, and push the
    // corrected selection back to the agent so it uses the right model.
    const restorePushback: Promise<unknown>[] = [];

    if (
      finalModels &&
      session.models?.currentModelId &&
      finalModels.currentModelId !== session.models.currentModelId &&
      finalModels.availableModels.some((m) => m.modelId === session.models!.currentModelId)
    ) {
      const cachedModelId = session.models.currentModelId;
      finalModels = { ...finalModels, currentModelId: cachedModelId };
      restorePushback.push(
        b
          .setSessionModel({ sessionId: session.resumeId, modelId: cachedModelId })
          .catch((err) => console.warn("[loadSession] Failed to restore model selection:", err)),
      );
    }

    if (
      finalModes &&
      session.modes?.currentModeId &&
      finalModes.currentModeId !== session.modes.currentModeId &&
      finalModes.availableModes.some((m) => m.id === session.modes!.currentModeId)
    ) {
      const cachedModeId = session.modes.currentModeId;
      finalModes = { ...finalModes, currentModeId: cachedModeId };
      restorePushback.push(
        b
          .setSessionMode({ sessionId: session.resumeId, modeId: cachedModeId })
          .catch((err) => console.warn("[loadSession] Failed to restore mode selection:", err)),
      );
    }

    if (
      finalThoughtLevels &&
      session.thoughtLevels?.currentThoughtLevelId &&
      finalThoughtLevels.currentThoughtLevelId !== session.thoughtLevels.currentThoughtLevelId &&
      finalThoughtLevels.availableThoughtLevels.some(
        (m) => m.id === session.thoughtLevels!.currentThoughtLevelId,
      )
    ) {
      const cachedId = session.thoughtLevels.currentThoughtLevelId;
      finalThoughtLevels = { ...finalThoughtLevels, currentThoughtLevelId: cachedId };
      restorePushback.push(
        b
          .setThoughtLevel({ sessionId: session.resumeId, thoughtLevelId: cachedId })
          .catch((err) => console.warn("[loadSession] Failed to restore thought level:", err)),
      );
    }

    // Wait for pushback to complete so the agent has the correct selection
    // before the user sends the next prompt.
    if (restorePushback.length > 0) {
      await Promise.all(restorePushback);
    }

    if (shouldUpdateCache || b.initializeInfo) {
      storage.updateSession(
        session.id,
        {
          models: finalModels,
          modes: finalModes,
          thoughtLevels: finalThoughtLevels,
          initializeInfo: b.initializeInfo,
        },
        false,
      );
    }

    const freshSession = storage.getSession(session.id);
    if (freshSession) sendEvent("session-changed", { session: freshSession });
    return {
      sessionId: session.id,
      initializeInfo: b.initializeInfo,
      models: finalModels,
      modes: finalModes,
      thoughtLevels: finalThoughtLevels,
    };
  }

  async function getSessionHistorySegment({
    sessionId,
    segmentId,
  }: {
    sessionId: string;
    segmentId?: number;
  }) {
    // 首次加载（不带 segmentId）可能赶上会话正在流式输出：最新一个 user group 不合并，
    // 保留每个 chunk 的 displayId，渲染层才能把加载期间收到的实时通知与历史快照去重。
    // 往更早分段的翻页（带 segmentId）不会有这条重叠路径，全部合并。
    const mergeOptions = { skipLatestUserGroup: segmentId === undefined };
    if (assistant.isAssistantSession(sessionId)) {
      const segment = await assistant.getHistorySegment(sessionId, { segmentId });
      return {
        ...segment,
        messages: notif.mergeNotifications(segment.messages, mergeOptions),
      };
    }
    const session = storage.getSession(sessionId);
    if (!session) throw new Error("Session does not exist");
    const segment = storage.readSessionMessageSegment(sessionId, segmentId);
    return {
      ...segment,
      messages: notif.mergeNotifications(segment.messages, mergeOptions),
    };
  }

  async function getSessionTokenUsage({ sessionId }: { sessionId: string }) {
    const session = storage.getSession(sessionId);
    if (!session) throw new Error("Session does not exist");
    return { records: storage.readTokenUsage(sessionId) };
  }

  async function exportConversation(sessionId: string) {
    const session = storage.getSession(sessionId);
    if (!session) throw new Error("Session does not exist");
    const turns = buildConversationTurns(storage.readAllSessionMessages(sessionId), {
      sessionId: session.resumeId,
    });
    const document = buildConversationDocument(
      {
        id: session.id,
        title: resolveSessionTitle(session),
        agentId: session.agentId,
        cwd: session.cwd,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
      },
      turns,
    );
    // Keep the download name filesystem-safe; fall back to the session id.
    const base =
      (resolveSessionTitle(session) || session.id)
        .replace(/[\\/:*?"<>|]+/g, "_")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 120) || session.id;
    return { filename: `${base}.json`, json: stringifyConversationDocument(document) };
  }

  type PromptTurnResult = { stopReason: string; error?: string };

  /**
   * Finish an iLink turn: hide the typing indicator, flush buffered text/media.
   * Only iLink-originated turns append an error / non-normal stop reason hint;
   * desktop / pending-prompt errors stay in the frontend channel.
   */
  function finishIlinkTurn(
    sessionId: string,
    result: { promptResponse?: PromptTurnResult; promptError?: string },
    source?: "ilink",
  ): void {
    startIlinkTyping(ilinkState, sessionId, false);

    const ilinkBridge = ilinkState.getBridge();
    if (!ilinkBridge?.isConnected || sessionId !== ilinkState.getActiveSessionId()) return;
    const userId = ilinkBridge.userId;
    if (!userId) return;

    const { promptResponse, promptError } = result;
    const flushPromise = flushIlinkReply(ilinkState);
    // 只有 iLink 自己发起的轮次才把失败原因回推微信；桌面端 / 待发送轮次的错误
    // 只通过前端 toast / 状态展示，不能串到微信。
    if (source === "ilink") {
      const stopReasonLabels: Record<string, string> = {
        max_tokens: t("ilink.promptMaxTokens"),
        max_turn_requests: t("ilink.promptMaxTurnRequests"),
        refusal: t("ilink.promptRefusal"),
        cancelled: t("ilink.promptCancelled"),
      };
      if (promptResponse?.stopReason && promptResponse.stopReason !== "end_turn") {
        const label = stopReasonLabels[promptResponse.stopReason] || t("ilink.errorProcessing");
        flushPromise.then(() => ilinkBridge.sendTextReply(userId, label).catch(() => {}));
      } else if (promptError || promptResponse?.error) {
        // 技术错误不原样透传给微信；前端仍会拿到原始错误。
        flushPromise.then(() =>
          ilinkBridge.sendTextReply(userId, t("ilink.errorProcessing")).catch(() => {}),
        );
      }
    }
    flushIlinkMedia(ilinkState);
  }

  /** iLink / external callers reach the assistant through the same session I/O surface. */
  async function sendAssistantPrompt(
    assistantId: string,
    contents: ContentBlock[],
    source?: "ilink",
  ): Promise<{ stopReason: string; usage?: Usage | null; error?: string; queued?: boolean }> {
    const sessionId = assistantId;
    startIlinkTyping(ilinkState, sessionId, true);
    let promptResponse: PromptTurnResult | undefined;
    let promptError: string | undefined;
    let queued = false;
    try {
      promptResponse = await assistant.sendPrompt(assistantId, contents);
      return promptResponse;
    } catch (err) {
      // Dream 竞态：这一轮根本没有开始。桌面消息改为进入待发送队列并返回 queued，
      // 由渲染层撤掉乐观气泡；iLink 走自己的「先取消 Dream 再发送」路径，不能把微信
      // 消息悄悄塞进它看不到的桌面队列。stopReason 只是占位，调用方以 queued 为准。
      if (source !== "ilink" && isAssistantBusyError(err)) {
        queued = true;
        enqueuePendingPrompt({ sessionId, contents });
        return { stopReason: "cancelled", queued: true };
      }
      promptError = err instanceof Error ? err.message : String(err);
      if (source === "ilink") markIlinkErrorReported(err);
      throw err;
    } finally {
      // 用户轮次正常结束才续发待发送队列。助理内部的 wake / reminder 直接调用
      // assistant.sendPrompt，不经过这里，因此不会误触发队列续发。
      finishPromptTurn(sessionId, promptResponse, promptError, source, queued);
    }
  }

  async function sendPrompt({
    sessionId,
    contents,
    source,
  }: {
    sessionId: string;
    contents: ContentBlock[];
    source?: "ilink";
  }) {
    await preparePromptTurn(sessionId, source);
    if (assistant.isAssistantSession(sessionId)) {
      return sendAssistantPrompt(sessionId, contents, source);
    }

    const session = storage.getSession(sessionId);
    if (!session) throw new Error("Session does not exist");
    const project = storage.getProject(session.projectId);
    if (!project) throw new Error("Project does not exist");

    if (session.isStreaming) {
      console.log(
        `[Fello] Session ${sessionId} is already streaming, cancelling previous generation...`,
      );
      const connectPromise = bridgeConnect.bridges.get(sessionId);
      if (connectPromise) {
        const b = await connectPromise;
        await b.cancel({ sessionId: session.resumeId }).catch((err) => {
          console.warn(
            `[Fello] Failed to cancel previous generation for session ${sessionId}: ${err}`,
          );
        });
        const killed = b.terminalManager.killBySession(session.resumeId);
        if (killed > 0)
          console.log(
            `[SendPrompt] Killed ${killed} agent terminal(s) from previous generation for session ${sessionId}`,
          );
      }
      await new Promise((resolve) => setTimeout(resolve, 30));
    }

    if (!session.title) {
      const firstTextContent = contents.find((c) => c.type === "text");
      if (firstTextContent && firstTextContent.type === "text" && firstTextContent.text) {
        // 先用首行前 30 字兜底；Agent 之后的 session_info_update / SetSessionTitle 会覆盖它。
        const firstLine = firstTextContent.text.trim().split("\n")[0] ?? "";
        const fallbackTitle = normalizeSessionTitle(
          firstLine.length > 30 ? `${firstLine.slice(0, 30)}...` : firstLine,
        );
        if (fallbackTitle) storage.updateSession(sessionId, { title: fallbackTitle });
      }
    }

    const b = await bridgeConnect.ensureBridge(sessionId, session.agentId, session.cwd);

    if (!b.isSessionLoaded(session.resumeId)) {
      console.log(`[Fello] Session ${session.resumeId} not loaded in Agent, lazy loading...`);
      const socketPath = generateSocketPath(randomUUID());
      const activeMcpServers = buildMcpServersConfig(
        session.mcpServers,
        { project, socketPath, features: session.features },
        ctx,
        featureModules,
      );
      // Suppress replayed history notifications during lazy load —
      // without this, the agent's replayed messages get stored and
      // broadcast as duplicates.
      notif.addRestoring(session.id);
      try {
        await b.loadSession({
          sessionId: session.resumeId,
          cwd: session.cwd,
          mcpServers: activeMcpServers,
        });
        await createSessionSocketServer(session.id, {
          socketPath,
          project,
        });
      } finally {
        notif.removeRestoring(session.id);
      }
    }

    storage.updateSession(sessionId, { isStreaming: true });
    const updated = storage.getSession(sessionId);
    if (updated) sendEvent("session-changed", { session: updated });
    notif.resetReplySummary(sessionId);
    sendEvent("prompt-start", { sessionId });

    startIlinkTyping(ilinkState, sessionId, true);

    const hasPromptContents = contents.length > 0;
    let promptResponse: { stopReason: string; usage?: Usage | null; error?: string } | undefined;
    let promptError: string | undefined;
    try {
      if (hasPromptContents) storage.beginSessionMessageTurn(session.id);
      for (const content of contents) {
        const notification: SessionNotification = {
          sessionId: session.resumeId,
          update: { sessionUpdate: "user_message_chunk", content },
        };
        notif.broadcastAndSaveSessionUpdate(session.id, notification);
      }

      promptResponse = await b.sendPrompt({ sessionId: session.resumeId, prompt: contents });
      return promptResponse;
    } catch (err) {
      promptError = err instanceof Error ? err.message : String(err);
      if (source === "ilink") markIlinkErrorReported(err);
      throw err;
    } finally {
      if (hasPromptContents) storage.endSessionMessageTurn(session.id);
      const replySummary = notif.takeReplySummary(sessionId, NOTIFICATION_SUMMARY_LENGTH);
      sendEvent("prompt-end", {
        sessionId,
        stopReason:
          promptResponse?.stopReason as FelloIPCSchema["events"]["prompt-end"]["stopReason"],
        error: promptError,
        ...(replySummary ? { summary: replySummary } : {}),
      });
      storage.updateSession(sessionId, {
        isStreaming: false,
        ...(promptResponse?.usage ? { lastTurnUsage: promptResponse.usage } : {}),
      });

      // Persist token usage log (best-effort, non-blocking)
      if (promptResponse?.usage?._meta) {
        try {
          storage.appendTokenUsage(sessionId, {
            timestamp: Date.now(),
            usage: promptResponse.usage,
          });
        } catch {
          // best-effort
        }
      }
      const updated2 = storage.getSession(sessionId);
      if (updated2) sendEvent("session-changed", { session: updated2 });

      finishPromptTurn(sessionId, promptResponse, promptError, source);
    }
  }

  async function cancelPrompt({ sessionId }: { sessionId: string }) {
    // 取消一定暂停待发送队列；不能依赖回合 finally，因为 wake 回合
    // 走 assistant 内部的 sendPrompt，不经过 finishPromptTurn。
    pausePendingQueue(sessionId);
    if (assistant.isAssistantSession(sessionId)) {
      await assistant.cancelPrompt(sessionId);
      return;
    }
    const session = storage.getSession(sessionId);
    if (!session) return;
    const pending = await askUser.getPendingAskUserRequests({ sessionId });
    for (const req of pending) {
      try {
        await askUser.respondAskUser({
          sessionId,
          askUserId: req.askUserId,
          value: null,
          reason: "",
        });
      } catch (err) {
        console.warn("[CancelPrompt] Respond Previous Ask User Error", err);
      }
    }
    const connectPromise = bridgeConnect.bridges.get(sessionId);
    if (connectPromise) {
      const b = await connectPromise;
      // 先本地杀终端（同步、立即生效，不依赖 agent 状态），再通知 agent 取消回合
      const killed = b.terminalManager.killBySession(session.resumeId);
      if (killed > 0)
        console.log(`[CancelPrompt] Killed ${killed} agent terminal(s) for session ${sessionId}`);
      try {
        await b.cancel({ sessionId: session.resumeId });
      } catch (err) {
        console.warn("[CancelPrompt] Cancel bridge error (agent may already be gone)", err);
      }
    }
  }

  async function updateSession({
    sessionId,
    userTitle,
    ...updates
  }: {
    sessionId: string;
    userTitle?: string | null;
    [key: string]: unknown;
  }) {
    if (assistant.isAssistantSession(sessionId)) {
      throw new Error("Assistant sessions cannot be updated through the session API.");
    }
    if (userTitle !== undefined) {
      // 用户手动改名：写入 userTitle 后 Agent 的标题变更会被忽略；
      // null / 空串表示清除用户标题，回落到 Agent 标题。
      storage.updateSession(sessionId, { userTitle });
    }
    storage.updateSession(sessionId, updates);
    const session = storage.getSession(sessionId);
    if (session) sendEvent("session-changed", { session });
  }

  async function changeWorkDir() {
    return { ok: false, cwd: null };
  }

  async function closeSession({ sessionId }: { sessionId: string }) {
    const session = storage.getSession(sessionId);
    if (!session) throw new Error("Session does not exist");
    if (closingSessionIds.has(sessionId)) return;

    clearPendingPrompts(sessionId);
    closingSessionIds.add(sessionId);
    try {
      // Finish an in-flight load before closing, so it cannot recreate the bridge afterwards.
      const loading = sessionLoadPromiseMap.get(sessionId);
      if (loading) {
        try {
          await loading;
        } catch {
          // A failed load still needs its bridge and socket resources cleaned up.
        }
      }

      try {
        await cancelPrompt({ sessionId });
      } catch (error) {
        console.warn(
          `[backend] Failed to cancel prompt before closing ${session.agentId}:${session.resumeId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }

      const connectPromise = bridgeConnect.bridges.get(sessionId);
      if (connectPromise) {
        try {
          const bridge = await connectPromise;
          await bridge.closeSession(session.resumeId);
        } catch (error) {
          console.warn(
            `[backend] Failed to close session on agent for ${session.agentId}:${session.resumeId}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    } finally {
      storage.updateSession(sessionId, { isStreaming: false }, false);
      stopSessionSocketServer(sessionId);
      await bridgeConnect.killBridge(sessionId);
      closingSessionIds.delete(sessionId);
    }
  }

  async function deleteSession(sessionId: string) {
    if (assistant.isAssistantSession(sessionId)) {
      throw new Error("Assistant sessions cannot be deleted through the session API.");
    }
    clearPendingPrompts(sessionId);
    const session = storage.getSession(sessionId);
    if (session) {
      try {
        const connectPromise = bridgeConnect.bridges.get(sessionId);
        if (connectPromise) {
          const b = await connectPromise;
          if (b.isSessionLoaded(session.resumeId)) await b.closeSession(session.resumeId);
          await b.deleteSession(session.resumeId);
        }
      } catch (error) {
        console.warn(
          `[backend] Failed to close/delete session on agent for ${session.agentId}:${session.resumeId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      await bridgeConnect.killBridge(sessionId);
    }

    storage.deleteSession(sessionId);
    stopSessionSocketServer(sessionId);

    if (ilinkState.getActiveSessionId() === sessionId) {
      // Clear ilink active session via external setter (will be wired in backend.ts)
      ilinkState.setReplyBuffer("");
      try {
        await writeActiveSessionId(null);
      } catch (error) {
        console.warn("[iLink] Failed to clear persisted active session:", error);
      }
      sendEvent("ilink-active-session-changed", { sessionId: null });
    }

    sendEvent("sessions-changed", undefined);
  }

  function getSessionDataSystemPath({ sessionId }: { sessionId: string }): string | null {
    return storage.getSessionDataSystemPath(sessionId);
  }

  async function resetAgentSessions(agentId: string): Promise<number> {
    const sessions = storage.listSessions().filter((s) => s.agentId === agentId);
    for (const session of sessions) {
      clearPendingPrompts(session.id);
      try {
        const connectPromise = bridgeConnect.bridges.get(session.id);
        if (connectPromise) {
          const b = await connectPromise;
          if (b.isSessionLoaded(session.resumeId)) await b.closeSession(session.resumeId);
        }
      } catch (error) {
        console.warn(
          `[backend] Failed to close session on agent for ${session.agentId}:${session.resumeId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      await bridgeConnect.killBridge(session.id);
      stopSessionSocketServer(session.id);
    }
    if (sessions.length > 0) sendEvent("sessions-changed", undefined);
    return sessions.length;
  }

  async function deleteAgentSessions(agentId: string): Promise<string[]> {
    const sessions = storage.listSessions().filter((s) => s.agentId === agentId);
    const ids = sessions.map((s) => s.id);
    for (const session of sessions) {
      clearPendingPrompts(session.id);
      try {
        const connectPromise = bridgeConnect.bridges.get(session.id);
        if (connectPromise) {
          const b = await connectPromise;
          if (b.isSessionLoaded(session.resumeId)) await b.closeSession(session.resumeId);
          await b.deleteSession(session.resumeId);
        }
      } catch (error) {
        console.warn(
          `[backend] Failed to close/delete session on agent for ${session.agentId}:${session.resumeId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      await bridgeConnect.killBridge(session.id);
      storage.deleteSession(session.id);
      stopSessionSocketServer(session.id);

      if (ilinkState.getActiveSessionId() === session.id) {
        ilinkState.setReplyBuffer("");
        try {
          await writeActiveSessionId(null);
        } catch (error) {
          console.warn("[iLink] Failed to clear persisted active session:", error);
        }
        sendEvent("ilink-active-session-changed", { sessionId: null });
      }
    }
    if (sessions.length > 0) sendEvent("sessions-changed", undefined);
    return ids;
  }

  async function getModels({ sessionId }: { sessionId: string }) {
    if (assistant.isAssistantSession(sessionId)) {
      await assistant.start(sessionId);
      return assistant.getStatus(sessionId).models;
    }
    const session = storage.getSession(sessionId);
    if (!session) return null;
    const connectPromise = bridgeConnect.bridges.get(sessionId);
    if (!connectPromise) return null;
    const b = await connectPromise;
    return b.getModelState(session.resumeId);
  }

  async function setModel({ sessionId, modelId }: { sessionId: string; modelId: string }) {
    if (assistant.isAssistantSession(sessionId)) {
      await assistant.setModel(sessionId, modelId);
      return;
    }
    const session = storage.getSession(sessionId);
    if (!session) throw new Error("Session does not exist");
    const connectPromise = bridgeConnect.bridges.get(sessionId);
    if (!connectPromise) throw new Error("Agent bridge not found for session");
    const b = await connectPromise;
    await b.setSessionModel({ sessionId: session.resumeId, modelId });
    if (session.models) {
      session.models.currentModelId = modelId;
      storage.updateSession(session.id, { models: session.models });
      const updated = storage.getSession(session.id);
      if (updated) sendEvent("session-changed", { session: updated });
    }
  }

  async function getModes({ sessionId }: { sessionId: string }) {
    const session = storage.getSession(sessionId);
    if (!session) return null;
    const connectPromise = bridgeConnect.bridges.get(sessionId);
    if (!connectPromise) return null;
    const b = await connectPromise;
    return b.getModeState(session.resumeId);
  }

  async function setMode({ sessionId, modeId }: { sessionId: string; modeId: string }) {
    const session = storage.getSession(sessionId);
    if (!session) throw new Error("Session does not exist");
    const connectPromise = bridgeConnect.bridges.get(sessionId);
    if (!connectPromise) throw new Error("Agent bridge not found for session");
    const b = await connectPromise;
    await b.setSessionMode({ sessionId: session.resumeId, modeId });
    if (session.modes) {
      session.modes.currentModeId = modeId;
      storage.updateSession(session.id, { modes: session.modes });
      const updated = storage.getSession(session.id);
      if (updated) sendEvent("session-changed", { session: updated });
    }
  }

  async function getThoughtLevels({ sessionId }: { sessionId: string }) {
    const session = storage.getSession(sessionId);
    if (!session) return null;
    const connectPromise = bridgeConnect.bridges.get(sessionId);
    if (!connectPromise) return null;
    const b = await connectPromise;
    return b.getThoughtLevelState(session.resumeId);
  }

  async function setThoughtLevel({
    sessionId,
    thoughtLevelId,
  }: {
    sessionId: string;
    thoughtLevelId: string;
  }) {
    if (assistant.isAssistantSession(sessionId)) {
      await assistant.setThoughtLevel(sessionId, thoughtLevelId);
      return;
    }
    const session = storage.getSession(sessionId);
    if (!session) throw new Error("Session does not exist");
    const connectPromise = bridgeConnect.bridges.get(sessionId);
    if (!connectPromise) throw new Error("Agent bridge not found for session");
    const b = await connectPromise;
    await b.setThoughtLevel({ sessionId: session.resumeId, thoughtLevelId });
    if (session.thoughtLevels) {
      session.thoughtLevels.currentThoughtLevelId = thoughtLevelId;
      storage.updateSession(session.id, { thoughtLevels: session.thoughtLevels });
      const updated = storage.getSession(session.id);
      if (updated) sendEvent("session-changed", { session: updated });
    }
  }

  function isSessionStreaming(sessionId: string): boolean {
    if (assistant.isAssistantSession(sessionId)) {
      return assistant.getStatus(sessionId).isStreaming;
    }
    return storage.getSession(sessionId)?.isStreaming ?? false;
  }

  return {
    broadcastAndSaveSessionUpdate: notif.broadcastAndSaveSessionUpdate,
    clearSession,
    newSession,
    loadSession,
    getSessionHistorySegment,
    getSessionTokenUsage,
    exportConversation,
    sendPrompt,
    cancelPrompt,
    enqueuePendingPrompt,
    listPendingPrompts,
    cancelPendingPrompt,
    sendPendingPromptNow,
    clearPendingPrompts,
    pausePendingPrompts: pausePendingQueue,
    updateSession,
    changeWorkDir,
    closeSession,
    deleteSession,
    getSessionDataSystemPath,
    resetAgentSessions,
    deleteAgentSessions,
    getModels,
    setModel,
    getModes,
    setMode,
    getThoughtLevels,
    setThoughtLevel,
    isSessionStreaming,
  };
}
