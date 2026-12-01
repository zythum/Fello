import { storageOps } from "./storage";
import { serveFile } from "./serve-file";
import type { ServeFileResult } from "./serve-file";
import { readGitHeadFile } from "./project/git-utils";
import { resolveSafePath } from "../shared/node/path-utils";

// ── Route Types ──────────────────────────────────────────────────────

export type FileRoute =
  | { type: "project"; projectId: string; relativePath: string; gitRef?: "HEAD" }
  | { type: "share"; projectId: string; sessionId: string; sharePath: string };

// ── 统一 URL 解析 ────────────────────────────────────────────────────
//
// 支持两种入口，pathname 格式完全一致：
//   Electron: fello://web/<resourceType>/...
//   WebUI:    http://host/<resourceType>/...
//
// 资源类型:
//   /project/<projectId>/<relativePath>
//   /share/<projectId>/<sessionId>/<sharePath>

function decodePath(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function parseFileRoute(url: URL): FileRoute | null {
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length < 2) return null;

  const [resourceType, ...rest] = parts;

  if (resourceType === "project") {
    const [projectIdRaw, ...pathRest] = rest;
    const projectId = decodePath(projectIdRaw ?? "");
    const relativePath = decodePath(pathRest.join("/"));
    if (!projectId || !relativePath) return null;
    // Only HEAD is exposed; it is enough for the compare view and keeps the
    // route from becoming an arbitrary git-object reader.
    const gitRef = url.searchParams.get("git-ref") === "HEAD" ? "HEAD" : undefined;
    return { type: "project", projectId, relativePath, gitRef };
  }

  if (resourceType === "share") {
    const [projectIdRaw, sessionIdRaw, ...pathRest] = rest;
    const projectId = decodePath(projectIdRaw ?? "");
    const sessionId = decodePath(sessionIdRaw ?? "");
    const sharePath = decodePath(pathRest.join("/"));
    if (!projectId || !sessionId || !sharePath) return null;
    return { type: "share", projectId, sessionId, sharePath };
  }

  return null;
}

// ── Route 执行 ───────────────────────────────────────────────────────

export interface ServeRouteOptions {
  /** 请求的 `Range` 头原文，透传给 serveFile（音视频拖动进度条依赖它） */
  range?: string | null;
  /** HEAD 请求：只返回元信息，不写 body。 */
  head?: boolean;
  /** 请求携带的 ETag；命中时返回 304。 */
  ifNoneMatch?: string | null;
  /** Range 请求携带的 If-Range；不匹配时忽略 Range。 */
  ifRange?: string | null;
}

export async function serveRoute(
  route: FileRoute,
  options: ServeRouteOptions = {},
): Promise<ServeFileResult> {
  switch (route.type) {
    case "project": {
      const project = storageOps.getProject(route.projectId);
      if (!project) {
        return {
          status: 404,
          body: "Project Not Found",
          mimeType: "text/plain",
          error: "Project Not Found",
        };
      }
      if (route.gitRef === "HEAD") {
        let targetPath: string;
        try {
          targetPath = resolveSafePath(project.cwd, route.relativePath);
        } catch {
          return {
            status: 403,
            body: "Forbidden: path traversal detected",
            mimeType: "text/plain",
            error: "Path traversal detected",
          };
        }
        const content = await readGitHeadFile(targetPath, "utf8");
        return {
          status: 200,
          body: content,
          mimeType: "text/plain; charset=utf-8",
          headers: { "Cache-Control": "no-store" },
        };
      }
      return serveFile(route.relativePath, project.cwd, options);
    }

    case "share": {
      const shareDir = storageOps.sessionShareDir(route.sessionId);
      if (!shareDir) {
        return {
          status: 404,
          body: "Session Not Found",
          mimeType: "text/plain",
          error: "Session Not Found",
        };
      }
      return serveFile(route.sharePath, shareDir, options);
    }
  }
}
