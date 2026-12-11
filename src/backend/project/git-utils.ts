import { execFile, spawn } from "child_process";
import { dirname, relative } from "path";
import { promisify } from "util";
import { toPosixPath } from "../../shared/node/path-utils";

const execFileAsync = promisify(execFile);

/**
 * Uses `git check-ignore` to determine which project-relative paths (POSIX) are
 * excluded by .gitignore rules (including nested .gitignore and `!` negation).
 * Runs git directly and falls back to an empty set when the directory is not a
 * git repository or git is unavailable, so callers can treat the result as
 * "nothing is ignored".
 */
export async function getGitIgnoredPaths(cwd: string, relPaths: string[]): Promise<Set<string>> {
  if (relPaths.length === 0) return new Set<string>();
  // Feed all candidate paths at once via stdin; git itself resolves nested
  // .gitignore rules and `!` negations. Note: execFile's `input` option does
  // not actually write to the child's stdin, so spawn git and write the
  // NUL-separated list ourselves.
  return new Promise((resolve) => {
    const child = spawn("git", ["check-ignore", "-z", "--stdin"], {
      cwd,
      timeout: 3000,
      // spawn defaults windowsHide to false; without this, every readDir
      // would flash a console window on Windows.
      windowsHide: true,
    });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", () => resolve(new Set<string>()));
    child.on("close", () => {
      const ignored = new Set<string>();
      for (const p of Buffer.concat(chunks).toString("utf8").split("\0")) {
        if (p) ignored.add(toPosixPath(p));
      }
      resolve(ignored);
    });
    // Write may fail if the process already exited (e.g. git missing);
    // ignore that and fall back to the empty set via the 'error' handler.
    try {
      child.stdin.write(relPaths.join("\0") + "\0");
      child.stdin.end();
    } catch {
      resolve(new Set<string>());
    }
  });
}

/**
 * Runs `git status --porcelain -b -z` inside `cwd` and returns the branch plus
 * a map of POSIX-relative paths to their two-letter status codes. Returns null
 * when `cwd` is not inside a git repository or git is unavailable.
 */
export async function getGitStatus(
  cwd: string,
): Promise<{ branch: string; files: Record<string, string> } | null> {
  try {
    // GIT_OPTIONAL_LOCKS=0：git status 默认会顺手刷新 .git/index 的 stat 缓存，
    // 这个写入会被 git 目录 watcher 看到并再触发一次状态刷新；关掉后 status 只读。
    // 用环境变量而不是 --no-optional-locks 选项：该选项 git 2.15 才有，旧版会报
    // unknown option 导致整个 git 状态消失；环境变量在旧版里会被直接忽略。
    const { stdout } = await execFileAsync("git", ["status", "--porcelain", "-b", "-z"], {
      cwd,
      timeout: 2000,
      maxBuffer: 10 * 1024 * 1024,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    });
    const lines = stdout.split("\0").filter(Boolean);
    if (lines.length === 0) return null;
    let branchLine = lines[0];
    let branch = "";
    if (branchLine.startsWith("## ")) {
      branchLine = branchLine.slice(3);
      if (branchLine.startsWith("No commits yet on "))
        branch = branchLine.slice("No commits yet on ".length);
      else if (branchLine.startsWith("HEAD (no branch)")) branch = "HEAD";
      else branch = branchLine.split("...")[0];
    }
    const files: Record<string, string> = {};
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      const status = line.slice(0, 2);
      if (line.length < 4) continue;
      let path = line.slice(3);
      if ((status.includes("R") || status.includes("C")) && i + 1 < lines.length) {
        path = lines[i + 1];
        i++;
      }
      files[toPosixPath(path)] = status;
    }
    return { branch, files };
  } catch {
    return null;
  }
}

/**
 * Resolves the absolute git directory of the repository containing `cwd`.
 * Handles worktrees and submodules (where `.git` is a file) and `cwd` being a
 * subdirectory of the repository. Returns null when `cwd` is not inside a git
 * repository or git is unavailable.
 */
export async function getGitDir(cwd: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "--absolute-git-dir"], {
      cwd,
      timeout: 3000,
    });
    const dir = stdout.trim();
    return dir || null;
  } catch {
    return null;
  }
}

/**
 * Lists the files git considers visible: tracked files plus untracked files that
 * are not excluded by .gitignore. Paths are POSIX and relative to `cwd`.
 * Returns null when `cwd` is not inside a git repository or git is unavailable,
 * so callers can fall back to a plain directory walk.
 */
export async function listNonIgnoredFiles(cwd: string): Promise<string[] | null> {
  try {
    const [{ stdout: listed }, { stdout: deleted }] = await Promise.all([
      execFileAsync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
        cwd,
        timeout: 5000,
        maxBuffer: 64 * 1024 * 1024,
      }),
      execFileAsync("git", ["ls-files", "-z", "--deleted"], {
        cwd,
        timeout: 5000,
        maxBuffer: 8 * 1024 * 1024,
      }),
    ]);

    // Tracked files deleted from the worktree stay in the index; drop them.
    const deletedPaths = new Set(
      deleted
        .split("\0")
        .filter(Boolean)
        .map((path) => toPosixPath(path)),
    );
    const files = new Set<string>();
    for (const path of listed.split("\0")) {
      if (!path) continue;
      const posixPath = toPosixPath(path);
      if (!deletedPaths.has(posixPath)) files.add(posixPath);
    }
    return [...files];
  } catch {
    return null;
  }
}

/**
 * Reads the HEAD version of the file at `targetPath` via `git show`, using the
 * file's directory as the working directory so the relative path resolves the
 * same way as in the repository. Returns an empty string when the file is not
 * tracked or git is unavailable.
 */
export async function readGitHeadFile(targetPath: string, encoding?: string): Promise<string> {
  try {
    const cwd = dirname(targetPath);
    const relPath = relative(cwd, targetPath);
    const { stdout } = await execFileAsync("git", ["show", `HEAD:./${relPath}`], {
      cwd,
      maxBuffer: 10 * 1024 * 1024,
      encoding: (encoding ?? "utf8") as BufferEncoding,
    });
    return stdout;
  } catch {
    return "";
  }
}
