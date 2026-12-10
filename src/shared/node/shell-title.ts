import { z } from "zod";

/** Longest purpose kept in a tool call title. Longer text is cut with an ellipsis. */
const SHELL_PURPOSE_MAX_CHARS = 80;

/** `purpose` parameter shared by every Shell tool. It only labels the tool call in the chat. */
export const shellPurposeSchema = z
  .string()
  .optional()
  .describe(
    "One short sentence (under 60 characters) saying what this command is for, in the user's language. Shown as the tool call title. It does not change how the command runs.",
  );

/** Title that names the command itself, used when no purpose is given and in permission requests. */
export function formatShellCommandTitle(command: string, args?: string[]): string {
  return ["Shell", command, ...(args ?? [])].join(" ");
}

/**
 * Title shown in the chat. Uses the model-written purpose when it has one, otherwise the command.
 * The purpose is untrusted text: only its first line is used and its length is capped.
 */
export function formatShellTitle(input: {
  command: string;
  args?: string[];
  purpose?: string;
}): string {
  const purpose = input.purpose?.split(/\r?\n/, 1)[0]?.trim();
  if (!purpose) return formatShellCommandTitle(input.command, input.args);
  const chars = Array.from(purpose);
  const text =
    chars.length > SHELL_PURPOSE_MAX_CHARS
      ? `${chars.slice(0, SHELL_PURPOSE_MAX_CHARS - 1).join("")}…`
      : purpose;
  return `Shell: ${text}`;
}
