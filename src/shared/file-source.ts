/**
 * Where a previewable file lives.
 *
 * The `share` variant points at a session's `share/` directory, which is outside
 * the project root; both variants are served by the same URL file routes.
 */
export type FileSource =
  | { source: "project"; projectId: string }
  | { source: "share"; projectId: string; sessionId: string };

/** A concrete file to preview: a source plus a path relative to that source's root. */
export type FilePreviewTarget = FileSource & { relativePath: string };

/** Stable key for effects/subscriptions that need to react to source changes. */
export function fileSourceKey(source: FileSource): string {
  return source.source === "project"
    ? `project:${source.projectId}`
    : `share:${source.projectId}:${source.sessionId}`;
}
