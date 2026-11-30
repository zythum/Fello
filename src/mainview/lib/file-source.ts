import type { FileSource } from "../../shared/file-source";
import { resolveFileUrl } from "./file-url";

/**
 * Encode each path segment while keeping the hierarchy readable.
 *
 * `projectId` / `sessionId` are encoded too: a session id can contain `:`, and
 * parseFileRoute decodes each id before looking it up.
 */
function encodePath(path: string): string {
  return path
    .split("/")
    .filter((segment) => segment.length > 0)
    .map(encodeURIComponent)
    .join("/");
}

export function fileSourcePathname(source: FileSource, path: string): string {
  const encodedPath = encodePath(path);
  if (source.source === "project") {
    return `/project/${encodeURIComponent(source.projectId)}/${encodedPath}`;
  }
  return `/share/${encodeURIComponent(source.projectId)}/${encodeURIComponent(
    source.sessionId,
  )}/${encodedPath}`;
}

/** Resolve a file source + relative path into the URL used by fetch/img/iframe/media. */
export function fileSourceUrl(source: FileSource, path: string, suffix = ""): string {
  return resolveFileUrl(`${fileSourcePathname(source, path)}${suffix}`);
}
