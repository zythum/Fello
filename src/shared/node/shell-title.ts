import { z } from "zod";

/** Longest purpose kept in a tool call title. Longer text is cut with an ellipsis. */
const SHELL_PURPOSE_MAX_CHARS = 80;

/** `purpose` parameter shared by every Shell tool. It only labels the tool call in the chat. */
export const shellPurposeSchema = z
  .string()
  .optional()
  .describe(
    'One short sentence (under 60 characters) saying what this command achieves, such as "Check which files changed", in the user\'s language. Do not repeat the command. Shown as the tool call title; it does not change how the command runs.',
  );

/** Longest command line kept in a chat title. The full command is in the tool call input. */
const SHELL_COMMAND_TITLE_MAX_CHARS = 200;

function collapseWhitespace(command: string): string {
  return command.replace(/\s+/g, " ").trim();
}

/**
 * Title that names the command line itself, for permission requests. Runs of whitespace,
 * including line breaks, become one space so a multi-line command still reads as one line. It is
 * not cut: the approval request must show everything that runs.
 */
export function formatShellCommandTitle(command: string): string {
  return `Shell ${collapseWhitespace(command)}`.trim();
}

/** Cuts text to the title budget, counting characters rather than UTF-16 units. */
function clipTitleText(text: string): string {
  const chars = Array.from(text);
  return chars.length > SHELL_PURPOSE_MAX_CHARS
    ? `${chars.slice(0, SHELL_PURPOSE_MAX_CHARS - 1).join("")}…`
    : text;
}

/** First line of a model-written purpose, trimmed. Empty when there is none. */
function purposeLine(purpose: string | undefined): string {
  return purpose?.split(/\r?\n/, 1)[0]?.trim() ?? "";
}

/**
 * Title shown in the chat. Uses the model-written purpose when it has one, otherwise the command
 * line, cut when it is long. The purpose is untrusted text: only its first line is used and its
 * length is capped.
 */
export function formatShellTitle(input: { command: string; purpose?: string }): string {
  const purpose = purposeLine(input.purpose);
  if (!purpose) {
    // A long script, such as a heredoc, would otherwise make the title as large as the command.
    const chars = Array.from(collapseWhitespace(input.command));
    const line =
      chars.length > SHELL_COMMAND_TITLE_MAX_CHARS
        ? `${chars.slice(0, SHELL_COMMAND_TITLE_MAX_CHARS - 1).join("")}…`
        : chars.join("");
    return `Shell ${line}`.trim();
  }
  return `Shell: ${clipTitleText(purpose)}`;
}

/**
 * Title that names the script itself: its first line that is not blank or a comment. Used when
 * there is no purpose and in permission requests.
 */
export function formatPowerShellScriptTitle(script: string): string {
  const firstLine = script
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line !== "" && !line.startsWith("#"));
  return firstLine ? `PowerShell ${clipTitleText(firstLine)}` : "PowerShell";
}

/** Title for the PowerShell tool: the purpose when the model gave one, otherwise the script. */
export function formatPowerShellTitle(input: { script: string; purpose?: string }): string {
  const purpose = purposeLine(input.purpose);
  if (purpose) return `PowerShell: ${clipTitleText(purpose)}`;
  return formatPowerShellScriptTitle(input.script);
}
