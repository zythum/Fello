import type { SessionNotification, PromptResponse } from "@agentclientprotocol/sdk";
import type { SubagentStatus } from "../../shared/schema";
import { subagentStateFromStatus, subagentUpdateNotification } from "../../shared/subagent";
import { t } from "../i18n";
import type { ACPBridge } from "../agent/agent-bridge";
import { AcpAdapter } from "./acp-adapter";

// ── Types ────────────────────────────────────────────────────────────

interface TeamMember {
  sessionId: string;
  description?: string;
  status: SubagentStatus;
  teamName: string;
}
interface TeamState {
  /** Global member index across all teams in this session */
  members: Map<string, TeamMember>;
  /** Most recently created non-deleted team. Used as fallback when
   * member_status_change doesn't carry teamName (current CodeBuddy
   * traffic omits it, though the docs include it). */
  activeTeamName: string | null;
}

/** CodeBuddy member.status → Fello SubagentStatus */
const CODEBUDDY_STATUS_MAP: Record<string, SubagentStatus> = {
  running: "in_progress",
  completed: "completed",
  idle: "in_progress",
  pending: "pending",
  failed: "failed",
};

// ── Auth URL 通知（agent 打开外部地址时告诉 client） ──────────────────

/**
 * `_codebuddy.ai/authUrl`：CodeBuddy 打开一个外部地址（MCP OAuth 授权页、账号登录页等）
 * 时发的通知，参数 `{ authUrl, provider }`，没有 sessionId。
 * CodeBuddy 的 CLI 自己也会调系统浏览器打开；这里复用 Fello 的 URL 确认卡片再给一次
 * 用户主动打开的入口（WebUI / 浏览器没自动弹出来时有用）。
 */
const AUTH_URL_METHOD = "_codebuddy.ai/authUrl";

interface CodebuddyAuthUrlParams {
  authUrl?: unknown;
  provider?: unknown;
}

const parseAuthUrl = (p: unknown): CodebuddyAuthUrlParams => p as CodebuddyAuthUrlParams;

// ── Adapter ──────────────────────────────────────────────────────────

/**
 * Adapts CodeBuddy-specific ACP protocol extensions into Fello's canonical
 * SessionNotification stream. Currently handles Agent Teams (memberEvent
 * chunk routing, teamUpdate lifecycle); designed to be extended for future
 * CodeBuddy protocol extensions without changing the class surface.
 */
export class CodebuddyAdapter extends AcpAdapter {
  private stateMap = new Map<string, TeamState>();

  override extNotificationSpecs = [{ method: AUTH_URL_METHOD, parse: parseAuthUrl }];

  /** 正在等用户确认 / 已呈现过的授权页 URL（通知没有 sessionId，按 URL 去重）。 */
  private pendingAuthUrls = new Set<string>();
  private presentedAuthUrls = new Set<string>();

  override handleExtNotification(
    bridge: ACPBridge,
    method: string,
    sessionId: string | null,
    params: unknown,
  ): SessionNotification[] {
    if (method === AUTH_URL_METHOD) {
      this.handleAuthUrlNotification(bridge, sessionId, params);
    }
    return [];
  }

  /**
   * `_codebuddy.ai/authUrl`：把 CodeBuddy 打开的授权页地址接到 Fello 的 URL 确认卡片
   * （用户点「打开链接」才在浏览器打开；CodeBuddy 自己的本机回调完成换 token）。
   */
  private handleAuthUrlNotification(
    bridge: ACPBridge,
    sessionId: string | null,
    params: unknown,
  ): void {
    if (!params || typeof params !== "object") return;
    const record = params as CodebuddyAuthUrlParams;
    const authUrl = typeof record.authUrl === "string" ? record.authUrl.trim() : "";
    if (!authUrl || !/^https?:\/\//i.test(authUrl)) return;
    if (this.pendingAuthUrls.has(authUrl) || this.presentedAuthUrls.has(authUrl)) return;
    this.pendingAuthUrls.add(authUrl);
    this.presentedAuthUrls.add(authUrl);
    void bridge
      .presentUrlElicitation({
        sessionId: sessionId ?? "",
        url: authUrl,
        message: t("mcpOAuth.openUrlMessage", { target: "CodeBuddy" }),
      })
      .catch((error) => {
        console.warn("[codebuddy] Failed to present auth URL:", error);
      })
      .finally(() => {
        this.pendingAuthUrls.delete(authUrl);
      });
  }

  /**
   * Per-session turn-boundary timestamp (epoch ms, from the agent's own
   * protocol clock). Frozen when a prompt completes (via handlePromptCompleted),
   * so content chunks emitted afterwards with an earlier protocol timestamp
   * are previous-turn replays. Only CodeBuddy stamps PromptResponse._meta
   * with a protocol timestamp, so this stays here rather than in the base.
   */
  private turnBoundaryTs = new Map<string, number>();

  /**
   * CodeBuddy spawn env.
   */
  override getAgentEnv(): Record<string, string> {
    return {
      CODEBUDDY_DEFER_TOOL_LOADING: "0",
      CODEBUDDY_DISABLE_AUTO_MEMORY: "1",
    };
  }

  /**
   * Freeze the turn-boundary on prompt completion. Only CodeBuddy stamps the
   * PromptResponse._meta with codebuddy.ai/requestId + a protocol timestamp,
   * so this stays here rather than in the generic bridge — the agent's own
   * clock is the boundary used to drop replayed prior-turn chunks (avoids
   * timezone / clock-skew issues that wall-clock Date.now() would introduce).
   *
   * Also recovers the failure reason: CodeBuddy reports a failed model
   * request as a normal response with stopReason="refusal" and the actual
   * cause in _meta["codebuddy.ai/errorMessage"] (a JSON string such as
   * {"code":-32000,"message":"Authentication required","data":{"details":
   * "Authentication required. Please use /login command..."}}). Returning it
   * lets Fello show the real reason instead of the generic "refusal" hint.
   */
  override handlePromptCompleted(
    _bridge: ACPBridge,
    sessionId: string,
    res: PromptResponse,
  ): string | undefined {
    const meta = res._meta as Record<string, unknown> | undefined;
    if (!meta) return undefined;

    if (typeof meta["codebuddy.ai/requestId"] === "string") {
      const ts = Date.parse(typeof meta["timestamp"] === "string" ? meta["timestamp"] : "");
      if (!isNaN(ts)) this.turnBoundaryTs.set(sessionId, ts);
    }

    return (
      CodebuddyAdapter.extractPromptErrorMessage(meta["codebuddy.ai/errorMessage"]) ?? undefined
    );
  }

  /**
   * Extract the user-visible text from codebuddy.ai/errorMessage. The payload
   * is a JSON string; `data.details` carries the actionable message (e.g.
   * "Please use /login"), `message` the short reason. Non-JSON payloads are
   * used verbatim.
   */
  private static extractPromptErrorMessage(raw: unknown): string | null {
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;

    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object") {
        const payload = parsed as Record<string, unknown>;
        const data = payload.data;
        if (data && typeof data === "object") {
          const details = (data as Record<string, unknown>).details;
          if (typeof details === "string" && details.trim()) return details.trim();
        }
        if (typeof payload.message === "string" && payload.message.trim()) {
          return payload.message.trim();
        }
      }
    } catch {
      // Not JSON — fall through and use the raw text.
    }
    return trimmed;
  }

  /**
   * One unified hook for all notification processing:
   *
   * 1. Replay detection — the adapter freezes a turn-boundary timestamp in
   *    handlePromptCompleted() when a prompt completes (using the agent's own
   *    protocol clock). Drop agent_message_chunk / agent_thought_chunk whose
   *    _meta.timestamp is earlier than that boundary: CodeBuddy re-broadcasts
   *    the previous turn's messages when a new prompt begins, and those
   *    re-emitted chunks carry the previous turn's (earlier) timestamps. Only
   *    applies to chunks that carry codebuddy.ai/requestId.
   * 2. memberEvent chunk routing — rewrite notification.sessionId from
   *    parent to member sessionId (CodeBuddy stamps all member chunks
   *    with the parent session).
   * 3. Drop teammate-directed user_message_chunks (task assignments from
   *    team-lead to members, wrapped in <teammate-message>).
   * 4. teamUpdate lifecycle — convert team_created / member_status_change /
   *    team_deleted into ACP subagent_update notifications (the original
   *    session_info_update event carrier is dropped; only title updates pass).
   * 5. Drop CodeBuddy's housekeeping session_info_update (agentPhase / progress /
   *    permissionResolved / interruptionRequest …) — nothing Fello renders reads it;
   *    only a title update is passed through to the bridge.
   *
   * Returns null to drop, [notification] to pass through, or
   * [notification, ...synthetic] to pass through + produce additional.
   * Results go through the REST of the pipeline (not this method again).
   */
  override preprocessNotification(
    _bridge: ACPBridge,
    sessionId: string,
    notification: SessionNotification,
  ): SessionNotification[] | null {
    const update = notification.update;
    const meta = update?._meta as Record<string, unknown> | undefined;
    const sessionUpdate = update?.sessionUpdate;

    // Replay detection: CodeBuddy content chunks (agent_message_chunk /
    // agent_thought_chunk) that carry codebuddy.ai/requestId and a protocol
    // _meta.timestamp (the agent's own UTC clock). If the chunk's timestamp is
    // earlier than the frozen turn-boundary for this session — set by the
    // adapter via handlePromptCompleted() when the previous prompt completed — it's
    // a replayed prior-turn chunk, drop it. Dropping against the agent's
    // protocol clock (not wall-clock) avoids timezone / clock-skew issues.
    const requestId = meta?.["codebuddy.ai/requestId"];
    const metaTimestamp = meta?.["timestamp"];
    if (
      typeof requestId === "string" &&
      typeof metaTimestamp === "string" &&
      (sessionUpdate === "agent_message_chunk" || sessionUpdate === "agent_thought_chunk")
    ) {
      const ts = Date.parse(metaTimestamp);
      if (!isNaN(ts)) {
        const boundary = this.turnBoundaryTs.get(sessionId);
        if (boundary !== undefined && ts < boundary) {
          return null;
        }
      }
    }

    const memberEvent = meta?.["codebuddy.ai/memberEvent"];

    // Drop teammate-directed user_message_chunks — these are task
    // assignments / follow-ups from team-lead to members (wrapped in
    // <teammate-message>), not real user input. They must never appear
    // in the main user bubble. The task content is already surfaced via
    // the member's `prompt` field (from member_status_change.description).
    if (sessionUpdate === "user_message_chunk" && typeof memberEvent === "string") {
      return null;
    }

    // Rewrite chunk routing for member events
    let result = notification;
    if (typeof memberEvent === "string") {
      const state = this.stateMap.get(sessionId);
      const memberSessionId = state?.members.get(memberEvent)?.sessionId;
      if (memberSessionId && notification.sessionId !== memberSessionId) {
        result = { ...notification, sessionId: memberSessionId };
      }
    }

    // Handle teamUpdate — update state + produce synthetic subagent_updates.
    // The original notification is only CodeBuddy's event carrier (a session_info_update
    // holding the whole team payload, nothing Fello renders), so it is dropped:
    // the synthesized subagent_update notifications carry what the UI needs.
    const teamUpdate = meta?.["codebuddy.ai/teamUpdate"];
    if (teamUpdate && typeof teamUpdate === "object") {
      const synthetic = this.processTeamUpdate(teamUpdate as Record<string, unknown>, sessionId);
      // A title update still has to reach the bridge.
      if (update?.sessionUpdate === "session_info_update" && update.title) {
        return [result, ...synthetic];
      }
      return synthetic.length > 0 ? synthetic : null;
    }

    // CodeBuddy's session_info_update is housekeeping (agentPhase / progress /
    // permissionResolved / interruptionRequest …): it has no displayable content and
    // nothing in Fello reads it. Only a title update is meaningful (the bridge handles it).
    if (update?.sessionUpdate === "session_info_update" && !update.title) {
      return null;
    }

    return [result];
  }

  // ── Team update processing ─────────────────────────────────────────

  /**
   * Process a codebuddy.ai/teamUpdate event. Updates the cached team
   * state and produces synthetic subagent_update notifications.
   *
   * - team_created → cache teamName as activeTeamName (no notifications)
   * - member_status_change → resolve each member's teamName via event-level
   *   teamName / existing member's teamName / activeTeamName, then produce
   *   a subagent_update notification per member
   * - team_deleted → mark still-active members of THAT team as `failed`
   *   (preserving completed/failed), then produce a notification per active
   *   member. Only removes that team's members from the cache.
   * - team_idle / others → no-op
   */
  private processTeamUpdate(
    teamUpdate: Record<string, unknown>,
    sessionId: string,
  ): SessionNotification[] {
    const type = typeof teamUpdate.type === "string" ? teamUpdate.type : "";
    const eventTeamName = typeof teamUpdate.teamName === "string" ? teamUpdate.teamName : null;

    const getOrCreateState = (): TeamState => {
      let s = this.stateMap.get(sessionId);
      if (!s) {
        s = { members: new Map(), activeTeamName: null };
        this.stateMap.set(sessionId, s);
      }
      return s;
    };

    const makeSubagentUpdate = (
      memberSessionId: string,
      status: SubagentStatus,
      patch: { title?: string; description?: string } = {},
    ): SessionNotification => {
      const state = subagentStateFromStatus(status);
      return subagentUpdateNotification(sessionId, {
        sessionId: memberSessionId,
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.description !== undefined ? { description: patch.description } : {}),
        ...(state ? { state } : {}),
      });
    };

    if (type === "team_created") {
      const state = getOrCreateState();
      if (eventTeamName) state.activeTeamName = eventTeamName;
      return [];
    }

    if (type === "team_deleted") {
      const state = this.stateMap.get(sessionId);
      if (!state || !eventTeamName) return [];
      const results: SessionNotification[] = [];
      for (const [memberName, member] of state.members) {
        if (member.teamName !== eventTeamName) continue;
        if (member.status !== "completed" && member.status !== "failed") {
          results.push(makeSubagentUpdate(member.sessionId, "failed"));
        }
        state.members.delete(memberName);
      }
      if (state.activeTeamName === eventTeamName) {
        state.activeTeamName = null;
      }
      return results;
    }

    if (type === "member_status_change") {
      const state = getOrCreateState();
      const members = Array.isArray(teamUpdate.members) ? teamUpdate.members : [];
      const results: SessionNotification[] = [];
      for (const member of members) {
        if (!member || typeof member !== "object") continue;
        const m = member as Record<string, unknown>;
        const memberName = typeof m.name === "string" ? m.name : null;
        const memberSessionId = typeof m.sessionId === "string" ? m.sessionId : null;
        if (!memberName || !memberSessionId) continue;

        const status =
          typeof m.status === "string"
            ? (CODEBUDDY_STATUS_MAP[m.status] ?? "in_progress")
            : "in_progress";
        const description = typeof m.description === "string" ? m.description : undefined;

        // Resolve teamName: event-level → existing member → activeTeamName → ""
        const existing = state.members.get(memberName);
        const resolvedTeamName = eventTeamName ?? existing?.teamName ?? state.activeTeamName ?? "";
        const next: TeamMember = {
          sessionId: memberSessionId,
          description,
          status,
          teamName: resolvedTeamName,
        };
        state.members.set(memberName, next);

        // CodeBuddy 每次 member_status_change 都带上全量 member 列表（含每条完整 description）。
        // subagent_update 是 patch 语义（省略 = 不变），所以只在成员新增或确有变化时才发，
        // 且 title/description 只在首次出现或变化时带，避免每次状态变化都重发整段任务 prompt。
        const isNew = !existing || existing.sessionId !== memberSessionId;
        const descriptionChanged =
          description !== undefined && (isNew || existing.description !== description);
        if (!isNew && existing.status === status && !descriptionChanged) continue;

        const patch: { title?: string; description?: string } = {};
        if (isNew) patch.title = memberName;
        if (descriptionChanged) patch.description = description;

        results.push(makeSubagentUpdate(memberSessionId, status, patch));
      }
      return results;
    }

    // team_idle and any other events: no-op
    return [];
  }

  // ── State lifecycle (mirror bridge-connect) ────────────────────────

  override rekey(oldKey: string, newKey: string): void {
    const state = this.stateMap.get(oldKey);
    if (state) {
      this.stateMap.delete(oldKey);
      this.stateMap.set(newKey, state);
    }
    const boundary = this.turnBoundaryTs.get(oldKey);
    if (boundary !== undefined) {
      this.turnBoundaryTs.delete(oldKey);
      this.turnBoundaryTs.set(newKey, boundary);
    }
  }

  override cleanup(sessionKey: string): void {
    this.stateMap.delete(sessionKey);
    this.turnBoundaryTs.delete(sessionKey);
  }

  override clearAll(): void {
    this.stateMap.clear();
    this.turnBoundaryTs.clear();
    this.pendingAuthUrls.clear();
    this.presentedAuthUrls.clear();
  }
}
