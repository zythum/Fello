import type {
  SessionNotification,
  ToolCallContent,
  ToolCallLocation,
} from "@agentclientprotocol/sdk";
import { truncateToByteBudget } from "./output-limits";

/** Sends a tool_call or tool_call_update to the assistant's UI. */
export type ToolUpdateSender = (update: SessionNotification["update"]) => Promise<void>;

type ToolCallStart = {
  toolCallId: string;
  title: string;
  kind: "read" | "edit" | "execute" | "other";
  rawInput: unknown;
  /** Files the call touches, so the UI shows the same openable chips as ACP tools. */
  locations?: ToolCallLocation[];
};

/**
 * What a finished tool call reports to the UI. A plain string is the common case; an array
 * lets an edit tool attach a diff next to its summary text.
 */
export type ToolSummary = string | ToolCallContent[];

/** Builds a text content block, for summaries that also carry a diff. */
export function toolText(text: string): ToolCallContent {
  return { type: "content", content: { type: "text", text } };
}

/**
 * What the UI shows when a tool gives no summary: the result the model receives, as the
 * search and other MCP servers report it. Text stays as it is, anything else becomes
 * indented JSON.
 */
function defaultSummary(result: unknown): ToolSummary {
  // The message is persisted with the chat, so the UI copy is bounded by the same budget a
  // file read has. The model's own result is not touched here.
  if (typeof result === "string") return truncateToByteBudget(result);
  return truncateToByteBudget(JSON.stringify(result, null, 2) ?? "");
}

function toContent(summary: ToolSummary): ToolCallContent[] {
  return typeof summary === "string" ? [toolText(summary)] : summary;
}

/**
 * Runs a tool and reports it to the UI: in progress at the start, then completed with the
 * result, or failed with the error message. A failure is also rethrown so the model sees it.
 *
 * Without `summarize` the UI shows the result itself. Pass one only when the UI needs
 * something other than the model's result, such as a diff or a one-line confirmation.
 */
export async function runWithToolUpdates<T>(
  sendUpdate: ToolUpdateSender,
  start: ToolCallStart,
  run: () => Promise<T>,
  summarize?: (result: T) => ToolSummary,
): Promise<T> {
  await sendUpdate({
    sessionUpdate: "tool_call",
    toolCallId: start.toolCallId,
    title: start.title,
    kind: start.kind,
    status: "in_progress",
    rawInput: start.rawInput,
    ...(start.locations ? { locations: start.locations } : {}),
  });
  try {
    const result = await run();
    await sendUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: start.toolCallId,
      status: "completed",
      content: toContent((summarize ?? defaultSummary)(result)),
    });
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await sendUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: start.toolCallId,
      status: "failed",
      content: [toolText(message)],
    });
    throw error;
  }
}
