/**
 * Headless one-shot inference primitive.
 *
 * Provides a simple `runInference(req)` function that:
 * 1. Creates a temporary agent session (invisible to UI)
 * 2. Sends a prompt
 * 3. Collects the full response
 * 4. Tears down the session
 * 5. Returns the result
 *
 * No UI events, no persistence, no iLink forwarding.
 * Used by: automation, memory/summarizer, ilink smart-reply, etc.
 */

import { randomUUID } from "crypto";
import type { ContentBlock, McpServer, SessionNotification } from "@agentclientprotocol/sdk";
import { ACPBridge } from "./agent/agent-bridge";
import { createElicitationBridgeHandlers, type ElicitationModule } from "./elicitation";
import {
  adapters,
  extNotificationSpecs,
  extRequestSpecs,
  clientCapabilitiesExtra,
  agentEnv,
} from "./acp-adapters/adapters";
import { resolveAgentInfo } from "./agent/resolve-agent-info";
import { startSocketServer, generateSocketPath, type SocketServer } from "./socket-server";
import type { SkillsModule } from "./skills";
import type { SearchModule } from "./search";
import type { FilesystemModule } from "../shared/filesystem";
import type { ToolboxModule } from "./toolbox";
import type { BackendContext } from "./types";
import type { Feature } from "../shared/schema";

// ── Types ────────────────────────────────────────────────────────────

export interface InferenceRequest {
  agentId: string;
  prompt: string | ContentBlock[];
  /** External user-defined MCP servers (NOT built-in features) */
  mcpServers?: McpServer[];
  /** Built-in features to enable (skills, search, etc.). Default: [] */
  features?: Feature[];
  model?: string;
  /** Working directory for the agent session */
  cwd?: string;
  /** Timeout in ms (default: 5 min) */
  timeout?: number;
  /** 运行失败时回调已收集到的部分输出，供调用方保存失败快照 */
  onError?: (failure: InferenceFailure) => void;
}

export interface InferenceFailure {
  notifications: SessionNotification[];
  terminalLogs: Record<string, string>;
}

export interface InferenceResult {
  text: string;
  notifications: SessionNotification[];
  terminalLogs: Record<string, string>;
  stopReason?: string;
}

export interface InferenceModule {
  runInference: (req: InferenceRequest) => Promise<InferenceResult>;
}

// ── Factory ──────────────────────────────────────────────────────────

export function createInferenceModule(
  _ctx: BackendContext,
  deps: {
    skills: SkillsModule;
    search: SearchModule;
    toolbox: ToolboxModule;
    filesystem: FilesystemModule;
    /** ACP elicitation（url 模式）共用的请求/响应模块。 */
    elicitation: ElicitationModule;
  },
): InferenceModule {
  async function runInference(req: InferenceRequest): Promise<InferenceResult> {
    const {
      agentId,
      prompt,
      model,
      cwd = process.cwd(),
      features = [],
      timeout = 30 * 60 * 1000,
    } = req;

    const notifications: SessionNotification[] = [];
    const textChunks: string[] = [];
    const terminalLogs: Record<string, string> = {};

    const agentInfo = resolveAgentInfo(agentId);
    let currentSessionId: string | null = null;

    /** Simplified version of bridge-connect's processSessionUpdate:
     *  runs adapter preprocessing + _meta handling, then collects
     *  notifications (no storage/broadcast). Synthetic notifications
     *  from adapters are fed back through the same function. */
    function processNotification(notification: SessionNotification) {
      // Step 1: adapter preprocessing (pipeline-style)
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

      if (results.length === 0) return;

      // Step 2: collect each result
      for (const result of results) {
        notifications.push(result);
        if (result.update?.sessionUpdate === "agent_message_chunk") {
          const content = result.update.content;
          if (content?.type === "text" && content.text) {
            textChunks.push(content.text);
          }
        }
      }
    }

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
      },
      onSessionUpdate: (notification: SessionNotification) => {
        processNotification(notification);
      },
      onExtNotification: (method, params) => {
        const resumeId = currentSessionId?.replace(`${agentId}:`, "") ?? null;
        for (const adapter of adapters) {
          const results = adapter.handleExtNotification(bridge, method, resumeId, params);
          if (results.length > 0) {
            for (const result of results) {
              processNotification(result);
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
        const opt =
          request.options.find((o) => o.kind === "allow_always") ??
          request.options.find((o) => o.kind === "allow_once") ??
          request.options[0];
        return { outcome: { outcome: "selected", optionId: opt?.optionId ?? "allow" } };
      },
      ...createElicitationBridgeHandlers({
        elicitation: deps.elicitation,
        agentId,
        // 无头推理没有 Fello 会话（currentSessionId 只是内部的 agentId:resumeId 串），不填 sessionId / 标题。
        getSessionId: () => null,
        getTitle: () => null,
      }),
      onAgentTerminalOutput: (_sessionId, terminalId, data) => {
        terminalLogs[terminalId] = (terminalLogs[terminalId] ?? "") + data;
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
      // timestamp; other adapters are no-ops). `sessionId` here is the bare
      // protocol/resume id, matching the resumeId adapters are keyed by.
      onPromptCompleted: (sessionId, res) => {
        for (const a of adapters) a.handlePromptCompleted(bridge, sessionId, res);
      },
    });

    const servers: SocketServer[] = [];

    try {
      await bridge.connect();

      const mcpServers: McpServer[] = [...(req.mcpServers ?? [])];

      // Set up built-in feature MCP servers based on features[]
      {
        const socketPath = generateSocketPath(`inf-${randomUUID()}`);
        const socketServer = await startSocketServer(socketPath);
        servers.push(socketServer);

        // Toolbox is always loaded (not a user-configurable feature)
        deps.toolbox.registerToolboxRoute(socketServer, cwd);
        mcpServers.push(deps.toolbox.buildToolboxMcpServer({ projectDir: cwd, socketPath }));

        if (features.includes("skills")) {
          deps.skills.registerSkillsRoute(socketServer, cwd);
          mcpServers.push(deps.skills.buildSkillsMcpServer({ projectDir: cwd, socketPath }));
        }
        if (features.includes("search")) {
          deps.search.registerSearchRoute(socketServer, cwd);
          mcpServers.push(deps.search.buildSearchMcpServer({ projectDir: cwd, socketPath }));
        }
        // ask_user and share_to_user are intentionally excluded in headless mode
      }

      const { sessionId } = await bridge.newSession({ cwd, mcpServers });

      if (model) {
        try {
          await bridge.setSessionModel({ sessionId, modelId: model });
        } catch (err) {
          console.warn(`[Inference] Failed to set model "${model}":`, err);
        }
      }

      const contents: ContentBlock[] =
        typeof prompt === "string" ? [{ type: "text", text: prompt }] : prompt;

      const timer = setTimeout(() => {
        bridge.cancel({ sessionId }).catch(() => {});
      }, timeout);

      let stopReason: string | undefined;
      try {
        const response = await bridge.sendPrompt({ sessionId, prompt: contents });
        stopReason = response?.stopReason;
      } finally {
        clearTimeout(timer);
      }

      await bridge.closeSession(sessionId);
      await bridge.deleteSession(sessionId);

      return { text: textChunks.join(""), notifications, terminalLogs, stopReason };
    } catch (err) {
      try {
        req.onError?.({ notifications, terminalLogs });
      } catch (hookErr) {
        console.error("[Inference] onError callback failed:", hookErr);
      }
      throw err;
    } finally {
      await bridge.kill().catch(() => {});
      for (const s of servers) s.stop();
    }
  }

  return { runInference };
}
