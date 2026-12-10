import { tool } from "ai";
import { z } from "zod";
import { resolveUserPath, toPosixPath } from "../shared/node/path-utils";
import {
  POWERSHELL_OUTPUT_TRUNCATED_NOTICE,
  POWERSHELL_SCRIPT_MAX_CHARS,
  POWERSHELL_SYNTAX_NOTE,
  buildPowerShellArgs,
  resolvePowerShellExecutable,
} from "../shared/node/powershell-script";
import { SHELL_TIMEOUT_MAX_SECONDS } from "../shared/node/shell-launch";
import { formatPowerShellTitle } from "../shared/node/shell-title";
import { shellPurposeSchema } from "../shared/zod/tool-purpose-schema";
import {
  SHELL_OUTPUT_BYTE_LIMIT,
  formatShellResultForModel,
  runCommand,
  type ShellToolDeps,
} from "./shell-tool";
import { runWithToolUpdates } from "./tool-updates";

export type PowerShellToolDeps = ShellToolDeps & {
  /** Overrides the PowerShell executable. For tests. */
  executable?: string;
};

/** Creates the assistant's PowerShell tool. Register it only when `isPowerShellToolAvailable()`. */
export function createPowerShellTool({ workspace, sendUpdate, executable }: PowerShellToolDeps) {
  return {
    PowerShell: tool({
      description: `Run a PowerShell script (Windows PowerShell 5.1) and return its output and exit status. On Windows, use it instead of Shell for PowerShell syntax: scripts, pipelines and variables.
Prefer the dedicated tools first: fs_list / fs_read to read files, grep / glob / file_outline to search and inspect code. Use PowerShell only when they cannot complete the task.
${POWERSHELL_SYNTAX_NOTE} Every call is a fresh process, so cd, variables and environment changes do not carry over to the next call.
Stdout and stderr are merged in the order they arrive, which can differ from the order they were written, and decoded with the system code page, so characters outside it can show as '?'. Output returned to you is limited to 30720 bytes, plus a short notice or status line: beyond that only the tail is kept, so narrow large output in the script itself.
The exit status is that of the last native command that ran, or 1 if the last statement failed.
Avoid destructive commands and prefer deterministic, non-interactive ones: stdin is closed, so a prompt gets no answer. Do not start servers or watchers, and set timeoutSeconds when a command may not exit. Do not use it to delete files or write outside your workspace: use fs_delete and fs_write for those, because they follow the workspace and trash rules that PowerShell bypasses.
The script can be at most ${POWERSHELL_SCRIPT_MAX_CHARS} characters.`,
      inputSchema: z.strictObject({
        script: z.string().describe("PowerShell script to run."),
        cwd: z
          .string()
          .optional()
          .describe(
            "Working directory. Absolute, or relative to your workspace. Defaults to your workspace root.",
          ),
        timeoutSeconds: z
          .number()
          .min(1)
          .max(SHELL_TIMEOUT_MAX_SECONDS)
          .optional()
          .describe(
            "Timeout in seconds, 1 to 86400, before killing the script. Omit it to wait until the script exits.",
          ),
        purpose: shellPurposeSchema,
      }),
      execute: async ({ script, cwd, timeoutSeconds, purpose }, { toolCallId, abortSignal }) => {
        const target = resolveUserPath(cwd ?? ".", workspace);
        return runWithToolUpdates(
          sendUpdate,
          {
            toolCallId,
            title: formatPowerShellTitle({ script, purpose }),
            kind: "execute",
            rawInput: { script, cwd: toPosixPath(target), timeoutSeconds, purpose },
          },
          async () => {
            const result = await runCommand({
              command: executable ?? resolvePowerShellExecutable(),
              args: buildPowerShellArgs(script),
              cwd: target,
              env: {},
              outputByteLimit: SHELL_OUTPUT_BYTE_LIMIT,
              timeoutSeconds,
              signal: abortSignal,
            });
            return formatShellResultForModel(result, POWERSHELL_OUTPUT_TRUNCATED_NOTICE);
          },
        );
      },
    }),
  };
}
