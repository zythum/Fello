import {
  appendFile,
  cp,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "fs/promises";
import { dirname, join, resolve } from "path";
import { ASSISTANTS_DIR } from "../assistant/config";
import { FELLO_DIR } from "./storage/constant";
import { isInsidePath } from "../shared/node/path-utils";
import {
  FS_DEFAULT_MAX_TEXT_BYTES,
  type FilesystemModule,
  type FsEntryType,
  type FsStat,
} from "../shared/filesystem";

// ── Write protection ─────────────────────────────────────────────────

/**
 * Directories that belong to the assistant runtime itself. Every per-assistant data
 * directory sits under `ASSISTANTS_DIR`; the legacy single-assistant directories stay
 * protected until the old data is removed.
 */
export function assistantProtectedRoots(): readonly string[] {
  return [
    // All per-assistant runtime data (config.json, session/, chat/, memory/, workers/, reminders/).
    ASSISTANTS_DIR,
    // Legacy single-assistant directories.
    join(FELLO_DIR, "assistant", "agent"),
    join(FELLO_DIR, "assistant", "session"),
    join(FELLO_DIR, "assistant", "diary"),
  ];
}

/** macOS and Windows volumes are case-insensitive by default, so `Assistants` is `assistants`. */
const CASE_INSENSITIVE = process.platform === "darwin" || process.platform === "win32";

/**
 * The form two paths are compared in. `resolve` folds `..` and relative input, so a path
 * cannot dodge a protected root by how it is written. Symlinks are not followed.
 */
function comparable(path: string): string {
  const resolved = resolve(path);
  return CASE_INSENSITIVE ? resolved.toLowerCase() : resolved;
}

// ── Types ────────────────────────────────────────────────────────────

export type FilesystemModuleDeps = {
  /**
   * Directories no write, edit, move or delete may touch (the assistant runtime data).
   * Required on purpose: a missing value fails to compile instead of silently turning the
   * protection off.
   */
  protectedRoots: readonly string[];
  /**
   * Moves a path to the operating system's trash. Absent on headless servers, where `remove`
   * deletes permanently.
   */
  trashItem?: (path: string) => Promise<void>;
};

// ── Factory ──────────────────────────────────────────────────────────

export function createFilesystemModule(deps: FilesystemModuleDeps): FilesystemModule {
  const { trashItem } = deps;
  const roots = deps.protectedRoots.map((root) => ({ root, key: comparable(root) }));

  /**
   * Rejects writes into the protected directories. Reads are unrestricted: the assistant may
   * inspect anything, but its bookkeeping is system-owned.
   */
  function assertWritable(path: string): void {
    const key = comparable(path);
    const hit = roots.find((entry) => isInsidePath(key, entry.key));
    if (hit) {
      throw new Error(
        `Refusing to modify ${path}: it belongs to the assistant runtime (${hit.root}).`,
      );
    }
  }

  /** Moving or deleting must not carry a protected directory away inside its parent either. */
  function assertMutable(path: string, verb: "move" | "delete"): void {
    assertWritable(path);
    const key = comparable(path);
    const hit = roots.find((entry) => isInsidePath(entry.key, key));
    if (hit) {
      throw new Error(
        `Refusing to ${verb} ${path}: it contains the assistant runtime directory (${hit.root}).`,
      );
    }
  }

  async function statPath(path: string): Promise<FsStat> {
    const link = await lstat(path);
    const isSymlink = link.isSymbolicLink();
    // A symlink reports its target. A dangling one has none, so it is described as the link.
    const info = isSymlink
      ? await stat(path).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return null;
          throw error;
        })
      : link;
    if (!info)
      return { size: 0, isFile: false, isDirectory: false, mtimeMs: link.mtimeMs, isSymlink };
    return {
      size: info.size,
      isFile: info.isFile(),
      isDirectory: info.isDirectory(),
      mtimeMs: info.mtimeMs,
      isSymlink,
    };
  }

  /** Reads a whole text file after the checks every reader and editor shares. */
  async function readWholeFile(path: string, options: { rejectBinary?: boolean }): Promise<string> {
    const info = await stat(path);
    if (!info.isFile()) throw new Error(`Not a file: ${path}`);
    if (info.size > FS_DEFAULT_MAX_TEXT_BYTES)
      throw new Error(
        `File is ${info.size} bytes, over the ${FS_DEFAULT_MAX_TEXT_BYTES}-byte limit.`,
      );
    const content = await readFile(path, "utf8");
    if (options.rejectBinary && content.includes("\u0000")) throw new Error(`Binary file: ${path}`);
    return content;
  }

  return {
    assertWritable,
    stat: statPath,

    async list({ path, limit }) {
      const entries = await readdir(path, { withFileTypes: true });
      const sorted = entries
        .map((entry) => ({
          name: entry.name,
          type: (entry.isDirectory() ? "dir" : entry.isFile() ? "file" : "other") as FsEntryType,
        }))
        .sort((a, b) =>
          a.type === b.type ? a.name.localeCompare(b.name) : a.type === "dir" ? -1 : 1,
        );
      const kept = limit === undefined ? sorted : sorted.slice(0, limit);
      return { entries: kept, truncated: kept.length < sorted.length };
    },

    async readText({ path, line, limit, rejectBinary }) {
      const content = await readWholeFile(path, { rejectBinary });
      const lines = content.split("\n");
      const from = Math.max(1, line ?? 1);
      if (line === undefined && limit === undefined)
        return { content, fromLine: 1, toLine: lines.length, totalLines: lines.length };
      // Past the end is an empty read, not an error: the caller decides whether it matters.
      if (from > lines.length)
        return { content: "", fromLine: from, toLine: from - 1, totalLines: lines.length };
      const slice = lines.slice(from - 1, limit === undefined ? undefined : from - 1 + limit);
      return {
        content: slice.join("\n"),
        fromLine: from,
        toLine: from + slice.length - 1,
        totalLines: lines.length,
      };
    },

    async writeText({ path, content, mode, createParents, capturePrevious }) {
      assertWritable(path);
      const append = mode === "append";
      let previous: string | null = null;
      if (capturePrevious !== undefined) {
        const existing = await lstat(path).catch(() => null);
        if (existing?.isFile() === true && existing.size <= capturePrevious)
          previous = await readFile(path, "utf8");
      }
      if (createParents) await mkdir(dirname(path), { recursive: true });
      if (append) await appendFile(path, content, "utf8");
      else await writeFile(path, content, "utf8");
      return { bytes: Buffer.byteLength(content, "utf8"), previous };
    },

    async editText({ path, oldText, newText, replaceAll }) {
      if (oldText.length === 0) throw new Error("oldText must not be empty.");
      assertWritable(path);
      const current = await readWholeFile(path, { rejectBinary: true });
      let matches = 0;
      for (
        let index = current.indexOf(oldText);
        index >= 0;
        index = current.indexOf(oldText, index + oldText.length)
      )
        matches += 1;
      if (matches === 0) return { ok: false, reason: "not_found" };
      if (matches > 1 && replaceAll !== true) return { ok: false, reason: "ambiguous", matches };
      // split/join rather than replace(): a string replacement would interpret dollar
      // patterns (dollar-ampersand, dollar-quote, dollar-backtick) inside newText.
      const updated = current.split(oldText).join(newText);
      await writeFile(path, updated, "utf8");
      return { ok: true, matches, replacedAll: replaceAll === true, previous: current, updated };
    },

    async move({ from, to, force }) {
      assertMutable(from, "move");
      assertMutable(to, "move");
      const info = await stat(from);
      if (from === to) return;
      const existing = await lstat(to).catch(() => null);
      if (existing && !force)
        throw new Error(`Destination already exists: ${to}. Pass force: true to overwrite it.`);
      await mkdir(dirname(to), { recursive: true });
      try {
        await rename(from, to);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
        // Different volume: copy first, then remove the source.
        if (info.isDirectory()) await cp(from, to, { recursive: true });
        else await cp(from, to);
        await rm(from, { recursive: info.isDirectory(), force: true });
      }
    },

    async remove(path) {
      assertMutable(path, "delete");
      const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      if (!info) throw new Error(`No such file or directory: ${path}`);
      if (trashItem) {
        try {
          await trashItem(path);
        } catch (error) {
          throw new Error(
            `Could not move ${path} to the system trash: ${
              error instanceof Error ? error.message : String(error)
            }. Nothing was deleted.`,
          );
        }
        return { method: "trash" };
      }
      await rm(path, { recursive: info.isDirectory(), force: false });
      return { method: "permanent" };
    },
  };
}
