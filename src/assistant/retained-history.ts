import type { ModelMessage } from "ai";

/**
 * After a Dream the model history is not emptied: the last few exchanges stay as real messages,
 * so a short reply such as "the second one" still has something to refer to. Everything older
 * lives on in the diary and the memory.
 *
 * The retained messages are rebuilt as plain text. Tool calls, tool results, reasoning and
 * attachments are dropped: a tool call without its result (or the reverse) is an invalid prompt
 * (the AI SDK throws MissingToolResultsError), tool output can be huge, and the assistant's own
 * reply already carries its conclusions. With only user and assistant text left, no such pair
 * can be broken.
 */

/** Turns (each with everything that followed its opening message) that stay in the history. */
export const RETAINED_TURNS = 2;
/** Total size of the retained text, in characters (code points). */
export const RETAINED_MAX_CHARS = 6_000;
/** A longer single message keeps its beginning and its end; the question is usually at the end. */
const MESSAGE_MAX_CHARS = 3_000;
/** Lower bound when the whole text still has to be squeezed under RETAINED_MAX_CHARS. */
const MESSAGE_MIN_CHARS = 500;

/**
 * Messages the app injects start with a leading tag. A [Reminder ...] or [Worker ...] event
 * opens a turn like a user message does: the assistant answers it, and a job that fires every
 * hour may be the only thing that happened since the last Dream. [Dream ...] (the Dream just
 * finished) and [Fello ...] (an in-turn notice) are bookkeeping with nothing to continue, so
 * they stay in the text but never open a turn.
 */
const BOOKKEEPING_EVENT_RE = /^\[(?:Dream|Fello)[\s\]]/;

type TextMessage = { role: "user" | "assistant"; text: string };

/** The text of a message, with attachments and every non-text part replaced or left out. */
function messageText(message: ModelMessage): string {
  const { content } = message;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const texts: string[] = [];
  for (const part of content) {
    if (part.type === "text") texts.push(part.text);
    else if (message.role === "user" && part.type === "image") texts.push("[image]");
    else if (message.role === "user" && part.type === "file") texts.push("[file]");
  }
  return texts.join("\n").trim();
}

/** True for a user-role message that opens a turn: the user's own, a reminder or a worker event. */
function opensTurn(message: ModelMessage): boolean {
  return message.role === "user" && !BOOKKEEPING_EVENT_RE.test(messageText(message));
}

function clip(text: string, max: number): string {
  const chars = [...text];
  if (chars.length <= max) return text;
  const head = Math.floor(max * 0.3);
  const tail = max - head;
  const omitted = chars.length - head - tail;
  return `${chars.slice(0, head).join("")}\n[… ${omitted} characters omitted …]\n${chars.slice(-tail).join("")}`;
}

function totalChars(messages: TextMessage[]): number {
  return messages.reduce((total, message) => total + [...message.text].length, 0);
}

/** Folds neighbouring messages of one role into one, so the roles alternate. */
function mergeNeighbours(messages: TextMessage[]): TextMessage[] {
  const merged: TextMessage[] = [];
  for (const message of messages) {
    const last = merged.at(-1);
    if (last && last.role === message.role) {
      last.text = `${last.text}\n\n${message.text}`;
    } else {
      merged.push({ ...message });
    }
  }
  return merged;
}

/**
 * The messages that stay after a Dream. An empty result means nothing could be kept safely and
 * the history is cleared, which is what a Dream did before messages were retained.
 */
export function retainRecentExchanges(history: ModelMessage[]): ModelMessage[] {
  // Start at the message that opens the RETAINED_TURNS-th turn from the end.
  let start = -1;
  let turns = 0;
  for (let index = history.length - 1; index >= 0; index -= 1) {
    if (!opensTurn(history[index])) continue;
    start = index;
    turns += 1;
    if (turns === RETAINED_TURNS) break;
  }
  if (start < 0) return [];

  const texts: TextMessage[] = [];
  for (const message of history.slice(start)) {
    if (message.role !== "user" && message.role !== "assistant") continue;
    const text = messageText(message);
    if (!text) continue;
    texts.push({ role: message.role, text });
  }
  let messages = mergeNeighbours(texts);

  // A trailing user message has no reply yet. The next prompt would put two user messages in a
  // row, which not every provider accepts; the diary already holds what it said.
  while (messages.length > 0 && messages.at(-1)?.role === "user") messages.pop();
  // The first message must be the user's, never an assistant reply to something dropped.
  while (messages.length > 0 && messages[0].role !== "user") messages.shift();
  if (messages.length === 0) return [];

  messages = messages.map((message) => ({
    ...message,
    text: clip(message.text, MESSAGE_MAX_CHARS),
  }));

  // Over the total: drop the oldest exchange as a whole, but never the last one.
  while (totalChars(messages) > RETAINED_MAX_CHARS) {
    const next = messages.findIndex((message, index) => index > 0 && message.role === "user");
    if (next < 0) break;
    messages = messages.slice(next);
  }
  if (totalChars(messages) > RETAINED_MAX_CHARS) {
    const each = Math.max(MESSAGE_MIN_CHARS, Math.floor(RETAINED_MAX_CHARS / messages.length));
    messages = messages.map((message) => ({ ...message, text: clip(message.text, each) }));
  }

  const retained: ModelMessage[] = messages.map(({ role, text }) => ({ role, content: text }));
  return isValidRetained(retained) ? retained : [];
}

/**
 * Structural check on what is about to be written: text only, user first, roles alternating.
 * Anything else would be a bug here, and the caller then clears the history instead.
 */
function isValidRetained(messages: ModelMessage[]): boolean {
  if (messages.length === 0 || messages[0].role !== "user") return false;
  return messages.every(
    (message, index) =>
      (message.role === "user" || message.role === "assistant") &&
      typeof message.content === "string" &&
      message.content.length > 0 &&
      (index === 0 || messages[index - 1].role !== message.role),
  );
}
