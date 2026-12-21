import type { FelloIPCSchema } from "../../shared/schema";

type McpOAuthEventChannel = "mcp-oauth-open-url" | "mcp-oauth-status-changed";

export type McpOAuthEventSink = <K extends McpOAuthEventChannel>(
  channel: K,
  payload: FelloIPCSchema["events"][K],
) => boolean;

let sink: McpOAuthEventSink | null = null;

/** 由 initBackend 注入 sendEvent；headless / 测试场景可以不注入。 */
export function setMcpOAuthEventSink(next: McpOAuthEventSink | null): void {
  sink = next;
}

/** 返回事件是否被至少一个客户端收到；没有注入 sink 或发送失败时返回 false。 */
export function emitMcpOAuthEvent<K extends McpOAuthEventChannel>(
  channel: K,
  payload: FelloIPCSchema["events"][K],
): boolean {
  if (!sink) return false;
  try {
    return sink(channel, payload);
  } catch (error) {
    console.warn("[mcp-oauth] Failed to emit event:", error);
    return false;
  }
}
