import type { ContentBlock } from "@agentclientprotocol/sdk";
import { APICallError, RetryError, type ModelMessage, type TextPart } from "ai";

/**
 * Helpers shared by the API agent (`agents/api-agent.ts`) and the personal assistant
 * (`assistant/assistant-agent.ts`), so both handle a failed or unfinished prompt the same way.
 */

/**
 * Turns an AI SDK request error into one displayable sentence.
 *
 * APICallError.message is usually the provider's error.message, but when the response body is
 * not the expected error JSON the SDK falls back to the HTTP statusText (e.g. "Unauthorized"),
 * so the truncated responseBody is used instead. For RetryError (retries used up) the last real
 * error is used rather than "Failed after N attempts".
 *
 * The text travels back in the ACP error (error.data.details) and ends up in the session toast
 * and the iLink reply, so it is written for the user.
 */
export function describeRequestFailure(error: unknown): string {
  const apiError = APICallError.isInstance(error)
    ? error
    : RetryError.isInstance(error) && APICallError.isInstance(error.lastError)
      ? error.lastError
      : null;
  if (!apiError) {
    return error instanceof Error ? error.message : String(error);
  }

  const status = apiError.statusCode ? `HTTP ${apiError.statusCode}` : "";
  const message = apiError.message.trim();
  // Collapse non-JSON bodies (e.g. gateway HTML) to one line so they do not flood a toast.
  const body = (apiError.responseBody ?? "").replace(/\s+/g, " ").trim();
  // data set means the provider parsed the body into an error object; message describes it.
  const detail = apiError.data !== undefined || !body ? message : body;
  const truncated = detail.length > 500 ? `${detail.slice(0, 500)}…` : detail;
  return [status, truncated].filter(Boolean).join(": ") || "Request failed";
}

/**
 * Plain-text copy of a prompt, used when a turn fails or is cancelled: it keeps the user's
 * request in history without image/audio/resource payloads (base64) that would pollute it.
 */
export function buildSafeUserMessage(prompt: ContentBlock[]): ModelMessage {
  const content: TextPart[] = prompt.map((block) => {
    if (block.type === "text") return { type: "text", text: block.text };
    if (block.type === "image") {
      return { type: "text", text: block.uri ? `[Image: ${block.uri}]` : "[Image]" };
    }
    if (block.type === "audio") return { type: "text", text: "[Audio]" };
    if (block.type === "resource") {
      const resource = block.resource;
      if ("text" in resource) return { type: "text", text: resource.text };
      return {
        type: "text",
        text: `[Resource: ${resource.uri || ""} (${resource.mimeType || "unknown"})]`,
      };
    }
    if (block.type === "resource_link") return { type: "text", text: `[Resource: ${block.uri}]` };
    return { type: "text", text: "[Unknown content]" };
  });
  return {
    role: "user",
    content: content.length ? content : [{ type: "text", text: "[empty message]" }],
  };
}

function hasToolCall(message: ModelMessage): boolean {
  return (
    message.role === "assistant" &&
    Array.isArray(message.content) &&
    // providerExecuted: the provider ran the tool and its result is in the same message, so
    // the message is complete and no separate `tool` message follows it.
    message.content.some((part) => part.type === "tool-call" && !part.providerExecuted)
  );
}

/**
 * Cuts the model's response messages of one turn back to the last assistant message that
 * carries no tool call, that is, the last finished answer.
 *
 * A turn can end without a finished answer (step limit reached, a later step rejected by the
 * provider). Its tail is then `assistant(tool-call)` followed by `tool` results, and the last
 * tool result is the one thing no model response has confirmed to fit in the context window.
 * Writing it to history would make every later request, including compact and dream, carry it.
 * The cut keeps assistant tool-call messages paired with their tool results: both go or both stay.
 */
export function trimUnfinishedTurnTail(messages: ModelMessage[]): ModelMessage[] {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role === "assistant" && !hasToolCall(message)) return messages.slice(0, i + 1);
  }
  return [];
}

export interface StepLimitNotice {
  /** Ephemeral notice to append to this step's messages. It is not stored in history. */
  notice: string;
  /** True on the last allowed step: the caller must also disable tools (`toolChoice: "none"`). */
  lastStep: boolean;
}

/**
 * Notice for the steps near a turn's step limit, or null when the step is not close to it.
 *
 * Without it a turn that runs out of steps stops right after a tool call, with no final reply
 * (and `trimUnfinishedTurnTail` then drops its unfinished tail). The last step disables tools,
 * so the reader always gets a reply that says what is done and what is left.
 *
 * `stepNumber` is the zero-based `prepareStep` step number, so the last allowed step has
 * `stepsLeft === 1`. The notice is not stored, so it has to be repeated on every step in the
 * warning window.
 *
 * - `delegationHint`: an extra way out offered before giving up, e.g. "hand the rest to a
 *   worker with worker_run". Only used for the "user" audience.
 * - `audience`: who reads the final reply. "user" is a person who can ask to continue;
 *   "caller" is a parent agent that reads the result of a sub-task.
 */
export function buildStepLimitNotice(params: {
  stepNumber: number;
  maxSteps: number;
  warningSteps: number;
  audience?: "user" | "caller";
  delegationHint?: string;
}): StepLimitNotice | null {
  const { stepNumber, maxSteps, warningSteps, audience = "user", delegationHint } = params;
  const stepsLeft = maxSteps - stepNumber;
  const forCaller = audience === "caller";
  if (stepsLeft <= 1) {
    return {
      lastStep: true,
      notice: forCaller
        ? `[Fello notice="steps"] This is the last step of this task and tools are disabled. Reply now: say what is done and what is still unfinished, so the caller can continue from there. Do not try to call tools.`
        : `[Fello notice="steps"] This is the last step of this turn and tools are disabled. Reply to the user now: say what is done, what is still unfinished, and that they can ask you to continue. Do not try to call tools.`,
    };
  }
  if (stepsLeft <= warningSteps) {
    return {
      lastStep: false,
      notice: forCaller
        ? `[Fello notice="steps"] ${stepsLeft} steps are left in this task, and tools are disabled on the last one, where you must reply. Stop exploring and wrap up now. If the task is not nearly done, write down what is done and what remains, so the caller can continue from there.`
        : `[Fello notice="steps"] ${stepsLeft} steps are left in this turn, and tools are disabled on the last one, where you must reply. Stop exploring and wrap up now. If the task is not nearly done, ${delegationHint ? `${delegationHint}, or ` : ""}write down what is done and what remains, and tell the user they can ask you to continue.`,
    };
  }
  return null;
}

/**
 * Error for a turn that ended because the model reached its output length limit
 * (finish reason "length") before producing any visible reply, or null otherwise.
 *
 * The provider reports no error in that case: the stream simply finishes with empty content,
 * so without this the turn would end silently with an empty reply. A reasoning model that
 * spends its whole output budget on reasoning ends up here too.
 */
export function emptyReplyError(finishReason: string | undefined, replyText: string): Error | null {
  if (finishReason !== "length" || replyText.trim()) return null;
  return new Error(
    'The model stopped with finish reason "length" before producing any reply: its output length limit was reached.',
  );
}
