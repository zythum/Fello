import { z } from "zod";

/**
 * The filesystem module: the one implementation of file access shared by the assistant's
 * fs tools, the ACP client handlers (`fs/read_text_file`, `fs/write_text_file`) and the
 * API agent's EditFile tool.
 *
 * It owns the mechanism and the global write protection (the assistant runtime
 * directories). Everything that depends on the caller stays with the caller: path
 * resolution, what the model sees (truncation, hints), permission prompts, UI updates and
 * scope rules such as "delete only inside the workspace".
 */

export type FsEntryType = "dir" | "file" | "other";

export type FsStat = {
  size: number;
  isFile: boolean;
  isDirectory: boolean;
  /** Last modification time, ms since the epoch. */
  mtimeMs: number;
  /** The path itself is a symbolic link; the other fields describe its target. */
  isSymlink: boolean;
};

export type FsListOptions = {
  path: string;
  /** Keep only the first N entries (directories first). */
  limit?: number;
};

export type FsListResult = {
  entries: { name: string; type: FsEntryType }[];
  truncated: boolean;
};

export type FsReadTextOptions = {
  path: string;
  /** First line to return, 1-based. Default 1. */
  line?: number;
  /** Maximum lines to return. Default: up to the end of the file. */
  limit?: number;
  /** Throw on a file that contains NUL bytes. */
  rejectBinary?: boolean;
};

export type FsReadTextResult = {
  /**
   * The selected lines joined with "\n". The whole file, byte for byte, when no range is
   * given. Empty when `line` is past the end of the file (compare `fromLine` with `totalLines`).
   */
  content: string;
  fromLine: number;
  /** Last returned line, `fromLine - 1` when nothing was returned. */
  toLine: number;
  totalLines: number;
};

export type FsWriteTextOptions = {
  path: string;
  content: string;
  /** overwrite (default) replaces the file; append adds to the end. */
  mode?: "overwrite" | "append";
  /** Create missing parent directories. Default false. */
  createParents?: boolean;
  /**
   * Return the previous content when the target is a regular file of at most this many
   * bytes, so the caller can render a diff. `previous` is null otherwise.
   */
  capturePrevious?: number;
};

export type FsWriteTextResult = {
  bytes: number;
  previous: string | null;
};

export type FsEditTextOptions = {
  path: string;
  oldText: string;
  newText: string;
  replaceAll?: boolean;
};

/**
 * A missing or ambiguous match is an expected outcome, not an I/O failure, so it is a
 * result the caller words for its own audience. I/O and policy failures throw.
 */
export type FsEditTextResult =
  | {
      ok: true;
      matches: number;
      replacedAll: boolean;
      previous: string;
      updated: string;
    }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "ambiguous"; matches: number };

export type FsMoveOptions = {
  from: string;
  to: string;
  /** Replace an existing destination. Default false. */
  force?: boolean;
};

export type FsRemoveResult = { method: "trash" | "permanent" };

export interface FilesystemModule {
  /** Throws when `path` is inside a protected (assistant runtime) directory. */
  assertWritable: (path: string) => void;
  stat: (path: string) => Promise<FsStat>;
  list: (options: FsListOptions) => Promise<FsListResult>;
  readText: (options: FsReadTextOptions) => Promise<FsReadTextResult>;
  writeText: (options: FsWriteTextOptions) => Promise<FsWriteTextResult>;
  editText: (options: FsEditTextOptions) => Promise<FsEditTextResult>;
  move: (options: FsMoveOptions) => Promise<void>;
  /**
   * Moves the path to the system trash when the host can, otherwise deletes it permanently.
   * The caller decides which paths may be removed.
   */
  remove: (path: string) => Promise<FsRemoveResult>;
}

// ── ACP extension: edit_text_file ────────────────────────────────────

/**
 * ACP has no "edit" method, so the in-process API agent asks the client for one through
 * this extension request (ACP reserves the underscore prefix for extensions). External
 * agents never send it.
 */
export const FS_EDIT_TEXT_FILE_METHOD = "_fello/fs/edit_text_file";

export const fsEditTextFileRequestSchema = z.object({
  path: z.string().min(1),
  oldText: z.string().min(1),
  newText: z.string(),
  replaceAll: z.boolean().optional(),
});

export type FsEditTextFileRequest = z.infer<typeof fsEditTextFileRequestSchema>;
export type FsEditTextFileResponse = FsEditTextResult;

/**
 * Size ceiling for the operations that load a whole file into memory (`readText`,
 * `editText`). The module always applies it; callers cannot lift it.
 */
export const FS_DEFAULT_MAX_TEXT_BYTES = 4 * 1024 * 1024;
