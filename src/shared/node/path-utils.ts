import { realpathSync } from "fs";
import { homedir } from "os";
import { isAbsolute, join, relative, resolve, sep } from "path";

/**
 * Converts a path to a POSIX style path (using forward slashes).
 * Useful for normalizing paths before sending them to the frontend or the model.
 */
export function toPosixPath(p: string): string {
  return p.replace(/\\/g, "/");
}

/**
 * Resolves a path a user or the model typed: `~` and `~/...` expand to the home directory,
 * and a relative path resolves against `baseDir`.
 */
export function resolveUserPath(input: string, baseDir: string): string {
  const trimmed = input.trim();
  if (!trimmed) throw new Error("Path is empty.");
  const expanded =
    trimmed === "~"
      ? homedir()
      : trimmed.startsWith("~/")
        ? join(homedir(), trimmed.slice(2))
        : trimmed;
  return isAbsolute(expanded) ? resolve(expanded) : resolve(baseDir, expanded);
}

/**
 * True when `path` is `parent` or lies below it. Both must be absolute and normalized (for
 * example through `resolve`). A parent that already ends with a separator, such as a
 * filesystem root, is handled.
 */
export function isInsidePath(path: string, parent: string): boolean {
  const prefix = parent.endsWith(sep) ? parent : parent + sep;
  return path === parent || path.startsWith(prefix);
}

/** `realpath` 失败（目标不存在等）时退回原值。 */
export function realpathOrSelf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/**
 * 跨平台路径相等比较。
 *
 * - Windows：大小写不敏感，且 `realpath` 能消掉 8.3 短名 / junction 差异；
 * - POSIX：按原样比较，但在两边都存在时先 `realpath`，避免符号链接造成的假不等。
 *
 * 目标可能尚不存在，此时退化为 `resolve` 后的字符串比较。
 */
export function samePath(a: string, b: string): boolean {
  const ra = realpathOrSelf(resolve(a));
  const rb = realpathOrSelf(resolve(b));
  return process.platform === "win32" ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
}

/**
 * Resolves a safe absolute path from a project root and a relative path.
 * Prevents path traversal attacks (e.g. using `../` to access files outside the project).
 * @param cwd The absolute path of the project root directory.
 * @param relativePath The relative path from the project root.
 * @returns The resolved absolute path, or throws an error if the path is outside the project root.
 */
export function resolveSafePath(cwd: string, relativePath: string): string {
  const safeCwd = resolve(cwd);
  const fullPath = resolve(safeCwd, relativePath || "");

  // Use path.relative to accurately determine if the resolved path escapes the base directory
  const rel = relative(safeCwd, fullPath);

  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`Path traversal detected: ${relativePath} is outside of project root ${cwd}`);
  }

  return fullPath;
}
