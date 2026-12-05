import Fuse from "fuse.js";
import {
  mkdir,
  readdir,
  readFile as fsReadFile,
  rename,
  rm,
  stat,
  writeFile,
  open,
  copyFile,
} from "fs/promises";
import * as mimeTypes from "mime-types";
import { dirname, join, relative, extname, basename, sep } from "path";
import type { BackendContext } from "../types";
import { resolveSafePath, toPosixPath } from "../../shared/node/path-utils";
import { recordSelfWrite } from "../self-write";
import * as git from "./git-utils";

// ── Constants ────────────────────────────────────────────────────────

const SEARCH_MAX_RESULTS = 10;
const SEARCH_RESULT_LIMIT_MAX = 100;
const SEARCH_FUSE_THRESHOLD = 0.4;
const SEARCH_CACHE_TTL_MS = 60_000;

// VCS directories that should never appear in the file tree / search results.
const IGNORE_NAME_SET = new Set([".git", ".svn", ".hg"]);

// Heavy dependency/cache directories that should never be indexed for search,
// even when they are not covered by .gitignore.
const SEARCH_IGNORE_NAME_SET = new Set(["node_modules", "vendor", "__pycache__"]);

// ── Types ────────────────────────────────────────────────────────────

/**
 * Checks whether any segment of a POSIX relative path belongs to one of the
 * given forbidden name sets (VCS dirs, heavy dependency dirs, ...).
 */
function hasForbiddenRelativeSegment(relPath: string, ...nameSets: ReadonlySet<string>[]): boolean {
  for (const name of relPath.split("/")) {
    if (!name || name === ".") continue;
    if (nameSets.some((set) => set.has(name))) return true;
  }
  return false;
}

/**
 * Checks whether any segment of the path relative to `cwd` belongs to one of
 * the given forbidden name sets (VCS dirs, heavy dependency dirs, ...).
 * @param fullPath The absolute path of the file or directory to check.
 * @param cwd The absolute path of the project root directory.
 * @param nameSets The sets of directory names that should be excluded.
 * @returns true if the path contains a forbidden segment, false otherwise.
 */
function hasForbiddenSegment(
  fullPath: string,
  cwd: string,
  ...nameSets: ReadonlySet<string>[]
): boolean {
  if (fullPath === cwd) return false;
  const relPath = relative(cwd, fullPath);
  if (!relPath) return false;
  return hasForbiddenRelativeSegment(toPosixPath(relPath), ...nameSets);
}

/** Clamp the caller-provided result limit while keeping the autocomplete default. */
function resolveSearchLimit(limit?: number): number {
  const value =
    limit !== undefined && Number.isFinite(limit) ? Math.floor(limit) : SEARCH_MAX_RESULTS;
  return Math.min(Math.max(value, 1), SEARCH_RESULT_LIMIT_MAX);
}

// ── Types ────────────────────────────────────────────────────────────

type SearchFileItem = { id: string; filename: string; isFolder: boolean };
/** Fuse 匹配区间使用闭区间，索引对应 POSIX `id`。 */
type SearchFileMatch = Array<[number, number]>;
type SearchFileResult = SearchFileItem & { matches?: SearchFileMatch };
type SearchFileCacheEntry = {
  version: number;
  builtAt: number;
  files: SearchFileItem[];
  fuse: Fuse<SearchFileItem>;
};

export interface FilesystemState {
  markProjectFsDirty: (projectId: string) => void;
  initProjectFsVersion: (projectId: string) => void;
  clearProjectSearchState: (projectId: string) => void;
}

export function createFilesystemState(ctx: BackendContext) {
  const { storage } = ctx;
  const projectFsVersions = new Map<string, number>();
  const searchFileCache = new Map<string, SearchFileCacheEntry>();
  // In-flight index builds, so typing while a cold index is still walking the
  // project does not start a second (or third) full walk.
  const searchIndexBuilds = new Map<string, Promise<SearchFileCacheEntry>>();

  function markProjectFsDirty(projectId: string) {
    const nextVersion = (projectFsVersions.get(projectId) ?? 0) + 1;
    projectFsVersions.set(projectId, nextVersion);
    searchFileCache.delete(projectId);
    searchIndexBuilds.delete(projectId);
  }

  function initProjectFsVersion(projectId: string) {
    if (!projectFsVersions.has(projectId)) {
      projectFsVersions.set(projectId, 0);
    }
  }

  function getProjectFsVersion(projectId: string) {
    return projectFsVersions.get(projectId) ?? 0;
  }

  function clearProjectSearchState(projectId: string) {
    projectFsVersions.delete(projectId);
    searchFileCache.delete(projectId);
    searchIndexBuilds.delete(projectId);
  }

  async function buildSearchIndex(cwd: string): Promise<SearchFileItem[]> {
    // Prefer git's view of the project: it already excludes everything matched by
    // .gitignore, so ignored files never enter the fuzzy index (and never spend the
    // result budget). Directories are derived from the listed file paths.
    const gitFiles = await git.listNonIgnoredFiles(cwd);
    if (gitFiles !== null) {
      const entries = new Map<string, SearchFileItem>();
      const add = (posixPath: string, isFolder: boolean) => {
        if (entries.has(posixPath)) return;
        entries.set(posixPath, {
          id: posixPath,
          filename: posixPath.split("/").join(sep),
          isFolder,
        });
      };

      for (const posixPath of gitFiles) {
        if (hasForbiddenRelativeSegment(posixPath, IGNORE_NAME_SET, SEARCH_IGNORE_NAME_SET)) {
          continue;
        }
        add(posixPath, false);
        const parts = posixPath.split("/");
        let dir = "";
        for (let i = 0; i < parts.length - 1; i++) {
          dir = dir ? `${dir}/${parts[i]}` : parts[i];
          add(dir, true);
        }
      }
      return [...entries.values()];
    }

    // Non-git projects (or git unavailable): walk the tree directly.
    return buildSearchIndexByWalking(cwd);
  }

  async function buildSearchIndexByWalking(cwd: string): Promise<SearchFileItem[]> {
    const fileScene = new Set<string>();
    const allFiles: SearchFileItem[] = [];

    async function collect(dir: string) {
      if (fileScene.has(dir)) return;
      fileScene.add(dir);
      const entries = await readdir(dir).catch(() => []);
      for (const name of entries) {
        const full = join(dir, name);
        const s = await stat(full).catch(() => null);
        if (!s) continue;
        if (hasForbiddenSegment(full, cwd, IGNORE_NAME_SET, SEARCH_IGNORE_NAME_SET)) continue;
        if (fileScene.has(full)) continue;
        const rel = relative(cwd, full);
        const posixRel = toPosixPath(rel);
        allFiles.push({ id: posixRel, filename: rel, isFolder: s.isDirectory() });
        if (s.isDirectory()) await collect(full);
      }
    }

    await collect(cwd);
    return allFiles;
  }

  function buildSearchEntry(
    projectId: string,
    cwd: string,
    version: number,
  ): Promise<SearchFileCacheEntry> {
    const existing = searchIndexBuilds.get(projectId);
    if (existing) return existing;

    let build: Promise<SearchFileCacheEntry>;
    build = (async () => {
      const files = await buildSearchIndex(cwd);
      return {
        version,
        builtAt: Date.now(),
        files,
        // Match the POSIX id: the incoming query is normalized to POSIX too, so
        // search behaves identically on Windows (native `filename` uses `\`).
        fuse: new Fuse(files, {
          keys: ["id"],
          threshold: SEARCH_FUSE_THRESHOLD,
          includeMatches: true,
        }),
      };
    })().finally(() => {
      if (searchIndexBuilds.get(projectId) === build) {
        searchIndexBuilds.delete(projectId);
      }
    });
    searchIndexBuilds.set(projectId, build);
    return build;
  }

  // ── Handlers ─────────────────────────────────────────────────────

  async function getSystemFilePath({
    projectId,
    path: inputPath,
    isAbsolute,
  }: {
    projectId: string;
    path: string;
    isAbsolute?: boolean;
  }) {
    const project = storage.getProject(projectId);
    if (!project) throw new Error("Project not found");
    if (isAbsolute) return resolveSafePath(project.cwd, inputPath);
    return relative(project.cwd, resolveSafePath(project.cwd, inputPath));
  }

  async function copyFileToWorkspace({
    projectId,
    sourcePath,
    destDir,
  }: {
    projectId: string;
    sourcePath: string;
    destDir?: string;
  }) {
    const project = storage.getProject(projectId);
    if (!project) throw new Error("Project not found");
    const cwd = destDir || project.cwd;

    const fileName = basename(sourcePath);
    let destPath = join(cwd, fileName);
    let counter = 1;

    while (true) {
      const info = await stat(destPath).catch(() => null);
      if (!info) break;
      const ext = extname(fileName);
      const name = basename(fileName, ext);
      destPath = join(cwd, `${name}(${counter})${ext}`);
      counter++;
    }

    await copyFile(sourcePath, destPath);
    markProjectFsDirty(projectId);
    return { success: true, destPath: toPosixPath(relative(cwd, destPath)) };
  }

  async function readUrlAsDataUrl({ url: inputUrl, mimeType }: { url: string; mimeType?: string }) {
    const MAX_FILE_SIZE = 20 * 1024 * 1024;

    if (inputUrl.startsWith("http://") || inputUrl.startsWith("https://")) {
      try {
        const res = await fetch(inputUrl, { method: "HEAD" });
        if (res.ok) {
          const contentLength = res.headers.get("content-length");
          if (contentLength && parseInt(contentLength, 10) > MAX_FILE_SIZE) {
            throw new Error(`File is too large (exceeds 20MB)`);
          }
        }
      } catch (err) {
        if (err instanceof Error && err.message.includes("exceeds 20MB")) throw err;
      }

      const getRes = await fetch(inputUrl);
      if (!getRes.ok) throw new Error(`Failed to fetch URL: ${getRes.statusText}`);

      const arrayBuffer = await getRes.arrayBuffer();
      if (arrayBuffer.byteLength > MAX_FILE_SIZE)
        throw new Error(`File is too large (exceeds 20MB)`);

      const buffer = Buffer.from(arrayBuffer);
      const data = buffer.toString("base64");
      const mime = mimeType || getRes.headers.get("content-type") || "application/octet-stream";
      return `data:${mime};base64,${data}`;
    }

    let inputPath = "";
    if (inputUrl.startsWith("file://")) {
      inputPath = decodeURIComponent(inputUrl.slice(7));
    } else {
      throw new Error(`Unsupported protocol or path format: ${inputUrl}`);
    }

    const safePath = inputPath;
    const fileStat = await stat(safePath);
    if (fileStat.size > MAX_FILE_SIZE) throw new Error(`File is too large (exceeds 20MB)`);

    const data = await fsReadFile(safePath, "base64");
    let mime = mimeType;
    if (!mime) mime = mimeTypes.lookup(safePath) || "application/octet-stream";
    return `data:${mime};base64,${data}`;
  }

  async function searchFiles({
    projectId,
    query,
    limit,
  }: {
    projectId: string;
    query?: string;
    limit?: number;
  }) {
    const project = storage.getProject(projectId);
    if (!project) throw new Error("Project not found");
    const cwd = project.cwd;
    const resultLimit = resolveSearchLimit(limit);

    if (!query || query.trim() === "") {
      const entries = await readdir(cwd).catch(() => []);
      const results: Array<{ id: string; filename: string; isFolder: boolean }> = [];
      for (const name of entries) {
        const full = join(cwd, name);
        if (hasForbiddenSegment(full, cwd, IGNORE_NAME_SET, SEARCH_IGNORE_NAME_SET)) continue;
        const s = await stat(full).catch(() => null);
        if (!s) continue;
        const rel = relative(cwd, full);
        results.push({ id: toPosixPath(rel), filename: rel, isFolder: s.isDirectory() });
      }
      results.sort((a, b) => a.filename.localeCompare(b.filename));
      // Root entries follow the same visibility rule as the search index.
      const ignored = await git.getGitIgnoredPaths(
        cwd,
        results.map((result) => result.id),
      );
      return results.filter((result) => !ignored.has(result.id)).slice(0, resultLimit);
    }

    const normalizedQuery = toPosixPath(query);
    const currentVersion = getProjectFsVersion(projectId);
    const cached = searchFileCache.get(projectId);
    let entry: SearchFileCacheEntry;
    if (
      cached &&
      cached.version === currentVersion &&
      Date.now() - cached.builtAt <= SEARCH_CACHE_TTL_MS
    ) {
      entry = cached;
    } else {
      entry = await buildSearchEntry(projectId, cwd, currentVersion);
      // The project may have changed while the index was building; do not let an
      // older index overwrite the cache for the current version.
      if (getProjectFsVersion(projectId) === entry.version) {
        searchFileCache.set(projectId, entry);
      }
    }

    return entry.fuse
      .search(normalizedQuery, { limit: resultLimit })
      .map((result): SearchFileResult => {
        const idMatches = result.matches?.filter((match) => match.key === "id") ?? [];
        if (idMatches.length === 0) return result.item;
        return {
          ...result.item,
          matches: idMatches.flatMap((match) =>
            match.indices.map(([start, end]): [number, number] => [start, end]),
          ),
        };
      });
  }

  async function readDir({
    projectId,
    relativePath = "",
  }: {
    projectId: string;
    relativePath?: string;
  }) {
    const project = storage.getProject(projectId);
    if (!project) throw new Error("Project not found");
    const cwd = project.cwd;
    const startPath = resolveSafePath(cwd, relativePath);

    const entries = await readdir(startPath).catch(() => []);
    const results: { id: string; name: string; isFolder: boolean; ignored: boolean }[] = [];
    for (const name of entries) {
      const full = join(startPath, name);
      const s = await stat(full).catch(() => null);
      if (!s) continue;
      if (hasForbiddenSegment(full, cwd, IGNORE_NAME_SET)) continue;
      const relId = toPosixPath(relative(cwd, full));
      results.push({ id: relId, name, isFolder: s.isDirectory(), ignored: false });
    }

    results.sort((a, b) => {
      if (a.isFolder !== b.isFolder) return a.isFolder ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    // Mark entries excluded by .gitignore so the file tree can dim them.
    const ignoredPaths = await git.getGitIgnoredPaths(
      cwd,
      results.map((r) => r.id),
    );
    if (ignoredPaths.size > 0) {
      for (const r of results) {
        if (ignoredPaths.has(r.id)) r.ignored = true;
      }
    }
    return results;
  }

  async function createFile({
    projectId,
    relativePath,
    isFolder,
    allowExistingFolder = false,
  }: {
    projectId: string;
    relativePath: string;
    isFolder?: boolean;
    /** Allow merging into an existing directory (external folder import). */
    allowExistingFolder?: boolean;
  }) {
    const project = storage.getProject(projectId);
    if (!project) throw new Error("Project not found");
    const targetPath = resolveSafePath(project.cwd, relativePath);
    const existing = await stat(targetPath).catch(() => null);
    if (isFolder) {
      // A folder cannot replace an existing file; merging into an existing
      // folder is only allowed for external folder import.
      if (existing && (!existing.isDirectory() || !allowExistingFolder)) {
        throw new Error(`Path already exists: ${relativePath}`);
      }
      await mkdir(targetPath, { recursive: true });
    } else {
      if (existing) throw new Error(`Path already exists: ${relativePath}`);
      await mkdir(dirname(targetPath), { recursive: true });
      await writeFile(targetPath, "");
    }
    markProjectFsDirty(projectId);
  }

  async function deleteFile({
    projectId,
    relativePath,
  }: {
    projectId: string;
    relativePath: string;
  }) {
    const project = storage.getProject(projectId);
    if (!project) throw new Error("Project not found");
    const targetPath = resolveSafePath(project.cwd, relativePath);
    await rm(targetPath, { recursive: true, force: true });
    markProjectFsDirty(projectId);
  }

  async function renameFile({
    projectId,
    oldRelativePath,
    newRelativePath,
  }: {
    projectId: string;
    oldRelativePath: string;
    newRelativePath: string;
  }) {
    const project = storage.getProject(projectId);
    if (!project) throw new Error("Project not found");
    const oldPath = resolveSafePath(project.cwd, oldRelativePath);
    const newPath = resolveSafePath(project.cwd, newRelativePath);
    if (oldPath !== newPath) {
      const existing = await stat(newPath).catch(() => null);
      // Case-only renames resolve to the same inode on macOS; allow them.
      if (existing && oldPath.toLowerCase() !== newPath.toLowerCase()) {
        throw new Error(`Path already exists: ${newRelativePath}`);
      }
    }
    await rename(oldPath, newPath);
    markProjectFsDirty(projectId);
  }

  async function moveFile({
    projectId,
    oldRelativePath,
    newRelativePath,
  }: {
    projectId: string;
    oldRelativePath: string;
    newRelativePath: string;
  }) {
    const project = storage.getProject(projectId);
    if (!project) throw new Error("Project not found");
    const oldPath = resolveSafePath(project.cwd, oldRelativePath);
    const newPath = resolveSafePath(project.cwd, newRelativePath);
    if (oldPath !== newPath) {
      const existing = await stat(newPath).catch(() => null);
      if (existing && oldPath.toLowerCase() !== newPath.toLowerCase()) {
        throw new Error(`Path already exists: ${newRelativePath}`);
      }
    }
    await rename(oldPath, newPath);
    markProjectFsDirty(projectId);
  }

  async function readFile({
    projectId,
    relativePath,
    encoding,
  }: {
    projectId: string;
    relativePath: string;
    encoding?: BufferEncoding;
  }) {
    const project = storage.getProject(projectId);
    if (!project) throw new Error("Project not found");
    const targetPath = resolveSafePath(project.cwd, relativePath);
    return fsReadFile(targetPath, encoding ?? "utf8");
  }

  async function writeFileContent({
    projectId,
    relativePath,
    content,
  }: {
    projectId: string;
    relativePath: string;
    content: string;
  }) {
    const project = storage.getProject(projectId);
    if (!project) throw new Error("Project not found");
    const targetPath = resolveSafePath(project.cwd, relativePath);
    await mkdir(dirname(targetPath), { recursive: true });
    await writeFile(targetPath, content, "utf8");
    markProjectFsDirty(projectId);
    // 记录本次自写（mtime+size），供 watcher 在 fs-changed 中标记 selfChanges
    const st = await stat(targetPath).catch(() => null);
    if (st) {
      recordSelfWrite(projectId, toPosixPath(relativePath), { mtimeMs: st.mtimeMs, size: st.size });
    }
  }

  async function getFileInfo({
    projectId,
    relativePath,
  }: {
    projectId: string;
    relativePath: string;
  }) {
    const project = storage.getProject(projectId);
    if (!project) throw new Error("Project not found");
    const targetPath = resolveSafePath(project.cwd, relativePath);
    try {
      const s = await stat(targetPath);
      let isBinary = false;
      if (s.isFile() && s.size > 0) {
        const fd = await open(targetPath, "r");
        try {
          const buffer = Buffer.alloc(512);
          const { bytesRead } = await fd.read(buffer, 0, 512, 0);
          for (let i = 0; i < bytesRead; i++) {
            if (buffer[i] === 0) {
              isBinary = true;
              break;
            }
          }
        } finally {
          await fd.close();
        }
      }
      return { size: s.size, isFile: s.isFile(), isBinary };
    } catch {
      return null;
    }
  }

  async function writeExternalFile({
    projectId,
    fileName,
    base64,
    destRelativeDir,
  }: {
    projectId: string;
    fileName: string;
    base64: string;
    destRelativeDir?: string;
  }) {
    const project = storage.getProject(projectId);
    if (!project) throw new Error("Project not found");
    const destDir = resolveSafePath(project.cwd, destRelativeDir || "");

    const ext = extname(fileName);
    const base = basename(fileName, ext);
    let counter = 0;
    let currentDest = join(destDir, fileName);

    while (true) {
      const existing = await stat(currentDest).catch(() => null);
      if (!existing) break;
      if (counter === 0 && existing.isDirectory())
        throw new Error("Cannot overwrite a folder with a file");
      counter++;
      currentDest = join(destDir, `${base}(${counter})${ext}`);
    }

    const buffer = Buffer.from(base64, "base64");
    await mkdir(destDir, { recursive: true });
    await writeFile(currentDest, buffer);
    markProjectFsDirty(projectId);
  }

  async function getGitStatus({ projectId, cwd }: { projectId: string; cwd?: string }) {
    const project = storage.getProject(projectId);
    if (!project) return null;
    const targetCwd = cwd ? resolveSafePath(project.cwd, cwd) : project.cwd;
    return git.getGitStatus(targetCwd);
  }

  async function getPlatform() {
    return process.platform;
  }

  return {
    markProjectFsDirty,
    initProjectFsVersion,
    clearProjectSearchState,
    getSystemFilePath,
    copyFileToWorkspace,
    readUrlAsDataUrl,
    searchFiles,
    readDir,
    createFile,
    deleteFile,
    renameFile,
    moveFile,
    readFile,
    writeFile: writeFileContent,
    getFileInfo,
    writeExternalFile,
    getGitStatus,
    getPlatform,
  };
}
