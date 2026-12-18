import { lstat, readdir, rmdir, unlink } from "fs/promises";
import { join } from "path";
import { TEMP_MAX_AGE_MS, TEMP_MAX_BYTES } from "../shared/node/temp-dir";

const SWEEP_INTERVAL_MS = 60 * 60 * 1000;

type FileEntry = { path: string; size: number; mtimeMs: number };
type DirEntry = { path: string; mtimeMs: number };

export type SweepResult = { removedFiles: number; removedBytes: number; removedDirs: number };

/** Collects what is under `dir`. Symbolic links are listed as files and never followed. */
async function walk(dir: string, files: FileEntry[], dirs: DirEntry[]): Promise<void> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const path = join(dir, name);
    try {
      const info = await lstat(path);
      if (info.isDirectory()) {
        dirs.push({ path, mtimeMs: info.mtimeMs });
        await walk(path, files, dirs);
      } else {
        files.push({ path, size: info.size, mtimeMs: info.mtimeMs });
      }
    } catch {
      // Gone or unreadable since the listing: leave it for the next sweep.
    }
  }
}

/**
 * Deletes what is too old, then, if the rest is still above `maxBytes`, the oldest files first.
 * It looks only at modified times and sizes, never at what a file is. Reading a file does not
 * refresh its modified time, so "oldest" means least recently written. Empty directories go
 * when they have not been touched for `maxAgeMs` either, which keeps one that was just created
 * for a writer. An entry that cannot be removed (for example one that is open on Windows) is
 * left for the next sweep. The directory itself stays.
 */
export async function sweepTempDir(options: {
  dir: string;
  maxAgeMs: number;
  maxBytes: number;
  now?: number;
}): Promise<SweepResult> {
  const cutoff = (options.now ?? Date.now()) - options.maxAgeMs;
  const files: FileEntry[] = [];
  const dirs: DirEntry[] = [];
  await walk(options.dir, files, dirs);

  const result: SweepResult = { removedFiles: 0, removedBytes: 0, removedDirs: 0 };
  const remove = async (file: FileEntry): Promise<boolean> => {
    try {
      await unlink(file.path);
    } catch {
      return false;
    }
    result.removedFiles += 1;
    result.removedBytes += file.size;
    return true;
  };

  const kept: FileEntry[] = [];
  for (const file of files) {
    if (file.mtimeMs < cutoff && (await remove(file))) continue;
    kept.push(file);
  }

  let total = kept.reduce((sum, file) => sum + file.size, 0);
  if (total > options.maxBytes) {
    for (const file of kept.sort((a, b) => a.mtimeMs - b.mtimeMs)) {
      if (total <= options.maxBytes) break;
      if (await remove(file)) total -= file.size;
    }
  }

  // Deepest first, so a directory is empty by the time its parent is looked at. `rmdir` refuses
  // a directory that still has something in it.
  for (const entry of dirs.sort((a, b) => b.path.length - a.path.length)) {
    if (entry.mtimeMs >= cutoff) continue;
    try {
      await rmdir(entry.path);
      result.removedDirs += 1;
    } catch {
      // Not empty, or in use.
    }
  }
  return result;
}

/**
 * Sweeps once now, without waiting for it, then every hour. Quitting does not sweep, so what
 * a crash or a quit leaves behind goes at the next start. Returns a function that stops the timer.
 */
export function startTempCleaner(dir: string): () => void {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const result = await sweepTempDir({
        dir,
        maxAgeMs: TEMP_MAX_AGE_MS,
        maxBytes: TEMP_MAX_BYTES,
      });
      if (result.removedFiles > 0 || result.removedDirs > 0) {
        console.info(
          `[temp] Removed ${result.removedFiles} file(s) (${result.removedBytes} bytes) and ${result.removedDirs} folder(s) from ${dir}`,
        );
      }
    } catch (error) {
      console.warn("[temp] Sweep failed:", error instanceof Error ? error.message : error);
    } finally {
      running = false;
    }
  };
  void run();
  const timer = setInterval(() => void run(), SWEEP_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
