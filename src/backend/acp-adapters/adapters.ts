import type { AcpAdapter } from "./acp-adapter";
import { CodebuddyAdapter } from "./codebuddy-adapter";
import { KiroAdapter } from "./kiro-adapter";
import { KiroV3Adapter } from "./kiro-v3-adapter";

const codebuddyAdapter = new CodebuddyAdapter();
const kiroAdapter = new KiroAdapter();
const kiroV3Adapter = new KiroV3Adapter();

/**
 * Registry of all protocol adapters. Hooks are dispatched uniformly by
 * bridge-connect — adding a new adapter only requires appending to this
 * array, with no changes to the bridge callbacks.
 *
 * Instances are safe to share across sessions: all adapters key their
 * per-session state by the ACP session id (resumeId).
 */
export const adapters: AcpAdapter[] = [codebuddyAdapter, kiroAdapter, kiroV3Adapter];

/** Aggregated ext notification specs from all adapters. ACPBridge iterates
 * these to register .onNotification handlers on the ACP client. */
export const extNotificationSpecs = adapters.flatMap((a) => a.extNotificationSpecs);

/** Aggregated ext request specs (agent → client requests) from all adapters.
 * ACPBridge iterates these to register .onRequest handlers on the ACP client. */
export const extRequestSpecs = adapters.flatMap((a) => a.extRequestSpecs);

/** Aggregated clientCapabilities contributions from adapters (merged into
 * `initialize`). Only `_meta` is merged key-by-key; other fields are replaced. */
export const clientCapabilitiesExtra: Record<string, unknown> = (() => {
  const merged: Record<string, unknown> = {};
  for (const adapter of adapters) {
    for (const [key, value] of Object.entries(adapter.getClientCapabilities())) {
      if (key === "_meta" && value && typeof value === "object" && !Array.isArray(value)) {
        merged._meta = {
          ...((merged._meta as Record<string, unknown> | undefined) ?? {}),
          ...(value as Record<string, unknown>),
        };
      } else {
        merged[key] = value;
      }
    }
  }
  return merged;
})();

/** Aggregated agent env vars from all adapters. ACPBridge merges these into
 * the stdio agent spawn env (agent-specific agentInfo.env still wins). */
export const agentEnv: Record<string, string> = Object.assign(
  {},
  ...adapters.map((a) => a.getAgentEnv()),
);
