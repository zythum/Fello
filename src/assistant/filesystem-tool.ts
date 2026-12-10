import { resolve } from "path";
import { tool } from "ai";
import { z } from "zod";
import type { ToolCallContent } from "@agentclientprotocol/sdk";
import { FS_DEFAULT_MAX_TEXT_BYTES, type FilesystemModule } from "../shared/filesystem";
import { isInsidePath, resolveUserPath, toPosixPath } from "../shared/node/path-utils";
import { formatPurposeTitle } from "../shared/node/tool-title";
import { filePurposeSchema } from "../shared/zod/tool-purpose-schema";
import { TOOL_OUTPUT_BYTE_BUDGET, keepLinesWithinByteLimit } from "./output-limits";
import { runWithToolUpdates, toolText, type ToolUpdateSender } from "./tool-updates";

const MAX_LIST_ENTRIES = 200;
/** Hard ceiling on the file: anything bigger is refused before it is read into memory. */
const MAX_READ_BYTES = FS_DEFAULT_MAX_TEXT_BYTES;
/** A read without line/limit returns the whole file, so it gets the tighter budget. */
const MAX_READ_FULL_BYTES = 100 * 1024;
/** Byte budget for the text returned in one call, long lines included. */
const MAX_READ_OUTPUT_BYTES = TOOL_OUTPUT_BYTE_BUDGET;
/**
 * Per-line cut: the same 1024 as ripgrep's `-M` default, but counted in characters rather than
 * bytes, so one minified line cannot flood the context.
 */
const MAX_READ_LINE_CHARS = 1024;
const MAX_WRITE_BYTES = 256 * 1024;
const MAX_READ_LINES = 400;
/**
 * A diff is rendered in the chat bubble and persisted with the message, so it gets its own
 * budget: past this size the edit still happens, it just reports text instead of a diff.
 */
const MAX_DIFF_BYTES = 300 * 1024;

export type FilesystemToolDeps = {
  workspace: string;
  sendUpdate: ToolUpdateSender;
  /** Does the file access and owns the write protection; the tools add limits and UI. */
  filesystem: FilesystemModule;
};

/**
 * Deletes are limited to the assistant workspace. On a headless server the deletion is
 * permanent, so anything outside the workspace (or the workspace root itself) must be left
 * to the user instead of being removed by the assistant. The protection of the runtime
 * directories is separate and lives in the filesystem module.
 */
function assertDeletablePath(path: string, workspace: string): void {
  const root = resolve(workspace);
  if (path === root) throw new Error(`Refusing to delete the workspace root: ${path}`);
  if (!isInsidePath(path, root))
    throw new Error(
      `Refusing to delete ${path}: only paths inside the assistant workspace (${root}) can be deleted. Ask the user to delete it.`,
    );
}

/** Cuts one over-long line and leaves a marker, so the model knows the line is partial. */
function capLine(line: string): string {
  if (line.length <= MAX_READ_LINE_CHARS) return line;
  // Never split a surrogate pair: a lone surrogate would reach the model as garbage.
  let cut = line.slice(0, MAX_READ_LINE_CHARS);
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  return `${cut}…[${line.length - cut.length} more chars]`;
}

/** Creates the assistant's filesystem tools. All paths are absolute after resolution. */
export function createFilesystemTools({ workspace, sendUpdate, filesystem }: FilesystemToolDeps) {
  return {
    fs_list: tool({
      description:
        "List one directory. Directories come first. Paths may be absolute or relative to your workspace. Hidden entries are included.",
      inputSchema: z.object({
        path: z.string().optional().describe("Directory to list. Defaults to your workspace root."),
      }),
      execute: async ({ path }, { toolCallId }) =>
        runWithToolUpdates(
          sendUpdate,
          {
            toolCallId,
            title: `List ${path ?? "."}`,
            kind: "read",
            rawInput: { path },
          },
          async () => {
            const target = resolveUserPath(path ?? ".", workspace);
            const { entries, truncated } = await filesystem.list({
              path: target,
              limit: MAX_LIST_ENTRIES,
            });
            return { path: toPosixPath(target), entries, truncated };
          },
          (result) =>
            [
              result.path,
              ...result.entries.map((entry) =>
                entry.type === "dir" ? `${entry.name}/` : entry.name,
              ),
              ...(result.truncated ? [`… more entries not shown (first ${MAX_LIST_ENTRIES})`] : []),
            ].join("\n"),
        ),
    }),

    fs_stat: tool({
      description:
        "Check one path without reading it: whether it exists, its type (file, dir, other), size in bytes and last modified time. Use it to decide how to read a file before fs_read, or to see if a path is already taken before writing or moving. Paths may be absolute or relative to your workspace.",
      inputSchema: z.object({
        path: z.string().describe("File or directory to check."),
      }),
      execute: async ({ path }, { toolCallId }) => {
        const target = resolveUserPath(path, workspace);
        return runWithToolUpdates(
          sendUpdate,
          {
            toolCallId,
            title: `Stat ${target}`,
            kind: "read",
            rawInput: { path: target },
            locations: [{ path: target }],
          },
          async () => {
            // A missing path is a normal answer here, not a failure. ENOTDIR is the same answer
            // for a path below a file (`/some/file/child`).
            const info = await filesystem.stat(target).catch((error: NodeJS.ErrnoException) => {
              if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
              throw error;
            });
            if (!info) return { path: toPosixPath(target), exists: false as const };
            return {
              path: toPosixPath(target),
              exists: true as const,
              type: info.isDirectory ? "dir" : info.isFile ? "file" : "other",
              size: info.size,
              modified: new Date(info.mtimeMs).toISOString(),
              ...(info.isSymlink ? { symlink: true as const } : {}),
            };
          },
        );
      },
    }),

    fs_read: tool({
      description:
        "Read a UTF-8 text file by line. Use line/limit to continue reading a long file. Binary files and files larger than 4 MB are rejected; a read without line/limit is capped at 100 KB and 400 lines, unless force is true (whole file, still capped by a 300 KB output budget). Lines longer than 1024 characters are cut.",
      // strictObject rejects unknown arguments instead of silently dropping them: `offset` (the
      // old parameter name) or `cwd` (an ACP habit) would otherwise turn a paged read into a
      // full read from line 1.
      inputSchema: z.strictObject({
        path: z.string().describe("File to read, absolute or relative to your workspace."),
        line: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("First line to return, 1-based. Default 1."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_READ_LINES)
          .optional()
          .describe(`Maximum lines to return. Default ${MAX_READ_LINES}.`),
        force: z
          .boolean()
          .optional()
          .describe(
            "Bypass the 100 KB / 400-line limits on a full read and return the whole file, up to a 300 KB output budget. Only use when you genuinely need the whole file.",
          ),
        purpose: filePurposeSchema,
      }),
      execute: async ({ path, line, limit, force, purpose }, { toolCallId }) => {
        const target = resolveUserPath(path, workspace);
        // Same title shape as the ACP ReadFile tool: absolute path, then the line range.
        let title = `Read ${target}`;
        if (line || limit) {
          title += `:${line ?? 0}`;
          if (limit) title += `:${(line ?? 0) + limit}`;
        }
        return runWithToolUpdates(
          sendUpdate,
          {
            toolCallId,
            title: formatPurposeTitle("Read", purpose, title),
            kind: "read",
            rawInput: { path: target, line, limit, force, purpose },
            locations: [{ path: target, line }],
          },
          async () => {
            const info = await filesystem.stat(target);
            if (!info.isFile) throw new Error(`Not a file: ${target}`);
            if (info.size > MAX_READ_BYTES)
              throw new Error(
                `File is ${info.size} bytes, over the ${MAX_READ_BYTES}-byte limit. Use grep or file_outline to locate the part you need.`,
              );
            // Same rule as the ACP ReadFile tool: a whole-file read has the tighter budget,
            // while line/limit reads may use the full output budget. force only lifts this
            // gate; MAX_READ_BYTES and the 300 KB output budget still apply.
            if (
              !force &&
              line === undefined &&
              limit === undefined &&
              info.size > MAX_READ_FULL_BYTES
            )
              throw new Error(
                `File is ${(info.size / 1024).toFixed(1)}KB, over the ${MAX_READ_FULL_BYTES / 1024}KB limit for a full read. Pass line/limit to read specific lines, use grep or file_outline to locate the part you need, or set force=true if you need the whole file.`,
              );
            // force means "I need the whole file", so it also drops the default line count;
            // the 300 KB output budget is what actually bounds the result.
            const read = await filesystem.readText({
              path: target,
              line,
              limit: limit ?? (force ? undefined : MAX_READ_LINES),
              rejectBinary: true,
            });
            if (read.fromLine > read.totalLines)
              throw new Error(
                `Line ${read.fromLine} is past the end of ${target}, which has ${read.totalLines} line(s).`,
              );
            const slice = read.content.split("\n").map(capLine);
            const kept = keepLinesWithinByteLimit(slice, MAX_READ_OUTPUT_BYTES);
            return {
              path: toPosixPath(target),
              content: kept.join("\n"),
              fromLine: read.fromLine,
              toLine: read.fromLine + kept.length - 1,
              truncated: read.fromLine - 1 + kept.length < read.totalLines,
            };
          },
          // The file itself stays out of the UI: the call's `locations` link to it.
          (result) =>
            `${result.path} lines ${result.fromLine}-${result.toLine}${result.truncated ? " (more lines available)" : ""}`,
        );
      },
    }),

    fs_write: tool({
      description:
        "Write a UTF-8 text file, creating parent directories. Relative paths resolve to your workspace. Never write into the assistant runtime directories.",
      inputSchema: z.object({
        path: z.string().describe("File to write, absolute or relative to your workspace."),
        content: z.string().describe(`File content. At most ${MAX_WRITE_BYTES} bytes per call.`),
        mode: z
          .enum(["overwrite", "append"])
          .optional()
          .describe("overwrite (default) replaces the file; append adds to the end."),
        purpose: filePurposeSchema,
      }),
      execute: async ({ path, content, mode, purpose }, { toolCallId }) => {
        const target = resolveUserPath(path, workspace);
        // The diff goes to the UI only: it is not part of the result the model receives.
        let diff: ToolCallContent | null = null;
        return runWithToolUpdates(
          sendUpdate,
          {
            toolCallId,
            title: formatPurposeTitle("Write", purpose, `Write ${target}`),
            kind: "edit",
            rawInput: { path: target, mode, purpose },
            locations: [{ path: target }],
          },
          async () => {
            filesystem.assertWritable(target);
            const bytes = Buffer.byteLength(content, "utf8");
            if (bytes > MAX_WRITE_BYTES)
              throw new Error(
                `Content is ${bytes} bytes, over the ${MAX_WRITE_BYTES}-byte limit. Split it across calls.`,
              );
            const append = mode === "append";
            const written = await filesystem.writeText({
              path: target,
              content,
              mode,
              createParents: true,
              capturePrevious: MAX_DIFF_BYTES,
            });
            const { previous } = written;
            if (
              previous !== null &&
              (!append || Buffer.byteLength(previous, "utf8") + bytes <= MAX_DIFF_BYTES)
            ) {
              diff = {
                type: "diff",
                path: toPosixPath(target),
                oldText: previous,
                newText: append ? previous + content : content,
              };
            }
            return { path: toPosixPath(target), bytes, mode: mode ?? "overwrite" };
          },
          (result) => {
            const summary = `Wrote ${result.bytes} bytes to ${result.path}`;
            return diff ? [diff, toolText(summary)] : summary;
          },
        );
      },
    }),

    fs_edit: tool({
      description:
        "Edit an existing UTF-8 text file by replacing exact text (StrReplace style). Prefer it over fs_write when changing part of a file: it leaves the rest untouched and fails instead of writing when the match is missing or ambiguous.",
      inputSchema: z.object({
        path: z.string().describe("File to edit, absolute or relative to your workspace."),
        oldText: z
          .string()
          .min(1)
          .describe("Exact text to replace. Include enough context to make it match once."),
        newText: z.string().describe("Replacement text. Use an empty string to delete the match."),
        replaceAll: z.boolean().optional().describe("Replace every occurrence. Default false."),
        purpose: filePurposeSchema,
      }),
      execute: async ({ path, oldText, newText, replaceAll, purpose }, { toolCallId }) => {
        const target = resolveUserPath(path, workspace);
        // The diff goes to the UI only: it is not part of the result the model receives.
        let diff: ToolCallContent | null = null;
        return runWithToolUpdates(
          sendUpdate,
          {
            toolCallId,
            title: formatPurposeTitle("Edit", purpose, `Edit ${target}`),
            kind: "edit",
            rawInput: { path: target, oldText, newText, replaceAll: replaceAll ?? false, purpose },
            locations: [{ path: target }],
          },
          async () => {
            filesystem.assertWritable(target);
            const info = await filesystem.stat(target);
            if (!info.isFile) throw new Error(`Not a file: ${target}`);
            if (info.size > MAX_READ_BYTES)
              throw new Error(
                `File is ${info.size} bytes, over the ${MAX_READ_BYTES}-byte limit. fs_edit needs the whole file in memory; ask the user how to proceed.`,
              );
            const edit = await filesystem.editText({
              path: target,
              oldText,
              newText,
              replaceAll,
            });
            if (!edit.ok) {
              if (edit.reason === "not_found")
                throw new Error(
                  `oldText was not found in ${toPosixPath(target)}. Read the file with fs_read and copy the exact text, whitespace included.`,
                );
              throw new Error(
                `oldText matches ${edit.matches} places in ${toPosixPath(target)}. Add surrounding context to make it unique, or set replaceAll=true.`,
              );
            }
            if (info.size <= MAX_DIFF_BYTES)
              diff = {
                type: "diff",
                path: toPosixPath(target),
                oldText: edit.previous,
                newText: edit.updated,
              };
            return {
              path: toPosixPath(target),
              matches: edit.matches,
              replacedAll: edit.replacedAll,
            };
          },
          (result) => {
            const summary = `Replaced ${result.matches} occurrence${result.matches === 1 ? "" : "s"} in ${result.path}`;
            return diff ? [diff, toolText(summary)] : summary;
          },
        );
      },
    }),

    fs_move: tool({
      description:
        "Move or rename a file or directory. An existing destination is kept unless force is true. Never move the assistant runtime directories.",
      inputSchema: z.object({
        from: z.string().describe("Source path."),
        to: z.string().describe("Destination path."),
        force: z.boolean().optional().describe("Replace an existing destination. Default false."),
        purpose: filePurposeSchema,
      }),
      execute: async ({ from, to, force, purpose }, { toolCallId }) => {
        const source = resolveUserPath(from, workspace);
        const target = resolveUserPath(to, workspace);
        return runWithToolUpdates(
          sendUpdate,
          {
            toolCallId,
            title: formatPurposeTitle("Move", purpose, `Move ${source}`),
            kind: "edit",
            rawInput: { from: source, to: target, force, purpose },
            locations: [{ path: source }, { path: target }],
          },
          async () => {
            await filesystem.move({ from: source, to: target, force });
            return { from: toPosixPath(source), to: toPosixPath(target) };
          },
          (result) => `Moved to ${result.to}`,
        );
      },
    }),

    fs_delete: tool({
      description:
        "Delete a file or directory inside your workspace. In the desktop app the target moves to the system trash and the user can restore it; on a headless server it is deleted permanently. Paths outside your workspace are refused: ask the user to delete those.",
      inputSchema: z.object({
        path: z
          .string()
          .describe("File or directory to delete, absolute or relative to your workspace."),
        purpose: filePurposeSchema,
      }),
      execute: async ({ path, purpose }, { toolCallId }) => {
        const target = resolveUserPath(path, workspace);
        return runWithToolUpdates(
          sendUpdate,
          {
            toolCallId,
            title: formatPurposeTitle("Delete", purpose, `Delete ${target}`),
            kind: "edit",
            rawInput: { path: target, purpose },
            locations: [{ path: target }],
          },
          async () => {
            // Scope rule of the assistant (inside the workspace only); the module adds the
            // protection of the runtime directories.
            assertDeletablePath(target, workspace);
            const { method } = await filesystem.remove(target);
            return { path: toPosixPath(target), method };
          },
          (result) =>
            result.method === "trash"
              ? `Moved to the system trash: ${result.path}`
              : `Permanently deleted: ${result.path}`,
        );
      },
    }),
  };
}
