import type { AvailableCommand, SessionNotification } from "@agentclientprotocol/sdk";
import type { SubagentStatus } from "../../shared/schema";
import { subagentStateFromStatus, subagentUpdateNotification } from "../../shared/subagent";
import { t } from "../i18n";
import type { ACPBridge } from "../agent/agent-bridge";
import { AcpAdapter } from "./acp-adapter";

// ── Status map ───────────────────────────────────────────────────────

/** Kiro subagent status.type → Fello SubagentStatus */
const KIRO_STATUS_MAP: Record<string, SubagentStatus> = {
  pending: "pending",
  working: "in_progress",
  terminated: "completed",
  failed: "failed",
};

// ── Param types ──────────────────────────────────────────────────────

interface MetadataParams {
  sessionId: string;
  contextUsagePercentage: number;
}
interface CommandsAvailableParams {
  sessionId: string;
  commands: Array<{ name: string; description?: string }>;
}
interface SubagentListParams {
  subagents: Array<{
    sessionId: string;
    sessionName?: string;
    initialQuery?: string;
    status?: { type: string };
  }>;
}
/** `_kiro.dev/mcp/oauth_request`：Kiro v2 自己处理 OAuth，只把授权页地址丢给 client 打开。 */
interface McpOAuthRequestParams {
  sessionId: string;
  serverName: string;
  oauthUrl: string;
}

// ── Parse functions (type narrowing for the ACP SDK) ───────────────
// These declare the expected param shape for SDK-level type narrowing.
// Runtime validation happens in the handler methods below.

const parseMetadata = (p: unknown): MetadataParams => p as MetadataParams;
const parseCommandsAvailable = (p: unknown): CommandsAvailableParams =>
  p as CommandsAvailableParams;
const parseSubagentList = (p: unknown): SubagentListParams => p as SubagentListParams;
const parseMcpOAuthRequest = (p: unknown): McpOAuthRequestParams => p as McpOAuthRequestParams;

// ── Adapter ──────────────────────────────────────────────────────────

/**
 * Adapts Kiro protocol ext notifications (`_kiro.dev/*`) into Fello's
 * canonical SessionNotification stream. Produces synthetic notifications
 * that bridge-connect feeds back through processSessionUpdate, so all
 * storage/broadcast handling is unified.
 *
 * Handles:
 * - `_kiro.dev/metadata` → usage_update
 * - `_kiro.dev/commands/available` → available_commands_update
 * - `_kiro.dev/subagent/list_update` → subagent_update (ACP)
 * - `_kiro.dev/mcp/oauth_request` → 复用 Fello 的 URL 确认卡片请用户打开 Kiro 的授权页
 *   （Kiro v2 自己监听本机回调，不需要粘贴；授权页 URL 只由这个通知给出）
 */
export class KiroAdapter extends AcpAdapter {
  /** Ext notification specs declared here, registered by ACPBridge. */
  override extNotificationSpecs = [
    { method: "_kiro.dev/metadata", parse: parseMetadata },
    { method: "_kiro.dev/commands/available", parse: parseCommandsAvailable },
    { method: "_kiro.dev/subagent/list_update", parse: parseSubagentList },
    { method: "_kiro.dev/mcp/oauth_request", parse: parseMcpOAuthRequest },
  ];

  /** 正在等用户确认 / 已经呈现过的授权 URL（key = `${sessionId}:${serverName}`）：
   *  Kiro v2 会重复发同一个通知，不能重复弹卡片。 */
  private pendingOAuthUrls = new Set<string>();
  private presentedOAuthUrls = new Map<string, string>();

  /**
   * Translate a Kiro ext notification into synthetic SessionNotification(s).
   * Returns an empty array if the method is unrecognized.
   */
  override handleExtNotification(
    bridge: ACPBridge,
    method: string,
    sessionId: string | null,
    params: unknown,
  ): SessionNotification[] {
    switch (method) {
      case "_kiro.dev/metadata":
        return this.handleMetadata(sessionId, params);
      case "_kiro.dev/commands/available":
        return this.handleCommandsAvailable(sessionId, params);
      case "_kiro.dev/subagent/list_update":
        return this.handleSubagentListUpdate(sessionId, params);
      case "_kiro.dev/mcp/oauth_request":
        return this.handleMcpOAuthRequest(bridge, sessionId, params);
      default:
        return [];
    }
  }

  /**
   * Kiro v2 需要登录 MCP server 时发 `_kiro.dev/mcp/oauth_request`，把授权页 URL
   * 交给 client 打开（它自己的本地回调监听始终在跑，不需要粘贴回调地址）。
   * 去重点：Kiro 会在短时间内重复发同一个通知；同一 server 的同一 URL 只弹一次卡片。
   */
  private handleMcpOAuthRequest(
    bridge: ACPBridge,
    sessionId: string | null,
    params: unknown,
  ): SessionNotification[] {
    if (!params || typeof params !== "object") return [];
    const record = params as Partial<McpOAuthRequestParams>;
    const oauthUrl = typeof record.oauthUrl === "string" ? record.oauthUrl.trim() : "";
    const serverName = typeof record.serverName === "string" ? record.serverName : "";
    const acpSessionId =
      typeof record.sessionId === "string" && record.sessionId ? record.sessionId : sessionId;
    if (!oauthUrl || !acpSessionId) return [];
    if (!/^https?:\/\//i.test(oauthUrl)) return [];

    const key = `${acpSessionId}:${serverName}`;
    if (this.pendingOAuthUrls.has(key) || this.presentedOAuthUrls.get(key) === oauthUrl) {
      return [];
    }
    this.pendingOAuthUrls.add(key);
    this.presentedOAuthUrls.set(key, oauthUrl);
    void bridge
      .presentUrlElicitation({
        sessionId: acpSessionId,
        url: oauthUrl,
        message: t("mcpOAuth.openUrlMessage", { target: serverName || "Kiro" }),
      })
      .catch((error) => {
        console.warn("[kiro] Failed to present MCP OAuth URL:", error);
      })
      .finally(() => {
        this.pendingOAuthUrls.delete(key);
      });
    return [];
  }

  // ── Handlers ──────────────────────────────────────────────────────

  private handleMetadata(sessionId: string | null, params: unknown): SessionNotification[] {
    if (
      typeof params === "object" &&
      params &&
      "sessionId" in params &&
      typeof params.sessionId === "string" &&
      "contextUsagePercentage" in params &&
      typeof params.contextUsagePercentage === "number" &&
      params.sessionId === sessionId
    ) {
      return [
        {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "usage_update",
            used: params.contextUsagePercentage / 100,
            size: 1,
          },
        },
      ];
    }
    return [];
  }

  private handleCommandsAvailable(
    sessionId: string | null,
    params: unknown,
  ): SessionNotification[] {
    if (
      typeof params === "object" &&
      params &&
      "sessionId" in params &&
      typeof params.sessionId === "string" &&
      "commands" in params &&
      Array.isArray(params.commands) &&
      sessionId === params.sessionId
    ) {
      const commands: AvailableCommand[] = [];
      for (const item of params.commands) {
        if (typeof item === "object" && item && "name" in item && typeof item.name === "string") {
          commands.push({
            name: item.name.replace(/^\//, ""),
            description: item.description ? String(item.description) : "",
          });
        }
      }
      return [
        {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "available_commands_update",
            availableCommands: commands,
          },
        },
      ];
    }
    return [];
  }

  private handleSubagentListUpdate(
    sessionId: string | null,
    params: unknown,
  ): SessionNotification[] {
    // kiro 没有给主 session 的 sessionId，只能这样兼容
    if (
      typeof params === "object" &&
      params &&
      sessionId &&
      "subagents" in params &&
      Array.isArray(params.subagents)
    ) {
      const results: SessionNotification[] = [];
      for (const subagent of params.subagents) {
        if (
          typeof subagent === "object" &&
          subagent &&
          "sessionId" in subagent &&
          typeof subagent.sessionId === "string"
        ) {
          const status = KIRO_STATUS_MAP[String(subagent?.status?.type)];
          const state = status ? subagentStateFromStatus(status) : undefined;
          results.push(
            subagentUpdateNotification(sessionId, {
              sessionId: subagent.sessionId,
              ...(typeof subagent.sessionName === "string" ? { title: subagent.sessionName } : {}),
              ...(typeof subagent.initialQuery === "string"
                ? { description: subagent.initialQuery }
                : {}),
              ...(state ? { state } : {}),
            }),
          );
        }
      }
      return results;
    }
    return [];
  }

  // ── State lifecycle ───────────────────────────────────────────────

  override rekey(oldKey: string, newKey: string): void {
    const rename = (key: string) =>
      key.startsWith(`${oldKey}:`) ? `${newKey}:${key.slice(oldKey.length + 1)}` : null;

    for (const [from, url] of [...this.presentedOAuthUrls]) {
      const to = rename(from);
      if (!to) continue;
      this.presentedOAuthUrls.delete(from);
      this.presentedOAuthUrls.set(to, url);
    }
    for (const key of [...this.pendingOAuthUrls]) {
      const to = rename(key);
      if (!to) continue;
      this.pendingOAuthUrls.delete(key);
      this.pendingOAuthUrls.add(to);
    }
  }

  override cleanup(sessionKey: string): void {
    const prefix = `${sessionKey}:`;
    for (const key of [...this.presentedOAuthUrls.keys()]) {
      if (key.startsWith(prefix)) this.presentedOAuthUrls.delete(key);
    }
    for (const key of [...this.pendingOAuthUrls]) {
      if (key.startsWith(prefix)) this.pendingOAuthUrls.delete(key);
    }
  }

  override clearAll(): void {
    this.presentedOAuthUrls.clear();
    this.pendingOAuthUrls.clear();
  }
}
