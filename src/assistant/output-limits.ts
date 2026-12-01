/**
 * One byte budget for text that goes to the model and the chat bubble in a single tool call.
 * It is the budget `fs_read` has always had, so a grep or a worker transcript cannot return
 * more than a file read can.
 */
export const TOOL_OUTPUT_BYTE_BUDGET = 300 * 1024;

/**
 * Room kept free inside the budget for the "not shown" note and the caller's hint, so the
 * finished text stays within the budget.
 */
const NOTE_RESERVE_BYTES = 256;

/**
 * Keeps whole lines from the head until the byte budget is spent. The first line is always
 * kept, so the result is never empty by accident; a caller that cannot bound single lines
 * must cut that first line itself (see `truncateToByteBudget`).
 */
export function keepLinesWithinByteLimit(lines: string[], byteLimit: number): string[] {
  const kept: string[] = [];
  let bytes = 0;
  for (const line of lines) {
    const size = Buffer.byteLength(line, "utf8") + (kept.length ? 1 : 0);
    if (kept.length > 0 && bytes + size > byteLimit) break;
    kept.push(line);
    bytes += size;
  }
  return kept;
}

/** Cuts text to at most `maxBytes` bytes without splitting a multi-byte character. */
function cutToBytes(text: string, maxBytes: number): string {
  const buffer = Buffer.from(text, "utf8");
  if (buffer.length <= maxBytes) return text;
  let end = maxBytes;
  // 0b10xxxxxx is a UTF-8 continuation byte: the cut would land inside a character.
  while (end > 0 && (buffer[end] & 0xc0) === 0x80) end -= 1;
  return buffer.subarray(0, end).toString("utf8");
}

/**
 * Cuts text to the budget on a line boundary and says what was left out. A first line that is
 * already over the budget (a minified file, grep with the column limit off) is cut as well.
 */
export function truncateToByteBudget(text: string, hint?: string): string {
  if (Buffer.byteLength(text, "utf8") <= TOOL_OUTPUT_BYTE_BUDGET) return text;
  const bodyBudget =
    TOOL_OUTPUT_BYTE_BUDGET - NOTE_RESERVE_BYTES - Buffer.byteLength(hint ?? "", "utf8");
  const lines = text.split("\n");
  const kept = keepLinesWithinByteLimit(lines, bodyBudget);
  const notes: string[] = [];
  const firstLineBytes = Buffer.byteLength(kept[0], "utf8");
  if (firstLineBytes > bodyBudget) {
    kept[0] = cutToBytes(kept[0], bodyBudget);
    notes.push(`The first line was cut to ${bodyBudget} of ${firstLineBytes} bytes.`);
  }
  const omitted = lines.length - kept.length;
  if (omitted > 0) notes.push(`${omitted} more line(s) not shown.`);
  if (hint) notes.push(hint);
  return `${kept.join("\n")}\n… ${notes.join(" ")}`;
}
