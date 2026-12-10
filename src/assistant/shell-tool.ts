import { spawn } from "child_process";
import { tool } from "ai";
import { z } from "zod";
import { resolveUserPath, toPosixPath } from "../shared/node/path-utils";
import { formatShellTitle, shellPurposeSchema } from "../shared/node/shell-title";
import { runWithToolUpdates, type ToolUpdateSender } from "./tool-updates";

/**
 * Output retained for the run, and the most the model receives. Same default and same rule as
 * the ACP Shell tool: only the tail is kept, so the head is dropped when the limit is exceeded.
 */
const SHELL_OUTPUT_BYTE_LIMIT = 30 * 1024;
/** Upper bound for a caller-chosen retention limit. Matches the largest file `fs_read` accepts. */
const SHELL_OUTPUT_RETENTION_MAX_BYTES = 4 * 1024 * 1024;

const SHELL_OUTPUT_TRUNCATED_NOTICE =
  "[Shell output: earlier output exceeded the output limit and was dropped, only the tail is shown. Narrow the command (e.g. pipe through head/tail/grep) to see the part you need.]\n";

export type ShellToolDeps = {
  workspace: string;
  sendUpdate: ToolUpdateSender;
};

type ShellRunOptions = {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  outputByteLimit: number;
  timeoutSeconds?: number;
  signal?: AbortSignal;
};

type ShellRunResult = {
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

  constructor(private readonly limit: number) {}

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
    // The retained text must not start in the middle of a character.
    while (this.chunks.length > 0) {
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
    return Buffer.concat(this.chunks).toString("utf8");
  }
}

function runCommand(options: ShellRunOptions): Promise<ShellRunResult> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(options.command, options.args, {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const tail = new TailBuffer(options.outputByteLimit);
    let timedOut = false;
    let settled = false;

    const onData = (chunk: Buffer) => tail.push(chunk);
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);

    const timer =
      options.timeoutSeconds !== undefined
        ? setTimeout(
            () => {
              timedOut = true;
              child.kill("SIGTERM");
            },
            Math.max(1000, Math.floor(options.timeoutSeconds * 1000)),
          )
        : null;
    const onAbort = () => child.kill("SIGTERM");
    if (options.signal?.aborted) onAbort();
    options.signal?.addEventListener("abort", onAbort, { once: true });

    const finish = () => {
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
    };

    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      finish();
      reject(error);
    });
    child.once("close", (exitCode, signal) => {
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
function formatShellResultForModel(result: ShellRunResult): string {
  const notes: string[] = [];
  if (result.timedOut) notes.push("timed out and was killed");
  if (result.exitCode !== null && result.exitCode !== 0)
    notes.push(`exited with code ${result.exitCode}`);
  if (result.signal) notes.push(`killed by signal ${result.signal}`);

  const full = Buffer.from(stripAnsi(result.output), "utf8");
  const kept = tailBytes(full, SHELL_OUTPUT_BYTE_LIMIT);
  const truncated = result.headDropped || kept.length < full.length;
  const text = kept.toString("utf8");
  const body = truncated ? SHELL_OUTPUT_TRUNCATED_NOTICE + text : text;
  if (notes.length === 0) return body;
  return `${body}\n[command ${notes.join("; ")}]`;
}

/** Creates the assistant's Shell tool. Parameters match the ACP Shell tool in docs/builtin-tools.md. */
export function createShellTool({ workspace, sendUpdate }: ShellToolDeps) {
  return {
    Shell: tool({
      description: `Run a terminal command and return its output and exit status (similar to bash/sh execution, without a shell: \`command\` is the executable and \`args\` are its arguments).
Prefer the dedicated tools first: fs_list / fs_read to read files, grep / glob / file_outline to search and inspect code. Use Shell only when they cannot complete the task.
Avoid destructive commands and prefer deterministic, non-interactive commands.
Output returned to you is capped at 30720 bytes: beyond that only the tail is kept and a notice is prepended. When output may be large, narrow it in the command itself (pipe through head/tail/grep, or add flags like --no-pager).`,
      inputSchema: z.strictObject({
        command: z.string().describe("Executable command."),
        args: z.array(z.string()).optional().describe("Command arguments."),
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
            "Output retention limit in bytes, at most 4194304. Defaults to 30720, which is also the cap on the output returned to you.",
          ),
        timeoutSeconds: z
          .number()
          .positive()
          .optional()
          .describe("Timeout before killing the command. Omit it to wait until the command exits."),
        purpose: shellPurposeSchema,
      }),
      execute: async (
        { command, args, cwd, env, outputByteLimit, timeoutSeconds, purpose },
        { toolCallId, abortSignal },
      ) => {
        const target = resolveUserPath(cwd ?? ".", workspace);
        return runWithToolUpdates(
          sendUpdate,
          {
            toolCallId,
            title: formatShellTitle({ command, args, purpose }),
            kind: "execute",
            rawInput: {
              command,
              args,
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
              args: args ?? [],
              cwd: target,
              env: env ?? {},
              outputByteLimit: outputByteLimit ?? SHELL_OUTPUT_BYTE_LIMIT,
              timeoutSeconds,
              signal: abortSignal,
            });
            return formatShellResultForModel(result);
          },
        );
      },
    }),
  };
}
