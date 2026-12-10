import { execFile, type ChildProcess } from "child_process";

/**
 * Ends a child process.
 *
 * - Windows: `kill` only reaches the direct child and leaves what it started (for example the
 *   node process behind `npm`, or the program behind `cmd /c`), so `taskkill /t` ends the whole
 *   tree. If `taskkill` fails, it falls back to `kill`.
 * - Elsewhere with `group: true`: signals the whole process group. The child must have been
 *   started with `detached: true`, which makes it the leader of its own group. This reaches what
 *   a shell started, which `kill` on the shell alone would leave running. If signaling the group
 *   fails, it falls back to `kill`.
 */
export function terminateProcess(
  child: ChildProcess,
  signal: NodeJS.Signals = "SIGTERM",
  options: { group?: boolean } = {},
): void {
  if (process.platform === "win32" && child.pid !== undefined) {
    execFile(
      "taskkill",
      ["/pid", String(child.pid), "/t", "/f"],
      { windowsHide: true },
      (error) => {
        if (error) child.kill(signal);
      },
    );
    return;
  }
  if (options.group && process.platform !== "win32" && child.pid !== undefined) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // The group is already gone, or was never created. `kill` below settles which.
    }
  }
  child.kill(signal);
}

/**
 * Sends SIGKILL to a process group after `graceMs`, for what ignored an earlier SIGTERM. Does
 * nothing on Windows, where `taskkill /f` already ends the tree, and nothing when the group has
 * ended by then. The timer does not keep the app alive.
 */
export function killProcessGroupLater(pid: number, graceMs: number): void {
  if (process.platform === "win32") return;
  setTimeout(() => {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // Everything ended on SIGTERM.
    }
  }, graceMs).unref();
}

/**
 * Stops what a command left running in its process group after the command itself has exited,
 * such as a background job started with `&`. The group must have been created with
 * `detached: true`. SIGTERM first, SIGKILL after `graceMs` for what ignores it. Does nothing on
 * Windows, where the parent link needed by `taskkill /t` is gone once the parent has exited, and
 * does nothing when the group is already empty.
 */
export function reapProcessGroup(pid: number, graceMs: number): void {
  if (process.platform === "win32") return;
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    return;
  }
  killProcessGroupLater(pid, graceMs);
}
