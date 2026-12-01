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
} from "../../shared/schema";
import { ALL_FEATURES } from "../../shared/constants";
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
  }) => Promise<{ stopReason: string; usage?: Usage | null; error?: string }>;
  cancelPrompt: (params: { sessionId: string }) => Promise<void>;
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
    if (assistant.isAssistantSession(sessionId)) {
      return assistant.getHistorySegment(sessionId, { segmentId });
    }
    const session = storage.getSession(sessionId);
    if (!session) throw new Error("Session does not exist");
    const segment = storage.readSessionMessageSegment(sessionId, segmentId);
    return {
      ...segment,
      messages: notif.mergeNotifications(segment.messages),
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
   * Finish an iLink turn: hide the typing indicator, flush buffered text/media, then append
   * any turn-level hint (error or non-normal stop reason).
   */
  function finishIlinkTurn(
    sessionId: string,
    result: { promptResponse?: PromptTurnResult; promptError?: string },
  ): void {
    startIlinkTyping(ilinkState, sessionId, false);

    const ilinkBridge = ilinkState.getBridge();
    if (!ilinkBridge?.isConnected || sessionId !== ilinkState.getActiveSessionId()) return;
    const userId = ilinkBridge.userId;
    if (!userId) return;

    const { promptResponse, promptError } = result;
    const flushPromise = flushIlinkReply(ilinkState);
    if (promptError) {
      flushPromise.then(() =>
        ilinkBridge
          .sendTextReply(userId, t("ilink.promptError", { error: promptError }))
          .catch(() => {}),
      );
    } else if (promptResponse?.error) {
      // Agent reported the failure inside a successful response
      // (e.g. CodeBuddy refusal + errorMessage) — show the real reason
      // instead of the generic stopReason hint.
      const reason = promptResponse.error;
      flushPromise.then(() =>
        ilinkBridge
          .sendTextReply(userId, t("ilink.promptError", { error: reason }))
          .catch(() => {}),
      );
    } else if (promptResponse?.stopReason && promptResponse.stopReason !== "end_turn") {
      const stopReasonLabels: Record<string, string> = {
        max_tokens: t("ilink.promptMaxTokens"),
        max_turn_requests: t("ilink.promptMaxTurnRequests"),
        refusal: t("ilink.promptRefusal"),
        cancelled: t("ilink.promptCancelled"),
      };
      const label = stopReasonLabels[promptResponse.stopReason] || promptResponse.stopReason;
      flushPromise.then(() => ilinkBridge.sendTextReply(userId, label).catch(() => {}));
    }
    flushIlinkMedia(ilinkState);
  }

  /** iLink / external callers reach the assistant through the same session I/O surface. */
  async function sendAssistantPrompt(assistantId: string, contents: ContentBlock[]) {
    const sessionId = assistantId;
    startIlinkTyping(ilinkState, sessionId, true);
    let promptResponse: PromptTurnResult | undefined;
    let promptError: string | undefined;
    try {
      promptResponse = await assistant.sendPrompt(assistantId, contents);
      return promptResponse;
    } catch (err) {
      promptError = err instanceof Error ? err.message : String(err);
      throw err;
    } finally {
      finishIlinkTurn(sessionId, { promptResponse, promptError });
    }
  }

  async function sendPrompt({
    sessionId,
    contents,
  }: {
    sessionId: string;
    contents: ContentBlock[];
  }) {
    if (assistant.isAssistantSession(sessionId)) return sendAssistantPrompt(sessionId, contents);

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
        // Cancel pending ask-user requests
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
      throw err;
    } finally {
      if (hasPromptContents) storage.endSessionMessageTurn(session.id);
      sendEvent("prompt-end", {
        sessionId,
        stopReason:
          promptResponse?.stopReason as FelloIPCSchema["events"]["prompt-end"]["stopReason"],
        error: promptError,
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

      finishIlinkTurn(sessionId, { promptResponse, promptError });
    }
  }

  async function cancelPrompt({ sessionId }: { sessionId: string }) {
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
