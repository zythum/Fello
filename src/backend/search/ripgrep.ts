import { join, isAbsolute, resolve, relative } from "path";
import { fileURLToPath } from "url";
import { fork } from "child_process";
import type {
  RipgrepWorkerRequest,
  RipgrepWorkerResponse,
} from "../../shared/zod/worker-ripgrep-schema";

// ── Child Process Execution ──────────────────────────────────────────

function ripgrepInChild(
  args: string[],
  cwd: string,
  timeout = 30000,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = fork(join(process.scriptsPath, "worker-ripgrep/worker.mjs"), [], { cwd });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`ripgrep timed out (${timeout}ms)`));
    }, timeout);
    child.on("message", (msg: RipgrepWorkerResponse) => {
      clearTimeout(timer);
      if (msg.type === "error") reject(new Error(msg.error));
      else resolve({ code: msg.code, stdout: msg.stdout, stderr: msg.stderr });
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      if (code && code !== 0) reject(new Error(`ripgrep worker exit ${code}`));
    });
    const request: RipgrepWorkerRequest = { args, cwd };
    child.send(request);
  });
}

// ── Path Normalization ───────────────────────────────────────────────

function normalizePath(inputPath: string, cwd?: string): string {
  if (inputPath.startsWith("file://")) {
    return fileURLToPath(inputPath);
  }
  if (isAbsolute(inputPath)) {
    return inputPath;
  }
  return resolve(cwd ?? process.cwd(), inputPath);
}

// ── Result Text ──────────────────────────────────────────────────────

const MAX_REPORTED_ERROR_LINES = 20;

/**
 * ripgrep exits with 1 for "no match" and with 2 when it reported errors: a bad regex or
 * glob, a path that does not exist, or files and directories it could not read. The two
 * kinds cannot be told apart reliably from the text of the messages, so none is classified.
 * The errors are returned next to whatever was found, and an error with no match never
 * reads as a clean "no matches".
 */
export function buildGrepOutput(result: { code: number; stdout: string; stderr: string }): string {
  const { code, stdout, stderr } = result;
  const lines = code === 2 ? stderr.split("\n").filter((line) => line.trim() !== "") : [];
  if (lines.length === 0) return stdout || "";
  const shown = lines.slice(0, MAX_REPORTED_ERROR_LINES);
  if (lines.length > shown.length) shown.push(`… ${lines.length - shown.length} more line(s)`);
  const errors = shown.join("\n");
  return stdout
    ? `${stdout.trimEnd()}\n\n[ripgrep reported errors; some paths may not have been searched]\n${errors}`
    : `ripgrep reported errors and found no matches:\n${errors}`;
}

// ── Search Handler ───────────────────────────────────────────────────

const DEFAULT_MAX_COLUMNS = 1024;

export interface GrepOptions {
  projectDir: string;
  pattern: string;
  path: string;
  ignoreCase?: boolean;
  regex?: boolean;
  type?: string;
  glob?: string;
  context?: number;
  maxResults?: number;
  maxColumns?: number;
  listFiles?: boolean;
  invertMatch?: boolean;
  wordMatch?: boolean;
  timeout?: number;
}

export async function grep(options: GrepOptions): Promise<{ output: string; code: number }> {
  const args: string[] = [];
  args.push("--heading");
  args.push("--line-number");

  if (options.ignoreCase) args.push("-i");
  if (!options.regex) args.push("-F");
  if (options.type) args.push("-t", options.type);
  if (options.glob) args.push("-g", options.glob);
  if (options.context !== undefined) args.push("-C", String(options.context));
  if (options.maxResults !== undefined) args.push("-m", String(options.maxResults));
  // Long lines (e.g. minified bundles) are cut to `maxColumns` bytes by default,
  // so a single match cannot flood the model context. 0 disables the limit.
  const maxColumns = options.maxColumns ?? DEFAULT_MAX_COLUMNS;
  if (maxColumns > 0) args.push("-M", String(maxColumns), "--max-columns-preview");
  if (options.listFiles) args.push("-l");
  if (options.invertMatch) args.push("-v");
  if (options.wordMatch) args.push("-w");

  // `-e` and `--` keep a pattern or path that starts with "-" from being read as an option.
  args.push("-e", options.pattern, "--");

  const filename = normalizePath(options.path, options.projectDir);
  const relativeFilename = relative(options.projectDir, filename);
  if (relativeFilename) {
    args.push((relativeFilename.startsWith("..") ? filename : relativeFilename) || ".");
  }
  const { code, stdout, stderr } = await ripgrepInChild(args, options.projectDir, options.timeout);
  return { output: buildGrepOutput({ code, stdout, stderr }), code };
}
