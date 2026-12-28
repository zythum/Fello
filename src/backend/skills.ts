import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import { randomUUID } from "crypto";
import { fileURLToPath } from "url";
import { Unzip, UnzipInflate } from "fflate";
import type { FelloIPCRequests, SkillInfo } from "../shared/schema";
import { FELLO_DIR, TEMP_DIR } from "./storage";
import { toPosixPath } from "../shared/node/path-utils";
import type { BackendContext } from "./types";

export const SKILL_FILENAME = "SKILL.md";
const SKILLS_SH_API_BASE = "https://skills.sh/api";
const SKILLHUB_API_BASE = "https://api.skillhub.cn";
const SKILLHUB_PAGE_SIZE = 30;
// 市场请求超时：搜索要快，安装包留足下载时间；避免网络异常时界面一直转圈
const MARKET_SEARCH_TIMEOUT_MS = 15_000;
const MARKET_DOWNLOAD_TIMEOUT_MS = 60_000;
// SkillHub 打包时塞进的元数据文件，不属于 Skill 内容
const SKILLHUB_META_FILENAME = "_meta.json";
// 解压总量 / 压缩包体积上限：拦住畸形或恶意包（zip bomb），正常 Skill 远小于这个量级
const SKILLHUB_MAX_UNZIPPED_BYTES = 20 * 1024 * 1024;
const SKILLHUB_MAX_ARCHIVE_BYTES = 50 * 1024 * 1024;

const SCOPES: SkillInfo["scope"][] = ["fello", "agents", "claude"];

/**
 * Directory that holds one scope's skills.
 *
 * The `fello` scope follows the resolved data root for user-level skills
 * (`<data root>/skills`) instead of hardcoding `~/.fello`; the other scopes
 * always live under the home directory.
 */
function scopeSkillsDir(
  level: SkillInfo["level"],
  scope: SkillInfo["scope"],
  projectRoot: string,
): string {
  if (scope === "fello") {
    return level === "user"
      ? path.join(FELLO_DIR, "skills")
      : path.join(projectRoot, ".fello", "skills");
  }
  return path.join(projectRoot, scope === "agents" ? ".agents/skills" : ".claude/skills");
}

// ── Module interface ─────────────────────────────────────────────────

export interface SkillsModule {
  getSkillsCatalog: (options?: { projectRoot?: string; all?: boolean }) => SkillInfo[];
  getSkillSystemPathFromId: (id: string, options?: { projectRoot?: string }) => string | null;
  searchSkillsFromSkillsSh: (
    query: string,
  ) => Promise<{ id: string; skillId: string; name: string; installs: number; source: string }[]>;
  installSkillFromSkillsSh: (source: string, slug: string) => Promise<void>;
  searchSkillsFromSkillhub: (query: string) => Promise<SkillhubSearchResult[]>;
  installSkillFromSkillhub: (slug: string) => Promise<void>;
  listSkillFiles: (id: string, options?: { projectRoot?: string }) => string[];
  registerSkillsRoute: (
    server: {
      registry: (path: string, handler: (payload: unknown) => unknown | Promise<unknown>) => void;
    },
    projectRoot: string,
  ) => void;
  buildSkillsMcpServer: (options: { projectDir: string; socketPath: string }) => {
    name: string;
    command: string;
    args: string[];
    env: { name: string; value: string }[];
  };
}

// ── Factory ──────────────────────────────────────────────────────────

export function createSkillsModule(_ctx: BackendContext): SkillsModule {
  return {
    getSkillsCatalog,
    getSkillSystemPathFromId,
    searchSkillsFromSkillsSh,
    installSkillFromSkillsSh,
    searchSkillsFromSkillhub,
    installSkillFromSkillhub,
    listSkillFiles,
    registerSkillsRoute,
    buildSkillsMcpServer,
  };
}

// ── Implementation (internal) ────────────────────────────────────────

function toSkillId(
  level: SkillInfo["level"],
  scope: SkillInfo["scope"],
  relativePath: string,
): string {
  return `${level}://${scope}/${toPosixPath(relativePath)}`;
}

function parseSkillId(id: string): {
  level: SkillInfo["level"];
  scope: SkillInfo["scope"];
  relativePath: string;
} | null {
  const match = id.match(/^(user|project):\/\/(fello|agents|claude)\/(.+)$/);
  if (!match) return null;
  const level = match[1] as SkillInfo["level"];
  const scope = match[2] as SkillInfo["scope"];
  const relativePath = path.join("/", match[3]).slice(1);
  if (!relativePath) return null;
  return { level, scope, relativePath };
}

export function getSkillSystemPathFromId(
  id: string,
  options: { projectRoot?: string } = {},
): string | null {
  let { projectRoot } = options;
  const parsed = parseSkillId(id);
  if (!parsed) return null;
  const { level, scope, relativePath } = parsed;
  if (level === "user") projectRoot = os.homedir();
  if (!projectRoot || !path.isAbsolute(projectRoot)) return null;
  return path.join(scopeSkillsDir(level, scope, projectRoot), relativePath);
}

function parseSkillFrontmatter(text: string): {
  metadata: Record<string, string>;
  body: string;
} {
  try {
    if (!text.startsWith("---")) return { metadata: {}, body: text.trim() };
    const endIndex = text.indexOf("\n---", 3);
    if (endIndex === -1) return { metadata: {}, body: text.trim() };
    const frontmatterRaw = text.substring(3, endIndex).trim();
    const body = text.substring(endIndex + 4).trim();

    const metadata: Record<string, string> = {};
    const lines = frontmatterRaw.split("\n");
    let currentKey = "";
    let currentValue = "";

    for (const line of lines) {
      const match = line.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
      if (match) {
        if (currentKey) metadata[currentKey] = currentValue.trim();
        currentKey = match[1];
        currentValue = match[2];
      } else if (currentKey) {
        currentValue += " " + line.trim();
      }
    }
    if (currentKey) metadata[currentKey] = currentValue.trim();
    return { metadata, body };
  } catch {
    return { metadata: {}, body: "" };
  }
}

function listSkillFiles(id: string, options: { projectRoot?: string } = {}): string[] {
  const { projectRoot } = options;
  const dirPath = getSkillSystemPathFromId(id, { projectRoot });
  if (!dirPath) return [];
  const skillDir = dirPath;
  const files: string[] = [];
  if (!fs.existsSync(skillDir) || !fs.statSync(skillDir).isDirectory()) return files;

  function walk(dir: string) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const fullPath = path.join(dir, entry.name);
      const relativePath = path.relative(skillDir, fullPath);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        if (relativePath === SKILL_FILENAME) continue;
        files.push(relativePath);
      }
    }
  }

  walk(skillDir);
  return files.sort();
}

function getSkillsCatalog(options: { projectRoot?: string; all?: boolean } = {}): SkillInfo[] {
  const { projectRoot, all = false } = options;
  const roots: { level: SkillInfo["level"]; rootPath: string }[] = [];
  if (projectRoot) roots.push({ level: "project", rootPath: projectRoot });
  roots.push({ level: "user", rootPath: os.homedir() });

  const skillScene = new Set<string>();
  const skills: SkillInfo[] = [];

  for (const { level, rootPath } of roots) {
    if (!fs.existsSync(rootPath) || !fs.statSync(rootPath).isDirectory()) continue;
    for (const scope of SCOPES) {
      const skillsDir = scopeSkillsDir(level, scope, rootPath);
      if (!fs.existsSync(skillsDir)) continue;
      const skillsDirStat = fs.statSync(skillsDir);
      if (!skillsDirStat.isDirectory()) continue;
      const children = fs.readdirSync(skillsDir, { withFileTypes: true });
      children.sort((a, b) => a.name.localeCompare(b.name));

      for (const child of children) {
        if (!child.isDirectory()) continue;
        const skillId = child.name;
        if (all === false && skillScene.has(skillId)) continue;
        skillScene.add(skillId);
        const skillDir = path.join(skillsDir, skillId);
        const skillFile = path.join(skillDir, SKILL_FILENAME);
        if (!fs.existsSync(skillFile) || !fs.statSync(skillFile).isFile()) continue;

        let metadata: Record<string, string> = {};
        try {
          const text = fs.readFileSync(skillFile, "utf8");
          const parsed = parseSkillFrontmatter(text);
          metadata = parsed.metadata;
        } catch {
          continue;
        }

        const name = metadata["name"] || path.basename(skillDir);
        const description = metadata["description"] || "";
        const id = toSkillId(level, scope, skillId);
        skills.push({ id, name, description, level, scope });
      }
    }
  }
  return skills;
}

/** 带超时的 fetch，超时统一转成可读错误（AbortSignal 的原始报错太含糊） */
async function fetchWithTimeout(url: string, timeoutMs: number): Promise<Response> {
  try {
    return await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      throw new Error(`Request timed out after ${timeoutMs / 1000}s`);
    }
    throw error;
  }
}

async function searchSkillsFromSkillsSh(query: string) {
  if (query.length <= 2) return [];
  const url = `${SKILLS_SH_API_BASE}/search?q=${encodeURIComponent(query)}`;
  const response = await fetchWithTimeout(url, MARKET_SEARCH_TIMEOUT_MS);
  if (!response.ok) return [];
  const data = (await response.json()) as {
    query: string;
    searchType: string;
    skills: { id: string; skillId: string; name: string; installs: number; source: string }[];
  };
  return data.skills || [];
}

async function installSkillFromSkillsSh(source: string, slug: string) {
  const parts = source.split("/");
  const owner = parts[0];
  const repo = parts[1];
  if (!owner || !repo) throw new Error(`Invalid source format: ${source}`);
  assertValidSlug(slug);

  const url = `${SKILLS_SH_API_BASE}/download/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(slug)}`;
  const response = await fetchWithTimeout(url, MARKET_DOWNLOAD_TIMEOUT_MS);
  if (!response.ok) throw new Error(`Failed to download skill: ${response.statusText}`);

  const data = (await response.json()) as {
    files: { path: string; contents: string }[];
    hash: string;
  };
  if (!data.files || !Array.isArray(data.files))
    throw new Error("Invalid download response format");

  // 先把不安全的路径过滤掉并确认包里有 SKILL.md，再动磁盘：校验失败不破坏已安装的同名技能
  const files = data.files.flatMap((file) => {
    const relativePath = safeRelativePath(file.path);
    return relativePath ? [{ path: relativePath, contents: file.contents }] : [];
  });
  if (!files.some((file) => file.path === SKILL_FILENAME)) {
    throw new Error("Skill package is missing SKILL.md");
  }

  const targetDir = path.join(FELLO_DIR, "skills", slug);
  await fs.promises.rm(targetDir, { recursive: true, force: true }).catch(() => {});
  await fs.promises.mkdir(targetDir, { recursive: true });

  for (const file of files) {
    const filePath = path.resolve(targetDir, file.path);
    if (!filePath.startsWith(targetDir + path.sep)) continue;
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
    await fs.promises.writeFile(filePath, file.contents, "utf-8");
  }
}

export type SkillhubSearchResult = FelloIPCRequests["searchSkillsFromSkillhub"]["response"][number];

type SkillhubApiSkill = {
  slug?: string;
  name?: string;
  description?: string;
  description_zh?: string;
  downloads?: number;
  namespace?: { handle?: string };
};

async function searchSkillsFromSkillhub(query: string): Promise<SkillhubSearchResult[]> {
  const keyword = query.trim();
  if (!keyword) return [];

  const url = `${SKILLHUB_API_BASE}/api/skills?keyword=${encodeURIComponent(keyword)}&sortBy=score&order=desc&pageSize=${SKILLHUB_PAGE_SIZE}`;
  const response = await fetchWithTimeout(url, MARKET_SEARCH_TIMEOUT_MS);
  if (!response.ok) return [];

  const data = (await response.json()) as {
    code: number;
    data: { skills?: SkillhubApiSkill[] } | null;
  };
  if (data.code !== 0 || !data.data?.skills) return [];

  return data.data.skills
    .filter((skill): skill is SkillhubApiSkill & { slug: string; name: string } =>
      Boolean(skill.slug && skill.name),
    )
    .map((skill) => ({
      skillId: skill.slug,
      name: skill.name,
      description: skill.description_zh || skill.description || "",
      author: skill.namespace?.handle || "",
      downloads: skill.downloads ?? 0,
    }));
}

/**
 * 从 SkillHub 下载 zip 并流式解压到用户级 fello 作用域。
 *
 * 边下边解边写盘：内存里只驻留一块网络数据，不随压缩包 / 解压总量增长。
 * 约束：条目名做路径穿越校验，解压总量与压缩包体积都有上限，缺少 SKILL.md 视为无效包；
 * 先解到临时目录再整体 rename，失败不留半成品。`_meta.json` 是 SkillHub 的打包元数据，不保留。
 */
async function installSkillFromSkillhub(slug: string) {
  assertValidSlug(slug);

  const url = `${SKILLHUB_API_BASE}/api/v1/download?slug=${encodeURIComponent(slug)}`;
  const response = await fetchWithTimeout(url, MARKET_DOWNLOAD_TIMEOUT_MS);
  if (!response.ok) throw new Error(`Failed to download skill: ${response.statusText}`);
  if (!response.body) throw new Error("Failed to download skill: empty response body");

  const stagingDir = path.join(TEMP_DIR, `skillhub-install-${randomUUID()}`);
  await fs.promises.mkdir(stagingDir, { recursive: true });

  try {
    await extractSkillZip(response.body, stagingDir);

    const skillDir = await resolveSkillDir(stagingDir);
    if (!skillDir) throw new Error("Skill package is missing SKILL.md");
    // 内容包了一层根目录时元数据落在 staging 根部，不会被一起搬走，这里删的是根部那份
    await fs.promises.rm(path.join(skillDir, SKILLHUB_META_FILENAME), { force: true });

    const targetDir = path.join(FELLO_DIR, "skills", slug);
    await fs.promises.rm(targetDir, { recursive: true, force: true }).catch(() => {});
    await fs.promises.mkdir(path.dirname(targetDir), { recursive: true });
    await fs.promises.rename(skillDir, targetDir);
  } finally {
    await fs.promises.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
  }
}

/** slug 只用作目录名：拦掉路径分隔符与 . / ..，避免写到 skills 目录之外 */
function assertValidSlug(slug: string) {
  if (!slug || slug === "." || slug === ".." || /[\\/]/.test(slug)) {
    throw new Error(`Invalid skill slug: ${slug}`);
  }
}

/** zip 条目名（或 API 返回的文件路径）→ 安全的相对路径；目录项、绝对路径、带 `..` 或反斜杠的返回 null（跳过） */
function safeRelativePath(name: string): string | null {
  if (!name || name.endsWith("/") || name.includes("\\")) return null;
  const normalized = path.posix.normalize(name);
  if (!normalized || normalized === "." || normalized === "..") return null;
  if (normalized.startsWith("/") || normalized.startsWith("../")) return null;
  if (/^[a-zA-Z]:/.test(normalized)) return null;
  return normalized;
}

/** 解压目录里的 Skill 根目录：优先根部 SKILL.md，其次唯一的子目录（包把内容包了一层根目录） */
async function resolveSkillDir(dir: string): Promise<string | null> {
  if (fs.existsSync(path.join(dir, SKILL_FILENAME))) return dir;
  const childDirs = (await fs.promises.readdir(dir, { withFileTypes: true })).filter((entry) =>
    entry.isDirectory(),
  );
  if (childDirs.length !== 1) return null;
  const childDir = path.join(dir, childDirs[0].name);
  return fs.existsSync(path.join(childDir, SKILL_FILENAME)) ? childDir : null;
}

/**
 * 流式解压 zip 到 dir。
 *
 * fflate 的 `ondata` 是同步回调，写盘按到达顺序排进一条 Promise 链；每读完一块网络数据就
 * await 这条链，内存里只驻留一块数据（顺带形成对下载的背压）。
 */
async function extractSkillZip(body: ReadableStream<Uint8Array>, dir: string) {
  const unzipper = new Unzip();
  unzipper.register(UnzipInflate);

  let failure: Error | null = null;
  let unzippedBytes = 0;
  let receivedBytes = 0;
  let entryCount = 0;
  let writes: Promise<void> = Promise.resolve();
  const openHandles = new Set<fs.promises.FileHandle>();

  const queueWrite = (task: () => Promise<void>) => {
    writes = writes.then(task).catch((error) => {
      failure ??= error instanceof Error ? error : new Error(String(error));
    });
  };

  unzipper.onfile = (file) => {
    entryCount += 1;
    const relativePath = safeRelativePath(file.name);
    const filePath = relativePath ? path.resolve(dir, relativePath) : null;
    // 目录项与非法路径：仍然 start 把数据吐掉——未 start 的条目会被 fflate 缓存在内存里
    if (!filePath || !filePath.startsWith(dir + path.sep)) {
      file.ondata = () => {};
      file.start();
      return;
    }

    const fileState: { handle: fs.promises.FileHandle | null } = { handle: null };
    queueWrite(async () => {
      await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
      fileState.handle = await fs.promises.open(filePath, "w");
      openHandles.add(fileState.handle);
    });

    file.ondata = (err, chunk, final) => {
      if (err) {
        failure ??= err;
        return;
      }
      if (failure) return;
      unzippedBytes += chunk.length;
      if (unzippedBytes > SKILLHUB_MAX_UNZIPPED_BYTES) {
        failure ??= new Error(
          `Skill package is too large (over ${SKILLHUB_MAX_UNZIPPED_BYTES / (1024 * 1024)} MB)`,
        );
        return;
      }
      if (chunk.length) {
        queueWrite(async () => {
          if (fileState.handle) await fileState.handle.write(chunk);
        });
      }
      if (final) {
        queueWrite(async () => {
          const { handle } = fileState;
          if (!handle) return;
          openHandles.delete(handle);
          await handle.close();
        });
      }
    };
    file.start();
  };

  const push = (chunk: Uint8Array, final: boolean) => {
    try {
      unzipper.push(chunk, final);
    } catch (error) {
      // fflate 抛的是自己的 FlateError，这里统一成可读消息
      throw new Error(
        `Failed to unzip skill package: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };

  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        push(new Uint8Array(0), true);
        break;
      }
      receivedBytes += value.length;
      if (receivedBytes > SKILLHUB_MAX_ARCHIVE_BYTES) {
        throw new Error(
          `Skill package is too large (over ${SKILLHUB_MAX_ARCHIVE_BYTES / (1024 * 1024)} MB)`,
        );
      }
      push(value, false);
      if (failure) throw failure;
      // 等写盘跟上再读下一块
      await writes;
    }
    await writes;
    if (failure) throw failure;
    // 一个条目都没解析出来：多半是服务端返回了错误页之类的东西，而不是 zip
    if (entryCount === 0) throw new Error("Failed to unzip skill package: not a zip archive");
  } catch (error) {
    // 出错时停掉下载，别再拉剩余数据
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    // 出错路径上可能还有没关的句柄
    await Promise.all([...openHandles].map((handle) => handle.close().catch(() => {})));
  }
}

function registerSkillsRoute(
  server: {
    registry: (path: string, handler: (payload: unknown) => unknown | Promise<unknown>) => void;
  },
  projectRoot: string,
) {
  server.registry("skills/catalog", async () => {
    return getSkillsCatalog({ projectRoot }).map(({ id, name, description }) => ({
      id,
      name,
      description,
    }));
  });

  server.registry("skills/detail", async (payload) => {
    const { id } = payload as { id: string };
    const catalog = getSkillsCatalog({ projectRoot });
    const skill = catalog.find((s) => s.id === id);
    if (!skill) return { error: `Skill '${id}' not found.`, available_skills: catalog };
    const skillDir = getSkillSystemPathFromId(skill.id, { projectRoot });
    if (!skillDir) return { error: `Failed to read skill '${id}'` };
    let body = "";
    try {
      const text = fs.readFileSync(path.join(skillDir, SKILL_FILENAME), "utf8");
      body = parseSkillFrontmatter(text).body;
    } catch {
      return { error: `Failed to read skill '${id}'` };
    }
    let supportingFiles: string[] = [];
    try {
      supportingFiles = listSkillFiles(skill.id, { projectRoot });
    } catch {}
    return {
      id: skill.id,
      name: skill.name,
      description: skill.description,
      instructions: body,
      root_path: skillDir,
      supporting_files: supportingFiles,
    };
  });
}

function buildSkillsMcpServer(options: { projectDir: string; socketPath: string }): {
  name: string;
  command: string;
  args: string[];
  env: { name: string; value: string }[];
} {
  const catalog = getSkillsCatalog({ projectRoot: options.projectDir }).map(
    ({ id, name, description }) => ({ id, name, description }),
  );
  const catalogFilename = path.join(TEMP_DIR, `skills-catalog-${randomUUID()}.json`);
  fs.writeFileSync(catalogFilename, JSON.stringify(catalog), "utf8");

  const __dir = path.dirname(fileURLToPath(import.meta.url));
  return {
    name: "skills",
    command: process.execPath,
    args: [
      path.join(__dir, "../scripts/mcp-skills/server.mjs"),
      "--project-dir",
      options.projectDir,
      "--socket-path",
      options.socketPath,
      "--catalog",
      catalogFilename,
    ],
    env: [{ name: "ELECTRON_RUN_AS_NODE", value: "1" }],
  };
}
