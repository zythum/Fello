import { spawn } from "child_process";
import { statSync } from "fs";
import { tool } from "ai";
import { z } from "zod";
import { resolveUserPath, toPosixPath } from "../shared/node/path-utils";
import { reapProcessGroup, terminateProcess } from "../shared/node/process-tree";
import {
  SHELL_TIMEOUT_MAX_SECONDS,
  shellCommandSchema,
  shellLaunchDescription,
  shellTimeoutMs,
} from "../shared/node/shell-launch";
import { formatShellTitle, shellPurposeSchema } from "../shared/node/shell-title";
import {
  getTerminalOutputEncoding,
  type TerminalOutputEncoding,
} from "../shared/node/terminal-encoding";
import { runWithToolUpdates, type ToolUpdateSender } from "./tool-updates";

/**
 * Output retained for the run, and the most the model receives. Same default and same rule as
 * the ACP Shell tool: only the tail is kept, so the head is dropped when the limit is exceeded.
 */
export const SHELL_OUTPUT_BYTE_LIMIT = 30 * 1024;
/** Upper bound for a caller-chosen retention limit. Matches the largest file `fs_read` accepts. */
const SHELL_OUTPUT_RETENTION_MAX_BYTES = 4 * 1024 * 1024;

const SHELL_OUTPUT_TRUNCATED_NOTICE =
  "[Shell output: earlier output exceeded the output limit and was dropped, only the tail is shown. Narrow the command (e.g. add flags like -n or --no-pager) to see the part you need.]\n";

export type ShellToolDeps = {
  workspace: string;
  sendUpdate: ToolUpdateSender;
};

export type ShellRunOptions = {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  outputByteLimit: number;
  timeoutSeconds?: number;
  signal?: AbortSignal;
  /** How the output bytes are decoded. Defaults to the console encoding of this system. */
  outputEncoding?: TerminalOutputEncoding;
  /**
   * Starts the command through the system shell (`sh`, or `cmd.exe` on Windows), with `command`
   * as the whole command line. Off by default: the PowerShell tool starts its executable
   * directly, with `args`.
   */
  shell?: boolean;
};

/** Time a command gets to end on SIGTERM before it is killed with SIGKILL. */
const KILL_GRACE_MS = 3000;

/**
 * Time to wait for the output pipes to close after the command has exited. They close at once
 * unless the command left a background job that still holds them (`server &`). That job is
 * stopped, and the call returns without waiting for it.
 */
const EXIT_GRACE_MS = 500;

/** Time what a finished command left running gets to end on SIGTERM before SIGKILL. */
const KILL_REAP_GRACE_MS = 1000;

export type ShellRunResult = {
  output: string;
  headDropped: boolean;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
};

/** Index of the first byte that starts a character at or after `from`. Skips UTF-8 continuation bytes (0b10xxxxxx). */
function startOfCharacter(buffer: Buffer, from: number): number {
  let index = from;
  while (index < buffer.length && (buffer[index] & 0xc0) === 0x80) index += 1;
  return index;
}

/** Keeps the last `byteLimit` bytes, cutting on a character boundary. */
function tailBytes(buffer: Buffer, byteLimit: number): Buffer {
  if (buffer.length <= byteLimit) return buffer;
  return buffer.subarray(startOfCharacter(buffer, buffer.length - byteLimit));
}

/**
 * Retains only the last `limit` bytes of combined output. Chunks are kept as a list and whole
 * chunks are dropped from the head, so a large output is never copied again on each write.
 */
class TailBuffer {
  private chunks: Buffer[] = [];
  private size = 0;
  headDropped = false;

  constructor(
    private readonly limit: number,
    private readonly encoding: TerminalOutputEncoding,
  ) {}

  push(chunk: Buffer): void {
    this.chunks.push(chunk);
    this.size += chunk.length;
    if (this.size > this.limit) this.trim();
  }

  private trim(): void {
    this.headDropped = true;
    let excess = this.size - this.limit;
    while (excess > 0) {
      const head = this.chunks[0];
      if (head.length <= excess) {
        this.chunks.shift();
        this.size -= head.length;
        excess -= head.length;
      } else {
        this.chunks[0] = head.subarray(excess);
        this.size -= excess;
        excess = 0;
      }
    }
    // The retained text must not start in the middle of a character. Only UTF-8 can be aligned
    // this way; a GBK text that starts on a trail byte may begin with one garbled character.
    while (this.encoding === "utf-8" && this.chunks.length > 0) {
      const head = this.chunks[0];
      const start = startOfCharacter(head, 0);
      if (start < head.length) {
        this.chunks[0] = head.subarray(start);
        this.size -= start;
        break;
      }
      this.chunks.shift();
      this.size -= head.length;
    }
  }

  text(): string {
    const bytes = Buffer.concat(this.chunks);
    if (this.encoding === "utf-8") return bytes.toString("utf8");
    return new TextDecoder(this.encoding, { fatal: false }).decode(bytes);
  }
}

/**
 * Why `cwd` cannot be used, or null when it can. Without this check Node reports a missing
 * directory as `spawn /bin/sh ENOENT`, which reads as if the shell were missing.
 */
function cwdProblem(cwd: string): string | null {
  try {
    return statSync(cwd).isDirectory() ? null : `cwd is not a directory: ${cwd}`;
  } catch {
    return `cwd does not exist: ${cwd}`;
  }
}

export function runCommand(options: ShellRunOptions): Promise<ShellRunResult> {
  return new Promise((resolvePromise, reject) => {
    const problem = cwdProblem(options.cwd);
    if (problem) {
      reject(new Error(problem));
      return;
    }
    // On POSIX a shell runs the command as its child, so the shell leads its own process group
    // and the whole group is signaled to stop it. Passing one string, which is what Node builds
    // from command and args anyway, avoids Node's warning about args together with a shell.
    const group = options.shell === true && process.platform !== "win32";
    const spawnOptions = {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      stdio: ["ignore", "pipe", "pipe"] as ["ignore", "pipe", "pipe"],
      windowsHide: true,
    };
    const child = options.shell
      ? spawn([options.command, ...options.args].join(" "), {
          ...spawnOptions,
          shell: true,
          detached: group,
        })
      : spawn(options.command, options.args, spawnOptions);
    const tail = new TailBuffer(
      options.outputByteLimit,
      options.outputEncoding ?? getTerminalOutputEncoding(),
    );
    let timedOut = false;
    let settled = false;

    const onData = (chunk: Buffer) => tail.push(chunk);
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);

    const timer =
      options.timeoutSeconds !== undefined
        ? setTimeout(() => {
            timedOut = true;
            stop();
          }, shellTimeoutMs(options.timeoutSeconds))
        : null;
    // SIGTERM first. A command that ignores it, or a child that keeps the output pipes open, would
    // leave the call waiting for ever, so SIGKILL follows after a short grace period.
    let killTimer: NodeJS.Timeout | null = null;
    const stop = () => {
      terminateProcess(child, "SIGTERM", { group });
      killTimer ??= setTimeout(() => terminateProcess(child, "SIGKILL", { group }), KILL_GRACE_MS);
    };
    const onAbort = () => stop();
    if (options.signal?.aborted) onAbort();
    options.signal?.addEventListener("abort", onAbort, { once: true });

    let exitTimer: NodeJS.Timeout | null = null;
    const finish = () => {
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      if (exitTimer) clearTimeout(exitTimer);
      options.signal?.removeEventListener("abort", onAbort);
    };

    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      finish();
      reject(error);
    });
    const settle = (exitCode: number | null, signal: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      finish();
      resolvePromise({
        output: tail.text(),
        headDropped: tail.headDropped,
        exitCode,
        signal,
        timedOut,
      });
    };
    child.once("close", settle);
    // `close` waits for every holder of the output pipes, so a background job would keep the call
    // open. After `exit`, what the command left running is stopped, and the call stops waiting
    // once the pipes had a moment to drain.
    child.once("exit", (exitCode, signal) => {
      if (group && child.pid !== undefined) reapProcessGroup(child.pid, KILL_REAP_GRACE_MS);
      exitTimer = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        settle(exitCode, signal);
      }, EXIT_GRACE_MS);
    });
  });
}

/** Removes ANSI color and control sequences, so neither the model nor the chat shows them. */
const ANSI_SEQUENCE =
  // CSI (colors, cursor moves), OSC (titles, hyperlinks), and two-character escapes.
  // oxlint-disable-next-line no-control-regex
  /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;

function stripAnsi(text: string): string {
  return text.replace(ANSI_SEQUENCE, "");
}

/**
 * Adds a short status line when the command did not finish cleanly, as the ACP tool does. The
 * output is stripped of color codes, then capped to the model budget, because the retention
 * limit may be set higher. The chat bubble shows this same string, so it gets the same clean text.
 */
export function formatShellResultForModel(
  result: ShellRunResult,
  truncatedNotice: string = SHELL_OUTPUT_TRUNCATED_NOTICE,
): string {
  const notes: string[] = [];
  if (result.timedOut) notes.push("timed out and was killed");
  if (result.exitCode !== null && result.exitCode !== 0)
    notes.push(`exited with code ${result.exitCode}`);
  if (result.signal) notes.push(`killed by signal ${result.signal}`);

  // NUL bytes come from binary output and would end up in the chat and in the saved text.
  const full = Buffer.from(stripAnsi(result.output).replaceAll("\0", ""), "utf8");
  const kept = tailBytes(full, SHELL_OUTPUT_BYTE_LIMIT);
  const truncated = result.headDropped || kept.length < full.length;
  const text = kept.toString("utf8");
  const body = truncated ? truncatedNotice + text : text;
  if (notes.length === 0) return body;
  const status = `[command ${notes.join("; ")}]`;
  return body === "" ? status : `${body}\n${status}`;
}

/**
 * What the model reads about the Shell tool: how the command is started, when to use other tools,
 * and the limits, so the model does not have to find them out by failing.
 */
export function shellToolDescription(platform: NodeJS.Platform = process.platform): string {
  return `Run one command and return its output and exit status. ${shellLaunchDescription(platform)}
Prefer the dedicated tools: fs_list / fs_read / fs_edit / fs_write to work with files, grep / glob / file_outline to search and inspect code. Use Shell for what they cannot do, such as git, build tools, package managers and test runners.
Do not use it to delete files or write outside your workspace: use fs_delete and fs_write, because they follow the workspace and trash rules that Shell bypasses. Avoid other destructive commands.
Every call is a new process, so cd and environment changes do not carry over: pass \`cwd\` (default: your workspace root) instead of cd. Shell profiles and aliases are not loaded. stdin is closed, so use non-interactive flags.
You can send several independent Shell calls in the same step; run dependent commands one after another, or chain them in one command.
Without \`timeoutSeconds\` the call waits until the command exits, so set it for anything that might hang. Do not start servers or watchers: when the command exits, anything it left running in the background is stopped.
Stdout and stderr are merged in the order they arrive, which can differ from the order they were written. A non-zero exit, a timeout or a signal is added as a \`[command ...]\` line. Output returned to you is limited to 30720 bytes, plus a short notice or status line: beyond that only the tail is kept, so narrow large output with flags such as -n or --no-pager, or filter it before it reaches you.`;
}

/** Creates the assistant's Shell tool. Parameters match the ACP Shell tool in docs/builtin-tools.md. */
export function createShellTool({ workspace, sendUpdate }: ShellToolDeps) {
  return {
    Shell: tool({
      description: shellToolDescription(),
      inputSchema: z.strictObject({
        command: shellCommandSchema,
        cwd: z
          .string()
          .optional()
          .describe(
            "Working directory. Absolute, or relative to your workspace. Defaults to your workspace root.",
          ),
        env: z
          .record(z.string(), z.string())
          .optional()
          .describe("Environment variables added to the inherited environment."),
        outputByteLimit: z
          .number()
          .int()
          .positive()
          .max(SHELL_OUTPUT_RETENTION_MAX_BYTES)
          .optional()
          .describe(
            "Output retention limit in bytes, at most 4194304. Defaults to 30720, which is also the limit on the output returned to you.",
          ),
        timeoutSeconds: z
          .number()
          .min(1)
          .max(SHELL_TIMEOUT_MAX_SECONDS)
          .optional()
          .describe(
            "Timeout in seconds, 1 to 86400, before killing the command. Omit it to wait until the command exits.",
          ),
        purpose: shellPurposeSchema,
      }),
      execute: async (
        { command, cwd, env, outputByteLimit, timeoutSeconds, purpose },
        { toolCallId, abortSignal },
      ) => {
        const target = resolveUserPath(cwd ?? ".", workspace);
        return runWithToolUpdates(
          sendUpdate,
          {
            toolCallId,
            title: formatShellTitle({ command, purpose }),
            kind: "execute",
            rawInput: {
              command,
              cwd: toPosixPath(target),
              env,
              outputByteLimit,
              timeoutSeconds,
              purpose,
            },
          },
          async () => {
            const result = await runCommand({
              command,
              args: [],
              cwd: target,
              env: env ?? {},
              outputByteLimit: outputByteLimit ?? SHELL_OUTPUT_BYTE_LIMIT,
              timeoutSeconds,
              signal: abortSignal,
              shell: true,
            });
            return formatShellResultForModel(result);
          },
        );
      },
    }),
  };
}
