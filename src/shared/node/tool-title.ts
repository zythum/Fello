/** Longest purpose kept in a tool call title. Longer text is cut with an ellipsis. */
const PURPOSE_MAX_CHARS = 80;

/** Cuts text to the title budget, counting characters rather than UTF-16 units. */
export function clipTitleText(text: string): string {
  const chars = Array.from(text);
  return chars.length > PURPOSE_MAX_CHARS
    ? `${chars.slice(0, PURPOSE_MAX_CHARS - 1).join("")}…`
    : text;
}

/** First line of a model-written purpose, trimmed. Empty when there is none. */
export function purposeLine(purpose: string | undefined): string {
  return purpose?.split(/\r?\n/, 1)[0]?.trim() ?? "";
}

/**
 * Title for a tool call: `<label>: <purpose>` when the model gave a purpose, otherwise the given
 * fallback (the title built from the call's real input). The purpose is untrusted text: only its
 * first line is used and its length is capped.
 */
export function formatPurposeTitle(
  label: string,
  purpose: string | undefined,
  fallback: string,
): string {
  const line = purposeLine(purpose);
  return line ? `${label}: ${clipTitleText(line)}` : fallback;
}
