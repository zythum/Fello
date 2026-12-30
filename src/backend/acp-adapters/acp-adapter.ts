import type { SessionNotification, PromptRequest, PromptResponse } from "@agentclientprotocol/sdk";
import type { ExtNotificationSpec, ExtRequestSpec, ACPBridge } from "../agent/agent-bridge";

/**
 * Base class for ACP protocol adapters. Each adapter bridges a specific
 * agent's protocol extensions (CodeBuddy, Kiro, etc.) into Fello's
 * canonical SessionNotification stream.
 *
 * Adapters are pure translators — they take protocol events and produce
 * SessionNotification(s). All side effects (storage, enrichment,
 * broadcasting) are handled centrally by bridge-connect's
 * processSessionUpdate pipeline.
 *
 * Hooks (override only what you need; defaults are pass-through / no-op):
 * - preprocessNotification: the ONE hook for notification processing.
 *   Can transform the notification (1:1), drop it (return null), and/or
 *   produce additional synthetic notifications (1:N). Called once per
 *   incoming notification — results go through the REST of the pipeline
 *   (not through preprocessNotification again), so no recursion risk.
 *   This covers both _meta field handling (e.g. codebuddy.ai/teamUpdate)
 *   and chunk routing (e.g. memberEvent sessionId rewrite).
 * - handleExtNotification: translate a method/params ext notification
 *   into zero or more synthetic notifications.
 *
 * extNotificationSpecs: declares ext notification method names + parse
 * functions for ACPBridge to register on the ACP client.
 *
 * Lifecycle (override if the adapter holds per-session state):
 * - rekey / cleanup / clearAll
 */
export abstract class AcpAdapter {
  /** Ext notification specs to register on the ACP client. */
  extNotificationSpecs: ExtNotificationSpec[] = [];
  /** Ext request specs (agent → client requests) to register on the ACP client. */
  extRequestSpecs: ExtRequestSpec[] = [];

  /** Client capabilities contributed by this adapter (merged into `initialize`). */
  getClientCapabilities(): Record<string, unknown> {
    return {};
  }

  /**
   * Handle an agent → client ext request declared in `extRequestSpecs`.
   * Return the JSON-RPC result object, or null when this adapter does not
   * handle the method (the bridge answers method-not-found).
   */
  handleExtRequest(
    _bridge: ACPBridge,
    _method: string,
    _sessionId: string | null,
    _params: unknown,
  ): Record<string, unknown> | null | Promise<Record<string, unknown> | null> {
    return null;
  }

  /**
   * Process an incoming notification.
   * - Return null to drop.
   * - Return [notification] to pass through (possibly transformed).
   * - Return [notification, ...synthetic] to pass through AND produce
   *   additional notifications.
   *
   * Results go through the REST of the pipeline (title check, broadcast,
   * storage) — NOT through preprocessNotification again, so adapters
   * can safely inspect _meta fields without recursion risk. The original
   * notification (if included in results) is stored, which preserves
   * _meta for replay/state-rebuild.
   */
  preprocessNotification(
    _bridge: ACPBridge,
    _sessionId: string,
    notification: SessionNotification,
  ): SessionNotification[] | null {
    return [notification];
  }

  handleExtNotification(
    _bridge: ACPBridge,
    _method: string,
    _sessionId: string | null,
    _params: unknown,
  ): SessionNotification[] {
    return [];
  }

  /**
   * Agent process env vars to inject when spawning the agent. Protocol-
   * specific environment needed by the agent process (e.g.
   * CODEBUDDY_DEFER_TOOL_LOADING for CodeBuddy). Aggregated by
   * adapters.ts and applied by ACPBridge when spawning a stdio agent;
   * agent-specific agentInfo.env still takes precedence.
   */
  getAgentEnv(): Record<string, string> {
    return {};
  }

  handlePromptSend(
    _bridge: ACPBridge,
    _sessionId: string,
    _req: PromptRequest,
  ): null | Promise<PromptResponse> {
    return null;
  }

  /**
   * Called by the bridge when a prompt round completes, with the full
   * PromptResponse in hand. Adapters that do turn-boundary / replay detection
   * override this to extract the agent's own protocol-clock timestamp and
   * freeze the boundary. Default no-op — only protocol-specific adapters
   * (e.g. CodeBuddy, which stamps PromptResponse._meta with
   * codebuddy.ai/requestId + timestamp) need it; generic adapters have no
   * protocol timestamp to work from.
   *
   * Returning a string surfaces it to the caller as a human-readable error.
   * Some agents report a failed turn as a *successful* JSON-RPC response
   * (e.g. CodeBuddy: stopReason="refusal" + the real cause inside
   * _meta["codebuddy.ai/errorMessage"]), so the adapter is the only layer
   * that can recover the message. The bridge attaches it to the prompt
   * result; it does not reject the prompt (the user message is already
   * persisted and must stay visible).
   */
  handlePromptCompleted(
    _bridge: ACPBridge,
    _sessionId: string,
    _res: PromptResponse,
  ): string | null | void {}

  handlePromptCancel(_bridge: ACPBridge, _sessionId: string): null | Promise<void> {
    return null;
  }

  // ── State lifecycle (default no-ops) ───────────────────────────────

  rekey(_oldKey: string, _newKey: string): void {}
  cleanup(_sessionKey: string): void {}
  clearAll(): void {}
}
