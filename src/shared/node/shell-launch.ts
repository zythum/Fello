import { statSync } from "fs";
import { z } from "zod";
import { isPowerShellToolAvailable } from "./powershell-script";

/**
 * Tells the model how the Shell tools start a command, shared by the assistant and the agent.
 * `command` is a whole command line for the system shell, so the model writes the quoting itself.
 * On Windows the shell is `cmd.exe`, and the PowerShell tool is where PowerShell syntax belongs.
 */
export function shellLaunchDescription(platform: NodeJS.Platform = process.platform): string {
  const windows = isPowerShellToolAvailable(platform);
  const shell = windows ? "cmd.exe on Windows" : "sh on macOS and Linux";
  const powerShell = windows
    ? " For PowerShell syntax and scripts, use the PowerShell tool instead."
    : "";
  return `\`command\` is a whole command line, started through the system shell (${shell}): pipes, redirection, \`&&\`, globs and \`$VAR\` follow that shell's syntax. Quote arguments that have spaces or special characters. Long or tricky text, such as a commit message with quotes or backticks, is safer written to a file first and passed by path.${powerShell}`;
}

/** `command` parameter of the Shell tools. An empty line would only fail later with an obscure error. */
export const shellCommandSchema = z
  .string()
  .trim()
  .min(1, "command must not be empty.")
  .describe("The command line to run, written for the shell.");

/** Longest timeout accepted: one day. A larger value would overflow the timer, and kill at once. */
export const SHELL_TIMEOUT_MAX_SECONDS = 24 * 60 * 60;

/**
 * Timeout in milliseconds for a timer. Not below one second, and not above the limit: Node turns a
 * delay over 2^31 - 1 ms (about 24.8 days) into 1 ms, which would kill the command at once.
 */
export function shellTimeoutMs(seconds: number): number {
  return Math.min(SHELL_TIMEOUT_MAX_SECONDS * 1000, Math.max(1000, Math.floor(seconds * 1000)));
}

/**
 * Why `cwd` cannot be used, or null when it can. Without this check Node reports a missing
 * directory as `spawn /bin/sh ENOENT`, which reads as if the shell were missing.
 */
export function cwdProblem(cwd: string): string | null {
  try {
    return statSync(cwd).isDirectory() ? null : `cwd is not a directory: ${cwd}`;
  } catch {
    return `cwd does not exist: ${cwd}`;
  }
}
