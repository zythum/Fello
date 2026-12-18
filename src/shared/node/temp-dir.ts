import { mkdir, utimes } from "fs/promises";

/** Files in the temp directory older than this are deleted by the cleaner. */
export const TEMP_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** Above this total size the cleaner deletes the oldest files first. */
export const TEMP_MAX_BYTES = 2 * 1024 * 1024 * 1024;

/**
 * Makes sure the directory exists and counts as freshly used. `mkdir -p` alone does not touch
 * an existing directory, and the cleaner removes empty directories whose modified time is
 * older than the limit, so a long session would lose its directory between two turns. A
 * failure is only logged: the turn still runs, and saving a file reports its own error.
 */
export async function ensureTempDir(dir: string): Promise<void> {
  try {
    await mkdir(dir, { recursive: true });
    const now = new Date();
    await utimes(dir, now, now);
  } catch (error) {
    console.warn(
      `[temp] Could not prepare ${dir}:`,
      error instanceof Error ? error.message : error,
    );
  }
}

/**
 * The part of a system prompt that tells the model where its temporary files go. Built from the
 * cleaner's limits, so the text cannot drift from what the code does.
 */
export function tempDirPrompt(dir: string): string {
  const hours = TEMP_MAX_AGE_MS / (60 * 60 * 1000);
  const gigabytes = TEMP_MAX_BYTES / (1024 * 1024 * 1024);
  return `Temporary files go in ${dir}, not in the system temp directory (the folder already exists). Images and audio that MCP tools return are saved there too. Fello deletes files there after ${hours} hours, and the oldest first when the folder passes ${gigabytes} GB, so copy anything the user wants to keep into the project.`;
}
