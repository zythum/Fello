import { existsSync } from "fs";
import { win32 } from "path";

/**
 * Longest script accepted by the PowerShell tools. The script travels base64-encoded UTF-16 on the
 * command line, about 2.7 times its length. The agent's terminal runs it through `cmd.exe`, whose
 * command line is limited to 8191 characters, so the limit is set for that: 2500 characters
 * come to roughly 7000. The assistant starts the process directly and could take more, but both
 * tools share one limit so a script that runs in one also runs in the other.
 */
export const POWERSHELL_SCRIPT_MAX_CHARS = 2500;

/** The tool exists only where PowerShell does. Elsewhere the model never sees it. */
export function isPowerShellToolAvailable(platform: NodeJS.Platform = process.platform): boolean {
  return platform === "win32";
}

/**
 * Runs before the model's script. Progress bars are turned off because a non-interactive host
 * has nowhere to draw them. The output encoding is left alone: the output is decoded with the
 * console code page, which is what PowerShell writes by default.
 */
const SCRIPT_PREAMBLE = `$ProgressPreference = 'SilentlyContinue'
`;

/**
 * Runs after the model's script. PowerShell does not pass a native command's exit code to the
 * process by itself (any code other than 0 becomes 1), so exit with it explicitly. `$?` is read
 * first: when the last statement failed without a native exit code, the process exits with 1.
 */
const SCRIPT_EPILOGUE = `
if ($?) { exit ([int]$LASTEXITCODE) } elseif ($LASTEXITCODE) { exit ([int]$LASTEXITCODE) } else { exit 1 }`;

/** Windows PowerShell 5.1 ships with every supported Windows, so it is the one used. */
export function resolvePowerShellExecutable(
  env: Record<string, string | undefined> = process.env,
  exists: (path: string) => boolean = existsSync,
): string {
  const systemRoot = env.SystemRoot ?? env.SYSTEMROOT ?? env.windir ?? "C:\\Windows";
  const full = win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return exists(full) ? full : "powershell.exe";
}

/**
 * Builds the argument list. The script goes through `-EncodedCommand`, so it never meets the
 * command-line quoting rules of Windows or of PowerShell. Every argument is free of spaces and
 * of characters `cmd.exe` treats specially, so it is safe to pass through a shell as well.
 */
export function buildPowerShellArgs(script: string): string[] {
  if (script.trim() === "") throw new Error("script is empty.");
  if (script.length > POWERSHELL_SCRIPT_MAX_CHARS) {
    throw new Error(
      `script is ${script.length} characters, over the ${POWERSHELL_SCRIPT_MAX_CHARS} limit. Write it to a .ps1 file and run it with: powershell.exe -NoProfile -ExecutionPolicy Bypass -File <path>.`,
    );
  }
  const wrapped = SCRIPT_PREAMBLE + script + SCRIPT_EPILOGUE;
  return [
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-OutputFormat",
    "Text",
    "-EncodedCommand",
    Buffer.from(wrapped, "utf16le").toString("base64"),
  ];
}

/** Said in both tool descriptions, because Windows PowerShell 5.1 differs from bash here. */
export const POWERSHELL_SYNTAX_NOTE =
  "Write PowerShell, not bash: there is no head, tail or grep (use Select-Object -First / -Last and Select-String), and Windows PowerShell 5.1 has no && or ||. Chain commands with ';', and use `cmd1; if ($?) { cmd2 }` when the second depends on the first.";

/** Truncation notice for PowerShell output, in place of the bash-style hint of the Shell tool. */
export const POWERSHELL_OUTPUT_TRUNCATED_NOTICE =
  "[PowerShell output: earlier output exceeded the output limit and was dropped, only the tail is shown. Narrow the script (e.g. Select-Object -First/-Last, Select-String) to see the part you need.]\n";
