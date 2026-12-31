import { useMemo } from "react";
import type { SessionInfo } from "../../shared/schema";
import { parseAssistantProjectId } from "../../shared/assistant";
import { useAppStore, type AppState } from "../store";
import { fileSourceUrl } from "./file-source";

/**
 * Markdown image src values that are already URLs (http:, data:, blob:, fello:, …) or
 * protocol-relative. Everything else is treated as a path.
 */
const EXTERNAL_SRC = /^(?:[a-z][a-z\d+.-]*:|\/\/)/i;

function toPosix(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+$/, "");
}

/** Path of `path` inside `root` (both absolute), or null when it is outside. */
function relativeToRoot(root: string, path: string): string | null {
  const base = toPosix(root);
  const target = toPosix(path);
  if (!base) return null;
  // Windows drive paths compare case-insensitively, like the filesystem does.
  const caseInsensitive = /^[a-z]:(?:\/|$)/i.test(base);
  const b = caseInsensitive ? base.toLowerCase() : base;
  const t = caseInsensitive ? target.toLowerCase() : target;
  if (t === b) return "";
  if (!t.startsWith(`${b}/`)) return null;
  return target.slice(base.length + 1);
}

/** Join `src` onto the project-relative directory `dir`, folding `.` / `..`. Null on escape. */
function joinRelative(dir: string, src: string): string | null {
  const parts = dir.split("/").filter(Boolean);
  for (const part of src.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) return null;
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  return parts.join("/");
}

/** Directory the `/project/<projectId>` route serves for a project id. */
function projectRootOf(state: AppState, projectId: string | undefined): string | undefined {
  if (!projectId) return undefined;
  const assistantId = parseAssistantProjectId(projectId);
  if (assistantId !== null) return state.assistantStatuses.get(assistantId)?.workspace;
  return state.projects.find((project) => project.id === projectId)?.cwd;
}

export interface ChatImageSource {
  /** Resolve a markdown image src to a fetchable URL. */
  imageSource?: (src: string) => string;
  /** Processor cache key for streamdown; must change whenever the resolver does. */
  imageSourceKey?: string;
}

/**
 * Markdown image resolver for chat content blocks.
 *
 * Relative paths resolve against the session's cwd (the agent writes them relative to its
 * workspace) and become `/project/<projectId>/<path>`. The project is the real project for a
 * normal session, and the assistant's virtual project for both the assistant and its workers
 * — a worker's cwd is a subdirectory of the assistant workspace, so that prefix is kept.
 * External URLs and anything outside the project root are left untouched.
 */
export function useChatImageSource(session: SessionInfo | undefined): ChatImageSource {
  const projectId = session?.projectId;
  const cwd = session?.cwd;
  const projectRoot = useAppStore((state) => projectRootOf(state, projectId));

  return useMemo(() => {
    if (!projectId || !cwd || !projectRoot) return {};
    // Base directory for relative paths, relative to the route root.
    const dir = relativeToRoot(projectRoot, cwd);
    if (dir === null) return {};
    return {
      imageSource: (src: string) => {
        if (!src) return src;
        // An absolute path already inside the project root needs no base directory.
        const absolute = relativeToRoot(projectRoot, src);
        if (absolute) return fileSourceUrl({ source: "project", projectId }, absolute);
        if (EXTERNAL_SRC.test(src)) return src;
        // A leading slash is project-root relative, the same rule the markdown preview uses.
        const relativePath = joinRelative(src.startsWith("/") ? "" : dir, src);
        if (!relativePath) return src;
        return fileSourceUrl({ source: "project", projectId }, relativePath);
      },
      imageSourceKey: `${projectId}:${projectRoot}:${cwd}`,
    };
  }, [projectId, cwd, projectRoot]);
}
