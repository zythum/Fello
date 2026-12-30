import type {
  AvailableCommand,
  UsageUpdate,
  RequestPermissionResponse,
  SessionNotification,
} from "@agentclientprotocol/sdk";
import { ACPBridge } from "./agent/agent-bridge";
import {
  adapters,
  extNotificationSpecs,
  extRequestSpecs,
  clientCapabilitiesExtra,
  agentEnv,
} from "./acp-adapters/adapters";
import { resolveAgentInfo } from "./agent/resolve-agent-info";
import type { BackendContext } from "./types";
import type { AskUserModule } from "./ask-user";
import { createElicitationBridgeHandlers, type ElicitationModule } from "./elicitation";
import type { FilesystemModule } from "../shared/filesystem";
import { normalizeSessionTitle, resolveSessionTitle } from "../shared/session-title";
import { t } from "./i18n";

// ── Types ────────────────────────────────────────────────────────────

export interface BroadcastFn {
  (sessionId: string, notification: SessionNotification): void;
}

export interface BridgeConnectModule {
  /** sessionId → bridge promise */
  bridges: Map<string, Promise<ACPBridge>>;
  ensureBridge: (sessionKey: string, agentId: string, cwd: string) => Promise<ACPBridge>;
  rekeyBridge: (oldKey: string, newKey: string) => void;
  killBridge: (sessionKey: string) => Promise<void>;
  killBridgesByAgent: (agentId: string) => Promise<void>;
  clearAll: () => Promise<void>;
  setBroadcast: (fn: BroadcastFn) => void;
}

// ── Factory ──────────────────────────────────────────────────────────

export function createBridgeConnectModule(
  ctx: BackendContext,
  deps: { askUser: AskUserModule; filesystem: FilesystemModule; elicitation: ElicitationModule },
): BridgeConnectModule {
  const { sendEvent, storage } = ctx;
  const bridges = new Map<string, Promise<ACPBridge>>();

  /** Track which agentId each sessionKey belongs to */
  const sessionAgentMap = new Map<string, string>();

  let broadcastAndSaveSessionUpdate: BroadcastFn = () => {};

  function setBroadcast(fn: BroadcastFn) {
    broadcastAndSaveSessionUpdate = fn;
  }

  function publishAvailableCommands(sessionId: string, availableCommands: AvailableCommand[]) {
    storage.updateSession(sessionId, { availableCommands }, false);
    const updated = storage.getSession(sessionId);
    if (updated) sendEvent("session-changed", { session: updated });
  }

  function publishUsage(sessionId: string, usage: UsageUpdate) {
    storage.updateSession(
      sessionId,
      {
        usage: {
          size: usage.size ?? 0,
          used: usage.used ?? 0,
          cost: usage.cost ?? null,
        },
      },
      false,
    );
    const updated = storage.getSession(sessionId);
    if (updated) sendEvent("session-changed", { session: updated });
  }

  // ── Bridge lifecycle ──────────────────────────────────────────────

  async function ensureBridge(
    sessionKey: string,
    agentId: string,
    cwd: string,
  ): Promise<ACPBridge> {
    const connectPromise = bridges.get(sessionKey);
    if (connectPromise) {
      const existingBridge = await connectPromise;
      if (existingBridge.isConnected) return existingBridge;
      if (bridges.get(sessionKey) === connectPromise) bridges.delete(sessionKey);
      await existingBridge.kill();
    }

    sessionAgentMap.set(sessionKey, agentId);

    let currentSessionId: string | null = null;

    /**
     * Unified session-notification pipeline. Called by onSessionUpdate for
     * native ACP notifications AND by onExtNotification for synthetic
     * notifications produced by adapters.
     *
     * Adapter preprocessing runs ONCE per incoming notification — results
     * (the original possibly transformed + any synthetic) go through the
     * REST of the pipeline (session-specific handling, broadcast, storage),
     * NOT through preprocessing again. This avoids recursion while keeping
     * the original stored for replay/state-rebuild.
     */
    function processSessionUpdate(notification: SessionNotification) {
      // Step 1: adapter preprocessing (pipeline-style across adapters)
      let results: SessionNotification[] = [notification];
      if (currentSessionId) {
        const resumeId = currentSessionId.replace(`${agentId}:`, "");
        for (const adapter of adapters) {
          const next: SessionNotification[] = [];
          for (const n of results) {
            const processed = adapter.preprocessNotification(bridge, resumeId, n);
            if (processed !== null) {
              next.push(...processed);
            }
          }
          results = next;
        }
      }

      if (results.length === 0) return; // all dropped
      if (!currentSessionId) return;

      // Step 2: rest of the pipeline for each result
      for (const result of results) {
        const sessionUpdate = result.update?.sessionUpdate;

        if (currentSessionId && currentSessionId === `${agentId}:${result.sessionId}`) {
          if (sessionUpdate === "session_info_update") {
            if (result.update.title) {
              // Agent-driven title change. It may arrive at any time (kiro sends one per
              // focus update, the API agent through its SetSessionTitle tool), but a title
              // the user set by hand always wins, so skip the write once they renamed.
              const session = storage.getSession(currentSessionId);
              const nextTitle = normalizeSessionTitle(result.update.title);
              if (session && !session.userTitle && nextTitle && nextTitle !== session.title) {
                // updateTime=false: renaming is not conversation activity, and the sidebar
                // is ordered by updatedAt — a rename must not jump the session to the top.
                storage.updateSession(currentSessionId, { title: nextTitle }, false);
                const updated = storage.getSession(currentSessionId);
                if (updated) sendEvent("session-changed", { session: updated });
              }
              continue;
            }
          }

          if (sessionUpdate === "usage_update") {
            publishUsage(currentSessionId, result.update);
            continue;
          }

          if (sessionUpdate === "available_commands_update") {
            publishAvailableCommands(currentSessionId, result.update.availableCommands ?? []);
            continue;
          }

          if (sessionUpdate === "current_mode_update") {
            const session = storage.getSession(currentSessionId);
            if (session && session.modes) {
              session.modes.currentModeId = result.update.currentModeId ?? null;
              // updateTime=false: an agent-side mode switch is not conversation activity.
              storage.updateSession(currentSessionId, { modes: session.modes }, false);
              const updated = storage.getSession(currentSessionId);
              if (updated) sendEvent("session-changed", { session: updated });
            }
            continue;
          }

          if (sessionUpdate === "config_option_update") {
            // config_option_update carries the FULL config option set (mode /
            // model / thought_level). The bridge has already parsed it into its
            // in-memory state; mirror it into SessionInfo so the UI (which reads
            // session.models / session.modes / session.thoughtLevels) stays in
            // sync — kiro-v3 publishes its model list this way rather than in the
            // loadSession response. Mirroring the full set (including nulls, not
            // only non-null fields) is what clears e.g. thought_level when a
            // model without effort support is selected and the option disappears.
            const { models, modes, thoughtLevels } = bridge.parseSessionConfigOptions(
              result.update.configOptions,
            );
            if (models || modes || thoughtLevels) {
              // updateTime=false: config sync is metadata refresh, not conversation activity.
              // Bumping updatedAt here re-sorts the sidebar and makes sessions jump to the top.
              storage.updateSession(currentSessionId, { models, modes, thoughtLevels }, false);
              const updated = storage.getSession(currentSessionId);
              if (updated) sendEvent("session-changed", { session: updated });
            }
            continue;
          }
        }
        broadcastAndSaveSessionUpdate(currentSessionId, result);
      }
    }

    /**
     * elicitation 要展示来源：优先按协议侧会话 id 找 Fello 会话；连接阶段（连接 MCP server 时
     * 需要授权）`onSessionConnect` 还没触发、currentSessionId 为空，所以不能只靠它。
     */
    function findSessionForElicitation(acpSessionId: string) {
      const byAcpId = storage
        .listSessions()
        .find((session) => session.agentId === agentId && session.resumeId === acpSessionId);
      if (byAcpId) return byAcpId;
      return currentSessionId ? storage.getSession(currentSessionId) : null;
    }

    const agentInfo = resolveAgentInfo(agentId);
    const bridge = new ACPBridge(agentId, {
      agentInfo,
      cwd,
      filesystem: deps.filesystem,
      extNotificationSpecs,
      extRequestSpecs,
      clientCapabilitiesExtra,
      agentEnv,
      onSessionConnect: (connection) => {
        currentSessionId = `${agentId}:${connection.sessionId}`;

        // Mark session as connected
        storage.updateSession(currentSessionId, { connectionStatus: "connected" }, false);
        const updated = storage.getSession(currentSessionId);
        if (updated) sendEvent("session-changed", { session: updated });
      },
      onSessionUpdate: (notification) => {
        processSessionUpdate(notification);
      },

      onExtNotification: (method, params) => {
        // Adapters translate ext notifications into synthetic
        // SessionNotifications, which are fed back through
        // processSessionUpdate for unified handling.
        const resumeId = currentSessionId?.replace(`${agentId}:`, "") ?? null;
        for (const adapter of adapters) {
          const results = adapter.handleExtNotification(bridge, method, resumeId, params);
          if (results.length > 0) {
            for (const result of results) {
              processSessionUpdate(result);
            }
            return;
          }
        }
      },
      onExtRequest: async (method, params) => {
        const resumeId = currentSessionId?.replace(`${agentId}:`, "") ?? null;
        for (const adapter of adapters) {
          const result = await adapter.handleExtRequest(bridge, method, resumeId, params);
          if (result !== null) return result;
        }
        return null;
      },
      onPermissionRequest: async (request) => {
        if (!currentSessionId) {
          return {
            outcome: { outcome: "selected", optionId: "deny" },
          } satisfies RequestPermissionResponse;
        }

        const session = storage.getSession(currentSessionId);

        if (session?.permissionMode === "allow-all") {
          const allowOption =
            request.options.find((o) => o.kind === "allow_always") ??
            request.options.find((o) => o.kind === "allow_once") ??
            request.options[0];
          return {
            outcome: { outcome: "selected", optionId: allowOption?.optionId ?? "deny" },
          } satisfies RequestPermissionResponse;
        }

        const userResponse = await deps.askUser.askUser({
          sessionId: currentSessionId,
          title: request.toolCall.title ?? t("ilink.permissionRequest"),
          description: request.toolCall.rawInput ? JSON.stringify(request.toolCall.rawInput) : "",
          allowCustomInput: false,
          options: request.options.map((o) => ({
            value: o.optionId,
            label: (() => {
              const name = o.name;
              switch (o.kind) {
                case "allow_once":
                  return t("ilink.permissionAllowOnce", { name });
                case "allow_always":
                  return t("ilink.permissionAllowAlways", { name });
                case "reject_once":
                  return t("ilink.permissionRejectOnce", { name });
                case "reject_always":
                  return t("ilink.permissionRejectAlways", { name });
                default:
                  return name;
              }
            })(),
            priority: o.kind === "allow_always" ? "high" : "medium",
            danger: o.kind === "reject_once" || o.kind === "reject_always",
          })),
        });

        if (userResponse.value === null) {
          return { outcome: { outcome: "selected", optionId: "deny" } };
        }
        return {
          outcome: { outcome: "selected", optionId: userResponse.value },
        } satisfies RequestPermissionResponse;
      },
      ...createElicitationBridgeHandlers({
        elicitation: deps.elicitation,
        agentId,
        getSessionId: (acpSessionId) =>
          findSessionForElicitation(acpSessionId)?.id ?? currentSessionId,
        getTitle: (acpSessionId) => {
          const session = findSessionForElicitation(acpSessionId);
          return session ? resolveSessionTitle(session) : null;
        },
      }),
      onAgentTerminalOutput: (resumeId, terminalId, data) => {
        const sessionId = `${agentId}:${resumeId}`;
        try {
          storage.appendTerminalOutput(sessionId, terminalId, data);
        } catch (err) {
          console.error("write terminal output error: ", { sessionId, terminalId, err });
        }
        sendEvent("agent-terminal-output", { sessionId, terminalId, data });
      },

      // Fello 私有旁路：进程内 api-agent 每轮结束直接上报 token 用量与本地 breakdown（不走 ACP），
      // 写入 token-usage.jsonl 供会话详情的「查看明细」使用。
      onTokenUsage: (resumeId, usage) => {
        const sessionId = `${agentId}:${resumeId}`;
        try {
          storage.appendTokenUsage(sessionId, { timestamp: Date.now(), usage });
        } catch (err) {
          console.error("append token usage error: ", { sessionId, err });
        }
      },

      onPromptSend: (sessionId, req) => {
        for (const a of adapters) {
          const res = a.handlePromptSend(bridge, sessionId, req);
          if (res) {
            return res;
          }
        }
      },
      onPromptCancel: (sessionId) => {
        for (const a of adapters) {
          const res = a.handlePromptCancel(bridge, sessionId);
          if (res) {
            return res;
          }
        }
      },
      // On prompt completion, hand the full PromptResponse to each adapter so
      // it can freeze its own turn-boundary (CodeBuddy extracts its protocol
      // timestamp; other adapters are no-ops) and recover a failure reason the
      // agent reported inside the response (CodeBuddy: refusal +
      // _meta["codebuddy.ai/errorMessage"]). `sessionId` here is the bare
      // protocol/resume id (from the PromptRequest), matching the resumeId
      // adapters are keyed by everywhere else.
      onPromptCompleted: (sessionId, res) => {
        let error: string | undefined;
        for (const a of adapters) {
          const adapterError = a.handlePromptCompleted(bridge, sessionId, res);
          if (!error && adapterError) error = adapterError;
        }
        return error;
      },
    });

    let newConnectPromise!: Promise<ACPBridge>;
    newConnectPromise = bridge
      .connect()
      .then(() => bridge)
      .catch(async (error) => {
        if (bridges.get(sessionKey) === newConnectPromise) bridges.delete(sessionKey);
        await bridge.kill();
        throw error;
      });

    bridges.set(sessionKey, newConnectPromise);

    // Mark session as connecting
    storage.updateSession(sessionKey, { connectionStatus: "connecting" }, false);
    const connectingSession = storage.getSession(sessionKey);
    if (connectingSession) sendEvent("session-changed", { session: connectingSession });

    return newConnectPromise;
  }

  function rekeyBridge(oldKey: string, newKey: string): void {
    const p = bridges.get(oldKey);
    if (p) {
      bridges.delete(oldKey);
      bridges.set(newKey, p);
    }
    const agentId = sessionAgentMap.get(oldKey);
    if (agentId !== undefined) {
      sessionAgentMap.delete(oldKey);
      sessionAgentMap.set(newKey, agentId);
    }
    // Bridge maps use the full `agentId:xxx` key; adapters are keyed by the
    // bare resume id, so strip the prefix before handing keys to them.
    const prefix = agentId !== undefined ? `${agentId}:` : "";
    const oldResumeId = oldKey.replace(prefix, "");
    const newResumeId = newKey.replace(prefix, "");
    for (const a of adapters) a.rekey(oldResumeId, newResumeId);
  }

  async function killBridge(sessionKey: string): Promise<void> {
    const p = bridges.get(sessionKey);
    if (p) {
      const agentId = sessionAgentMap.get(sessionKey);
      bridges.delete(sessionKey);
      sessionAgentMap.delete(sessionKey);
      // Adapters are keyed by the bare resume id, not the full bridge key.
      const resumeId = agentId !== undefined ? sessionKey.replace(`${agentId}:`, "") : sessionKey;
      for (const a of adapters) a.cleanup(resumeId);
      try {
        const b = await p;
        await b.kill();
      } catch {}
    }
    // Mark session as disconnected
    storage.updateSession(
      sessionKey,
      { connectionStatus: "disconnected", availableCommands: [] },
      false,
    );
    const session = storage.getSession(sessionKey);
    if (session) sendEvent("session-changed", { session });
  }

  async function killBridgesByAgent(agentId: string): Promise<void> {
    const keysToKill: string[] = [];
    for (const [key, aid] of sessionAgentMap) {
      if (aid === agentId) keysToKill.push(key);
    }
    await Promise.all(keysToKill.map((key) => killBridge(key)));
  }

  async function clearAll() {
    const killPromises: Promise<void>[] = [];
    for (const p of bridges.values()) {
      killPromises.push(p.then((b) => b.kill()).catch(() => {}));
    }
    bridges.clear();
    sessionAgentMap.clear();
    for (const a of adapters) a.clearAll();
    await Promise.all(killPromises);
  }

  return {
    bridges,
    ensureBridge,
    rekeyBridge,
    killBridge,
    killBridgesByAgent,
    clearAll,
    setBroadcast,
  };
}
