import type { FileSource } from "../../shared/file-source";
import { request } from "../backend";

/** Absolute path for reveal / open-in-editor, regardless of the source. */
export async function getFileAbsolutePath(source: FileSource, path: string): Promise<string> {
  if (source.source === "project") {
    return request.getSystemFilePath({
      projectId: source.projectId,
      path,
      isAbsolute: true,
    });
  }
  return request.getShareFileSystemPath({ sessionId: source.sessionId, sharePath: path });
}

/** Path shown by “copy relative path”: project-relative for projects, share-relative for shares. */
export async function getFileRelativePath(source: FileSource, path: string): Promise<string> {
  if (source.source === "project") {
    return request.getSystemFilePath({
      projectId: source.projectId,
      path,
      isAbsolute: false,
    });
  }
  return path;
}
