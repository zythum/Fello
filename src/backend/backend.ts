import { existsSync, statfsSync } from "fs";
import { rm, readFile } from "fs/promises";
import { join } from "path";
import * as qr from "qr-image";
import type { ElectronDiagnostics, FelloIPCSchema, Schedule } from "../shared/schema";
import type { BackendContext, SendEventFn, EventListener, BackendHandlers } from "./types";
import { FELLO_DIR, storageOps, TEMP_DIR } from "./storage";
import {
  DEFAULT_DATA_ROOT,
  FELLO_RC_PATH,
  getDataRootInfo,
  setDataRoot as applyDataRoot,
} from "./config/config";
import { samePath } from "../shared/node/path-utils";
import { setLanguage, t } from "./i18n";
import { createWebPushModule } from "./web-push";
import { startTempCleaner } from "./temp-cleaner";
import {
  deleteAgentPersistedStorage,
  deleteOrphanedAgentSessionDirectories,
} from "../agents/storage";

// ── Module factories ─────────────────────────────────────────────────

import { createWebUIModule } from "./webui";
import { createTunnelModule } from "./tunnel";
import { createWatcherModule } from "./watcher";
import { createSkillsModule, SKILL_FILENAME } from "./skills";
import { createSearchModule } from "./search";
import { assistantProtectedRoots, createFilesystemModule } from "./filesystem";
import { createAskUserModule } from "./ask-user";
import { createElicitationModule } from "./elicitation";
import { createShareToUserModule } from "./share-to-user";
import { createBridgeConnectModule } from "./bridge-connect";
import { createTerminalModule } from "./terminal";
import { createProjectModule } from "./project";
import { createSessionModule } from "./session";
import { createIlinkModule } from "./ilink";
import { createInferenceModule } from "./inference";
import { createAutomationModule } from "./automation";
import { createMemoryModule } from "./memory";
import { createImageGenerationModule } from "./image-generation";
import { createToolboxModule } from "./toolbox";
import { listAgentModels as loadAgentModels } from "./agent/model-catalog";
import { createAsrManager } from "./speech/asr-manager";
import { createTtsManager } from "./speech/tts-manager";
import { createAssistantManager } from "./assistant";
import { assistantPaths } from "../assistant/config";
import { taskProjectId } from "../shared/task-project";
import { hasStaticAuthorizationHeader } from "../shared/mcp-auth";
import {
  cancelPendingMcpOAuth,
  clearMcpOAuth as clearMcpOAuthCredentials,
  listMcpOAuthStatuses,
  listPendingMcpOAuthFlows,
  setMcpOAuthEventSink,
  startMcpOAuth,
  submitMcpOAuthCallback,
  verifyMcpOAuthServer as runMcpOAuthVerification,
} from "./mcp-oauth";

// ── Init ─────────────────────────────────────────────────────────────

export function initBackend(
  emitter: <K extends keyof FelloIPCSchema["events"]>(
    channel: K,
    payload: FelloIPCSchema["events"][K],
  ) => boolean,
  /** Host capabilities that only the desktop app can provide. */
  native?: {
    trashItem?: (path: string) => Promise<void>;
    /** Runtime info that only Electron can report; omitted by the headless server. */
    diagnostics?: () => ElectronDiagnostics;
  },
) {
  // ── Event bus ──
  const listeners: EventListener[] = [];

  // WebUI must be created before sendEvent (sendEvent broadcasts to WebUI clients)
  const webui = createWebUIModule();

  const sendEvent: SendEventFn = (channel, payload) => {
    for (const listener of listeners) listener(channel, payload);
    const sentWebUI = webui.broadcastEvent(channel, payload);
    const sentNative = emitter(channel, payload);
    return sentWebUI || sentNative;
  };

  setMcpOAuthEventSink((channel, payload) => sendEvent(channel, payload));

  // 公网隧道（devtunnel / ngrok）：把 WebUI 端口暴露到公网，状态通过事件同步给设置页。
  const tunnel = createTunnelModule({
    onChange: (status) => sendEvent("tunnel-status-changed", { status }),
  });

  const onEvent = (listener: EventListener) => {
    listeners.push(listener);
  };

  const ctx: BackendContext = { sendEvent, onEvent, storage: storageOps };

  // temp/ holds short-lived files; this ages them out (and sweeps what a crash left behind).
  const stopTempCleaner = startTempCleaner(TEMP_DIR);

  // ── Layer 0: ilink (provides state for ask-user, share-to-user, session) ──
  const ilink = createIlinkModule(ctx);

  // ── Layer 1: basic modules ──
  const askUser = createAskUserModule(ctx, { ilink: ilink.state });
  const elicitation = createElicitationModule(ctx);
  const shareToUser = createShareToUserModule(ctx, { ilink: ilink.state });
  const skills = createSkillsModule(ctx);
  const search = createSearchModule(ctx);
  const filesystem = createFilesystemModule({
    // 受保护目录在这里算一次：数据根只有宿主知道，assistant 侧不再 import backend。
    protectedRoots: assistantProtectedRoots(),
    trashItem: native?.trashItem,
  });
  const watcher = createWatcherModule(ctx);
  const toolbox = createToolboxModule(ctx);

  // ── Layer 2: bridge connect (needs askUser) ──
  const bridgeConnect = createBridgeConnectModule(ctx, { askUser, filesystem, elicitation });

  // ── Layer 3: inference + memory (inference standalone, memory needs inference) ──
  const _inference = createInferenceModule(ctx, {
    skills,
    search,
    toolbox,
    filesystem,
    elicitation,
  });
  const memory = createMemoryModule(ctx, { inference: _inference });
  const imageGeneration = createImageGenerationModule(ctx, { ilink: ilink.state });
  const asr = createAsrManager(ctx);
  const tts = createTtsManager(ctx);

  // ── Layer 4: assistant + session, project, terminal ──
  // Assistants are pseudo sessions; session I/O dispatches to them by id, so they must exist first.
  const assistant = createAssistantManager(ctx, {
    askUser,
    elicitation,
    shareToUser,
    skills,
    search,
    memory,
    imageGeneration,
    toolbox,
    filesystem,
    ilink: ilink.state,
  });
  const session = createSessionModule(ctx, {
    bridgeConnect,
    askUser,
    shareToUser,
    skills,
    search,
    memory,
    imageGeneration,
    toolbox,
    ilink: ilink.state,
    assistant,
  });
  const project = createProjectModule(ctx, { session, watcher });
  const terminal = createTerminalModule(ctx, { bridges: bridgeConnect.bridges });

  // ── Late bindings (resolve circular deps) ──
  ilink.setHandlers({
    sendPrompt: session.sendPrompt,
    cancelPrompt: session.cancelPrompt,
    newSession: session.newSession,
    getModels: session.getModels,
    setModel: session.setModel,
    updateSession: session.updateSession,
    loadSession: session.loadSession,
    isSessionStreaming: session.isSessionStreaming,
    respondAskUser: askUser.respondAskUser,
    getPendingAskUserRequests: askUser.getPendingAskUserRequests,
    isAssistantSession: assistant.isAssistantSession,
    listAssistants: assistant.listConfigs,
    getAssistantStatus: assistant.getStatus,
  });

  // ── Web Push: same notifications as the desktop, for subscribed browsers ──
  const webPush = createWebPushModule(ctx, {
    notification: {
      getSettings: () => storageOps.getSettings().notification,
      getSession: (sessionId) => storageOps.getSession(sessionId),
      isAssistantSession: assistant.isAssistantSession,
      isAssistantAvailable: (assistantId) =>
        assistant.isAssistantSession(assistantId) && assistant.getStatus(assistantId).enabled,
      t,
    },
    getAccess: () => {
      const access = webui.getAccessInfo();
      return { enabled: access.enabled, token: access.token };
    },
  });

  // ── Layer 5: automation + personal assistant lifecycle ──
  const automation = createAutomationModule(ctx, { inference: _inference });
  assistant.startAll().catch((err) => {
    console.warn("[assistant] Failed to start:", err);
  });

  // Try to restore iLink connection on startup
  ilink.tryRestore().catch((err) => {
    console.warn("[iLink] Failed to restore session:", err);
  });

  // ── Assemble backendHandlers ───────────────────────────────────────
  const backendHandlers: BackendHandlers = {
    // Web Push
    async getWebPushState(params) {
      return webPush.getState(params ?? {});
    },
    async subscribeWebPush(params) {
      return webPush.subscribe(params);
    },
    async unsubscribeWebPush(params) {
      return webPush.unsubscribe(params);
    },
    async listWebPushSubscriptions() {
      return webPush.listSubscriptions();
    },
    async testWebPush(params) {
      return webPush.test(params);
    },

    // WebUI
    async getWebUIStatus() {
      return webui.getStatus();
    },
    async startWebUIServer({ port, token }: { port?: number; token?: string }) {
      const { url } = await webui.start({ port, token });
      const status = { enabled: true, url };
      sendEvent("webui-status-changed", { status });
      return status;
    },
    async stopWebUIServer() {
      // WebUI 关闭后隧道失去转发目标，必须一起停掉（并删除本次创建的隧道）。
      await tunnel.stopAll();
      webui.stop();
      const status = { enabled: false, url: null };
      sendEvent("webui-status-changed", { status });
      return status;
    },

    // Public tunnel (devtunnel / ngrok)：每个提供方独立，可同时开启。
    async getTunnelStatus(params) {
      return { providers: await tunnel.getProviderInfos({ refresh: params?.refresh }) };
    },
    async startTunnel({ provider }) {
      const access = webui.getAccessInfo();
      if (!access.enabled || access.port === null) {
        throw new Error("WebUI is not running. Start the WebUI service before opening a tunnel.");
      }
      return tunnel.start({ provider, port: access.port, token: access.token });
    },
    async stopTunnel({ provider }) {
      return tunnel.stop(provider);
    },
    async generateQrCode({ text }) {
      // 只在主进程生成：qr-image 依赖 Node 的 zlib，渲染层无法直接使用。
      if (typeof text !== "string" || text.trim() === "") {
        throw new Error("QR code text is empty.");
      }
      // 注意：imageSync 的 SVG 输出是 string（PNG 才是 Buffer），
      // 必须显式 Buffer.from 转换，否则 toString("base64") 会把 SVG 源码原样返回。
      const svg = qr.imageSync(text, { type: "svg", size: 8, margin: 2 });
      return { dataUrl: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}` };
    },

    // Settings
    async getSettings() {
      return storageOps.getSettings();
    },
    async updateSettings(settings: Parameters<typeof storageOps.updateSettings>[0]) {
      const previousSettings = storageOps.getSettings();
      const newAgents = settings.agents;
      const changedOrRemoved = new Set<string>();
      if (newAgents) {
        const oldAgents = previousSettings.agents;
        const oldMap = new Map(oldAgents.map((a) => [a.id, a]));
        const newMap = new Map(newAgents.map((a) => [a.id, a]));

        for (const [id, oldCfg] of oldMap) {
          if (!newMap.has(id)) {
            changedOrRemoved.add(id);
          } else {
            const newCfg = newMap.get(id)!;
            if (JSON.stringify(oldCfg) !== JSON.stringify(newCfg)) changedOrRemoved.add(id);
          }
        }

        if (changedOrRemoved.size > 0) {
          for (const agentId of changedOrRemoved) {
            const isRemoved = !newMap.has(agentId);
            if (isRemoved) {
              await session.deleteAgentSessions(agentId).catch((err) => {
                console.warn(`[backend] Failed to delete sessions for agent ${agentId}:`, err);
              });
              if (oldMap.get(agentId)?.type === "api") {
                try {
                  deleteAgentPersistedStorage(agentId);
                } catch (err) {
                  console.warn(
                    `[backend] Failed to delete persisted storage for agent ${agentId}:`,
                    err,
                  );
                }
              }
            } else {
              await session.resetAgentSessions(agentId).catch((err) => {
                console.warn(`[backend] Failed to reset sessions for agent ${agentId}:`, err);
              });
              if (oldMap.get(agentId)?.type === "api") {
                const knownResumeIds = new Set(
                  storageOps
                    .listSessions()
                    .filter((s) => s.agentId === agentId)
                    .map((s) => s.resumeId),
                );
                deleteOrphanedAgentSessionDirectories(agentId, knownResumeIds);
              }
            }
            await bridgeConnect.killBridgesByAgent(agentId);
          }
        }
      }
      storageOps.updateSettings(settings);
      const currentSettings = storageOps.getSettings();
      if (settings.mcpServers) {
        const prevById = new Map(previousSettings.mcpServers.map((server) => [server.id, server]));
        const nextById = new Map(currentSettings.mcpServers.map((server) => [server.id, server]));
        // 凭证清理与 transport 无关：WebUI 删除 / 改 URL / 改类型 同样不能留下旧 token。
        for (const [id, prev] of prevById) {
          const next = nextById.get(id);
          const prevOAuth = prev.type !== "stdio" ? prev : null;
          const keepsOAuth =
            !!prevOAuth && !!next && next.type !== "stdio" && next.url === prevOAuth.url;
          if (!next || (prevOAuth && !keepsOAuth)) clearMcpOAuthCredentials(id);
        }
        for (const server of currentSettings.mcpServers) {
          if (
            server.type === "stdio" ||
            server.disabled ||
            hasStaticAuthorizationHeader(server.headers)
          ) {
            continue;
          }
          const prev = prevById.get(server.id);
          const prevSame = prev && prev.type === server.type ? prev : null;
          const changed =
            !prevSame ||
            prevSame.url !== server.url ||
            prevSame.disabled !== server.disabled ||
            JSON.stringify(prevSame.headers) !== JSON.stringify(server.headers);
          if (changed) {
            void runMcpOAuthVerification(server.id).catch((error) => {
              console.warn(`[MCP OAuth] Failed to verify "${server.id}":`, error);
            });
          }
        }
      }
      await assistant.applySettingsChange(previousSettings, currentSettings);
      if (!currentSettings.assistant.enabled) {
        const active = ilink.state.getActiveSessionId();
        if (active && assistant.isAssistantSession(active)) {
          await ilink.setActiveIlinkSession({ sessionId: null });
        }
      }
      if (settings.i18n?.language) setLanguage(settings.i18n.language);
      await watcher.syncWatchers();
    },

    async getMcpOAuthStatuses() {
      return listMcpOAuthStatuses();
    },
    async getPendingMcpOAuthFlows() {
      return listPendingMcpOAuthFlows();
    },
    async startMcpOAuth({ serverId }) {
      return startMcpOAuth(serverId);
    },
    async cancelMcpOAuth({ serverId }) {
      cancelPendingMcpOAuth(serverId);
    },
    async submitMcpOAuthCallback({ serverId, callbackInput }) {
      return submitMcpOAuthCallback(serverId, callbackInput);
    },
    async clearMcpOAuth({ serverId }) {
      clearMcpOAuthCredentials(serverId);
    },

    // Data root: read is open to every transport; the write handler below
    // rejects anything that did not come from the desktop renderer over IPC.
    async getDataRoot() {
      const info = getDataRootInfo();
      return {
        current: FELLO_DIR,
        configured: info.configured,
        source: info.source,
        defaultPath: DEFAULT_DATA_ROOT,
        rcPath: FELLO_RC_PATH,
        rcExists: existsSync(FELLO_RC_PATH),
        // A problem means the configured value cannot be used at all; the UI
        // shows it separately, so only report a pending change when it is usable.
        restartRequired: info.problem === null && !samePath(info.dir, FELLO_DIR),
        problem: info.problem,
      };
    },

    async setDataRoot(params, ctx) {
      // 数据根只允许桌面端修改：webui / internal 来源都会被拒绝。
      if (ctx.transport !== "ipc") {
        throw new Error("Changing the data root is only allowed in the desktop app.");
      }
      // 先守卫再读参数：params 来自 IPC，不能假设一定是 { target }。
      if (!params || (params.target !== null && typeof params.target !== "string")) {
        throw new Error("Invalid data root target.");
      }
      return applyDataRoot(params.target, FELLO_DIR);
    },

    // Runtime diagnostics (read-only, for the Advanced settings page)
    async getDiagnostics() {
      const electron = native?.diagnostics?.() ?? null;

      let freeSpaceBytes: number | null = null;
      try {
        const fsStats = statfsSync(FELLO_DIR);
        freeSpaceBytes = fsStats.bavail * fsStats.bsize;
      } catch {
        freeSpaceBytes = null;
      }

      return {
        nodeVersion: process.versions.node,
        platform: process.platform,
        arch: process.arch,
        electronVersion: electron?.electronVersion ?? null,
        chromeVersion: electron?.chromeVersion ?? null,
        packaged: electron?.packaged ?? null,
        uptimeSeconds: Math.floor(process.uptime()),
        memoryBytes: electron?.memoryBytes ?? process.memoryUsage().rss,
        memoryScope: electron ? ("app" as const) : ("process" as const),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        freeSpaceBytes,
        crashLogPath: electron?.crashLogPath ?? null,
        crashLogExists: electron?.crashLogExists ?? false,
      };
    },

    // Skills
    async getSkillsCatalog({ all, projectId }: { all?: boolean; projectId?: string }) {
      return skills.getSkillsCatalog({
        projectRoot: projectId ? storageOps.getProject(projectId)?.cwd : undefined,
        all,
      });
    },
    async readSkillFile({ skillId, projectId }: { skillId: string; projectId?: string }) {
      return readFile(
        await backendHandlers.getSkillFileSystemFilePath(
          { skillId, projectId },
          { transport: "internal" },
        ),
        "utf-8",
      );
    },
    async getSkillFileSystemFilePath({
      skillId,
      projectId,
    }: {
      skillId: string;
      projectId?: string;
    }) {
      const projectRoot = projectId ? storageOps.getProject(projectId)?.cwd : undefined;
      const skillDir = skills.getSkillSystemPathFromId(skillId, { projectRoot });
      if (!skillDir) throw new Error(`Failed to read skill: ${skillId}`);
      return join(skillDir, SKILL_FILENAME);
    },
    async uninstallSkill({ skillId, projectId }: { skillId: string; projectId?: string }) {
      const projectRoot = projectId ? storageOps.getProject(projectId)?.cwd : undefined;
      const skillDir = skills.getSkillSystemPathFromId(skillId, { projectRoot });
      if (!skillDir) throw new Error(`Failed to read skill: ${skillId}`);
      await rm(skillDir, { recursive: true, force: true });
    },
    async searchSkillsFromSkillsSh({ query }: { query: string }) {
      return skills.searchSkillsFromSkillsSh(query);
    },
    async installSkillFromSkillsSh({ source, slug }: { source: string; slug: string }) {
      await skills.installSkillFromSkillsSh(source, slug);
    },
    async searchSkillsFromSkillhub({ query }: { query: string }) {
      return skills.searchSkillsFromSkillhub(query);
    },
    async installSkillFromSkillhub({ slug }: { slug: string }) {
      await skills.installSkillFromSkillhub(slug);
    },

    // Projects
    async listProjects() {
      return project.listProjects();
    },
    async addProject(cwd: string) {
      return project.addProject(cwd);
    },
    async renameProject(params: { projectId: string; title: string }) {
      return project.renameProject(params);
    },
    async deleteProject(projectId: string) {
      return project.deleteProject(projectId);
    },

    // Personal Assistant
    async listAssistants() {
      return assistant.listConfigs();
    },
    async createAssistant(params) {
      const created = await assistant.create(params);
      await watcher.syncWatchers();
      return created;
    },
    async updateAssistantConfig({ assistantId, patch }) {
      const next = await assistant.updateConfig(assistantId, patch);
      if (patch.disabled === true) session.clearPendingPrompts(assistantId);
      if (patch.disabled === true && ilink.state.getActiveSessionId() === assistantId) {
        await ilink.setActiveIlinkSession({ sessionId: null });
      }
      return next;
    },
    async deleteAssistant({ assistantId }) {
      session.clearPendingPrompts(assistantId);
      await assistant.delete(assistantId);
      // 删除期间可能还有 in-flight 自动发送把队列放回来，收尾再清一次。
      session.clearPendingPrompts(assistantId);
      await watcher.syncWatchers();
      if (ilink.state.getActiveSessionId() === assistantId) {
        await ilink.setActiveIlinkSession({ sessionId: null });
      }
    },
    async getAssistantStatus({ assistantId }) {
      return assistant.getStatus(assistantId);
    },
    async dismissAssistantDreamError({ assistantId }) {
      assistant.dismissDreamError(assistantId);
    },
    async runAssistantDream({ assistantId }) {
      return assistant.dreamNow(assistantId);
    },
    async cancelAssistantDream({ assistantId, pausePendingPrompts }) {
      // 同步调用：abort 的完成回调在微任务里，先记下「是否真的取消」，再暂停队列，
      // 不会出现 Dream 结束通知抢在暂停之前把队列放走。
      const cancelled = assistant.cancelDream(assistantId);
      // 输入区的停止按钮与取消回合同语义：Dream 结束后不要自动续发排队的消息。
      if (cancelled && pausePendingPrompts) session.pausePendingPrompts(assistantId);
      return cancelled;
    },
    async getAssistantDataSystemPath({ assistantId }) {
      if (!assistant.isAssistantSession(assistantId)) {
        throw new Error(`Assistant ${assistantId} does not exist.`);
      }
      return assistantPaths(assistantId).root;
    },
    async listAssistantReminders({ assistantId }) {
      return assistant.listReminders(assistantId);
    },
    async listAssistantDiaries({ assistantId }) {
      return assistant.listDiaries(assistantId);
    },
    async readAssistantDiary({ assistantId, file }) {
      return assistant.readDiary(assistantId, file);
    },
    async readAssistantMemory({ assistantId }) {
      return assistant.readMemory(assistantId);
    },
    async listAssistantWorkers({ assistantId }) {
      return assistant.listWorkers(assistantId);
    },
    async getAssistantWorkerHistorySegment({ assistantId, workerId, segmentId }) {
      return assistant.readWorkerHistorySegment(assistantId, { workerId, segmentId });
    },
    async restartAssistant({ assistantId, config }) {
      return assistant.restart(assistantId, config);
    },

    // Sessions
    async listSessions() {
      return storageOps.listSessions();
    },
    async newSession(params) {
      return session.newSession(params);
    },
    async loadSession(params) {
      return session.loadSession(params);
    },
    async getSessionHistorySegment(params) {
      return session.getSessionHistorySegment(params);
    },
    async getSessionTokenUsage(params) {
      return session.getSessionTokenUsage(params);
    },
    async exportSession({ sessionId }) {
      return session.exportConversation(sessionId);
    },
    async sendPrompt(params) {
      return session.sendPrompt(params);
    },
    async cancelPrompt(params) {
      return session.cancelPrompt(params);
    },
    async enqueuePendingPrompt(params) {
      return session.enqueuePendingPrompt(params);
    },
    async listPendingPrompts(params) {
      return session.listPendingPrompts(params);
    },
    async cancelPendingPrompt(params) {
      return session.cancelPendingPrompt(params);
    },
    async sendPendingPromptNow(params) {
      session.sendPendingPromptNow(params);
    },
    async updateSession(params) {
      return session.updateSession(params);
    },
    async changeWorkDir() {
      return session.changeWorkDir();
    },
    async closeSession({ sessionId }: { sessionId: string }) {
      return session.closeSession({ sessionId });
    },
    async deleteSession(sessionId: string) {
      return session.deleteSession(sessionId);
    },
    async getSessionDataSystemPath({ sessionId }: { sessionId: string }) {
      return session.getSessionDataSystemPath({ sessionId });
    },
    async resetAgent({ agentId }: { agentId: string }) {
      await session.resetAgentSessions(agentId);
      const agentCfg = storageOps.getSettings().agents.find((a) => a.id === agentId);
      if (agentCfg?.type === "api") {
        const knownResumeIds = new Set(
          storageOps
            .listSessions()
            .filter((s) => s.agentId === agentId)
            .map((s) => s.resumeId),
        );
        deleteOrphanedAgentSessionDirectories(agentId, knownResumeIds);
      }
      await bridgeConnect.killBridgesByAgent(agentId);
    },
    async clearAgentSessions({ agentId }: { agentId: string }) {
      const deletedSessionIds = await session.deleteAgentSessions(agentId);
      return { deletedSessionIds };
    },
    async getModels(params) {
      return session.getModels(params);
    },
    async setModel(params) {
      return session.setModel(params);
    },
    async listAgentModels({ agentId }: { agentId: string }) {
      return loadAgentModels(agentId);
    },
    async getModes(params) {
      return session.getModes(params);
    },
    async setMode(params) {
      return session.setMode(params);
    },
    async getThoughtLevels(params) {
      return session.getThoughtLevels(params);
    },
    async setThoughtLevel(params) {
      return session.setThoughtLevel(params);
    },

    // Ask User
    async getPendingAskUserRequests(params) {
      return askUser.getPendingAskUserRequests(params);
    },
    async respondAskUser(params) {
      return askUser.respondAskUser(params);
    },

    // ACP elicitation（url 模式）
    async respondElicitation(params) {
      return elicitation.respondElicitation(params);
    },
    async getPendingElicitations() {
      return elicitation.getPendingElicitations();
    },

    // Filesystem
    async getSystemFilePath(params) {
      return project.getSystemFilePath(params);
    },
    async copyFileToWorkspace(params) {
      return project.copyFileToWorkspace(params);
    },
    async readUrlAsDataUrl(params) {
      return project.readUrlAsDataUrl(params);
    },
    async searchFiles(params) {
      return project.searchFiles(params);
    },
    async readDir(params) {
      return project.readDir(params);
    },
    async createFile(params) {
      return project.createFile(params);
    },
    async deleteFile(params) {
      return project.deleteFile(params);
    },
    async renameFile(params) {
      return project.renameFile(params);
    },
    async moveFile(params) {
      return project.moveFile(params);
    },
    async readFile(params) {
      return project.readFile(params);
    },
    async writeFile(params) {
      return project.writeFile(params);
    },
    async getFileInfo(params) {
      return project.getFileInfo(params);
    },
    async writeExternalFile(params) {
      return project.writeExternalFile(params);
    },
    async getPlatform() {
      return project.getPlatform();
    },

    // Terminal
    async registerClient(params) {
      return terminal.registerClient(params);
    },
    async createTerminal(params) {
      return terminal.createTerminal(params);
    },
    async writeTerminal(params) {
      return terminal.writeTerminal(params);
    },
    async killTerminalsByClient(params) {
      return terminal.killTerminalsByClient(params);
    },
    async killTerminal(params) {
      return terminal.killTerminal(params);
    },
    async resizeTerminal(params) {
      return terminal.resizeTerminal(params);
    },
    async getAgentTerminalOutput(params) {
      return terminal.getAgentTerminalOutput(params);
    },
    async killAgentTerminal(params) {
      return terminal.killAgentTerminal(params);
    },

    // Git
    async getGitStatus(params) {
      return project.getGitStatus(params);
    },

    // iLink
    async getIlinkStatus() {
      return ilink.getIlinkStatus();
    },
    async startIlinkLogin() {
      return ilink.startIlinkLogin();
    },
    async pollIlinkQrcode(params) {
      return ilink.pollIlinkQrcode(params);
    },
    async stopIlink(params) {
      return ilink.stopIlink(params);
    },
    async setActiveIlinkSession(params) {
      return ilink.setActiveIlinkSession(params);
    },
    async getActiveIlinkSession() {
      return ilink.getActiveIlinkSession();
    },

    // Automation
    async listSchedules() {
      return automation.listSchedules();
    },
    async getServerTimezone() {
      return Intl.DateTimeFormat().resolvedOptions().timeZone;
    },
    async createSchedule(params) {
      const schedule = automation.createSchedule(params);
      sendEvent("schedules-changed", undefined);
      return schedule;
    },
    async updateSchedule({
      scheduleId,
      updates,
    }: {
      scheduleId: string;
      updates: Partial<Schedule>;
    }) {
      const schedule = automation.updateSchedule(scheduleId, updates);
      sendEvent("schedules-changed", undefined);
      return schedule;
    },
    async deleteSchedule({ scheduleId }: { scheduleId: string }) {
      automation.deleteSchedule(scheduleId);
      sendEvent("schedules-changed", undefined);
    },
    async triggerSchedule({ scheduleId }: { scheduleId: string }) {
      return automation.executeTask(scheduleId);
    },
    async getTasks({ scheduleId }: { scheduleId: string }) {
      return automation.listTasks(scheduleId);
    },
    async getTaskProject({ scheduleId, taskId }: { scheduleId: string; taskId: string }) {
      return {
        projectId: taskProjectId(scheduleId, taskId),
        cwd: automation.getTaskDir(scheduleId, taskId),
      };
    },
    async getShareFileSystemPath({
      sessionId,
      sharePath,
    }: {
      sessionId: string;
      sharePath: string;
    }) {
      const shareDir = storageOps.sessionShareDir(sessionId);
      if (!shareDir) throw new Error("Session not found");
      return join(shareDir, sharePath);
    },
    async deleteTask({ scheduleId, taskId }: { scheduleId: string; taskId: string }) {
      automation.deleteTask(scheduleId, taskId);
    },
    async setTaskRead({
      scheduleId,
      taskId,
      read,
    }: {
      scheduleId: string;
      taskId: string;
      read: boolean;
    }) {
      return automation.setTaskRead(scheduleId, taskId, read);
    },

    // Memory
    async getMemory({ projectId }: { projectId: string }) {
      return memory.getMemory(projectId);
    },
    async deleteMemoryEntry({ projectId, entryId }: { projectId: string; entryId: string }) {
      return memory.deleteMemoryEntry(projectId, entryId);
    },
    async clearMemory({ projectId }: { projectId: string }) {
      memory.clearMemory(projectId);
    },
    async getMemorySystemFilePath({ projectId }: { projectId: string }) {
      return memory.getFilePath(projectId);
    },

    // Realtime ASR
    async startRealtimeAsr({ clientId, asrSessionId }) {
      return asr.start(clientId, asrSessionId);
    },
    async sendRealtimeAsrFrame({ clientId, asrSessionId, audioB64 }) {
      asr.frame(clientId, asrSessionId, audioB64);
    },
    async stopRealtimeAsr({ clientId, asrSessionId }) {
      await asr.stop(clientId, asrSessionId);
    },

    // Speech Synthesis (TTS)：无状态转发，文本整理在渲染层
    async startTts({ ttsSessionId }) {
      return tts.start(ttsSessionId);
    },
    async speakTts({ ttsSessionId, text }) {
      await tts.speak(ttsSessionId, text);
    },
    async endTts({ ttsSessionId }) {
      await tts.end(ttsSessionId);
    },
  };

  // Inject handlers into webui (after assembly)
  webui.setHandlers(backendHandlers);

  // ── closeBackend ─────────────────────────────────────────────────
  async function closeBackend() {
    automation.stopAllCrons();
    // 隧道清理要跑一次联网的 CLI 删除命令，尽量提前：退出路径有看门狗，放到后面可能被直接切断。
    await tunnel.stopAll();
    await assistant.shutdown();
    await asr.closeAll();
    await tts.closeAll();
    webui.stop();
    await ilink.stopIlink({ logout: false });
    session.clearSession();
    await bridgeConnect.clearAll();
    await new Promise((resolve) => setTimeout(resolve, 100));
    terminal.killAllTerminals();
    await watcher.stopAll();
    // Quitting leaves temp/ alone: the cleaner sweeps it at the next start.
    stopTempCleaner();
  }

  return {
    backendHandlers,
    closeBackend,
    isAssistantSession: assistant.isAssistantSession,
    isAssistantAvailable: (assistantId: string) =>
      assistant.isAssistantSession(assistantId) && assistant.getStatus(assistantId).enabled,
  };
}
