import { createReadStream, type Stats } from "fs";
import { createHash } from "crypto";
import { open, readFile, stat } from "fs/promises";
import { extname, isAbsolute, relative, resolve } from "path";
import * as mimeTypes from "mime-types";
import type { Readable } from "stream";

/**
 * Result of serving a project file.
 *
 * 成功时 `body` 与 `stream` 二选一：
 * - 整份内容（含错误页）走 `body`
 * - 命中 `Range` 的分片走 `stream`（音视频拖动进度条 / 长视频不必整份读进内存）
 *
 * HEAD 请求只返回 headers，由上层（Electron protocol / WebUI）负责不写 body。
 */
export interface ServeFileResult {
  status: number;
  body?: Uint8Array | string;
  stream?: Readable;
  mimeType: string;
  /** 需要原样透传到响应上的头（`Accept-Ranges` / `Content-Range` / `Content-Length`） */
  headers?: Record<string, string>;
  error?: string;
}

export interface ServeFileOptions {
  /** 请求的 `Range` 头原文（如 `bytes=0-1023`）；缺省或不可解析时回整份内容 */
  range?: string | null;
  /** HEAD 请求：只解析元信息，不读取文件内容。 */
  head?: boolean;
  /** 请求携带的 ETag；命中时返回 304。 */
  ifNoneMatch?: string | null;
  /** Range 请求携带的 If-Range；不匹配时忽略 Range，返回完整文件。 */
  ifRange?: string | null;
}

/** 只支持单段 Range：`bytes=start-end` / `bytes=start-` / `bytes=-suffix`。 */
const RANGE_RE = /^bytes=(\d*)-(\d*)$/;

/** 小于该大小的文件用内容 SHA-1 作为强 ETag，大文件用 mtime+size 弱 ETag。 */
const ETAG_STRONG_MAX_BYTES = 2 * 1024 * 1024;
const ETAG_CACHE_MAX_ENTRIES = 2000;

interface EtagCacheEntry {
  mtimeMs: number;
  ctimeMs: number;
  size: number;
  etag: string;
}

const etagCache = new Map<string, EtagCacheEntry>();

function normalizeEtag(value: string): string {
  return value.trim().replace(/^W\//, "");
}

function etagMatches(header: string | null | undefined, etag: string): boolean {
  if (!header) return false;
  const value = header.trim();
  if (value === "*") return true;
  const expected = normalizeEtag(etag);
  return value.split(",").some((candidate) => normalizeEtag(candidate) === expected);
}

async function getEtag(fullPath: string, fileStat: Stats): Promise<string> {
  const cached = etagCache.get(fullPath);
  if (
    cached &&
    cached.mtimeMs === fileStat.mtimeMs &&
    cached.ctimeMs === fileStat.ctimeMs &&
    cached.size === fileStat.size
  ) {
    return cached.etag;
  }

  let etag: string;
  if (fileStat.size <= ETAG_STRONG_MAX_BYTES) {
    const content = await readFile(fullPath);
    etag = `"${createHash("sha1").update(content).digest("hex")}"`;
  } else {
    etag = `W/"${Math.floor(fileStat.mtimeMs).toString(16)}-${Math.floor(fileStat.ctimeMs).toString(
      16,
    )}-${fileStat.size.toString(16)}"`;
  }

  if (etagCache.size >= ETAG_CACHE_MAX_ENTRIES) etagCache.clear();
  etagCache.set(fullPath, {
    mtimeMs: fileStat.mtimeMs,
    ctimeMs: fileStat.ctimeMs,
    size: fileStat.size,
    etag,
  });
  return etag;
}

function cacheHeaders(etag: string): Record<string, string> {
  return { ETag: etag, "Cache-Control": "no-cache" };
}

/**
 * 常见代码 / 配置扩展名，mime-types 可能返回 false、octet-stream，或者
 * 返回一个完全错误的类型（如 .rs → application/rls-services+xml）。
 * 这些扩展名直接按 UTF-8 文本提供。
 */
const TEXT_EXTENSIONS = new Set([
  "py",
  "pyi",
  "go",
  "tsx",
  "jsx",
  "vue",
  "svelte",
  "dart",
  "bat",
  "cmd",
  "pl",
  "pm",
  "json5",
  "jsonc",
  "toml",
  "sh",
  "bash",
  "zsh",
  "fish",
  "sql",
  "graphql",
  "gql",
  "proto",
  "ini",
  "cfg",
  "conf",
  "env",
  "properties",
  "cmake",
  "mk",
  "dockerfile",
  "makefile",
  "gradle",
  "lock",
  "gitignore",
  "editorconfig",
]);

/**
 * 扩展名同时对应两种真实格式，需读内容再决定：
 * .ts 既是 TypeScript 也是 MPEG-TS，.rs 的 MIME 映射也不可靠。
 */
const AMBIGUOUS_TEXT_EXTENSIONS = new Set(["ts", "mts", "cts", "rs"]);

/** 这些扩展名的 MIME 已经正确，不要被文本探测覆盖。 */
const NATIVE_TEXT_EXTENSIONS = new Set([
  "md",
  "markdown",
  "html",
  "htm",
  "svg",
  "css",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "json",
  "xml",
  "yaml",
  "yml",
  "txt",
]);

function extOf(filePath: string): string {
  return extname(filePath).slice(1).toLowerCase();
}

/** 与 getFileInfo().isBinary 相同的判断：前 512 字节出现 NUL 即视为二进制。 */
async function isProbablyText(filePath: string): Promise<boolean> {
  try {
    const fd = await open(filePath, "r");
    try {
      const buffer = Buffer.alloc(512);
      const { bytesRead } = await fd.read(buffer, 0, buffer.length, 0);
      for (let i = 0; i < bytesRead; i++) {
        if (buffer[i] === 0) return false;
      }
      return true;
    } finally {
      await fd.close();
    }
  } catch {
    // 读不到内容时按文本兜底，让渲染层有机会展示具体错误。
    return true;
  }
}

/**
 * 统一文件服务的 MIME 解析。
 *
 * 目标不是完整的 magic 检测，而是保证 FileDetail 能区分「文本」和「二进制」：
 * - 已知代码扩展名 → text/plain
 * - mime-types 无映射 / octet-stream / 已知冲突扩展名 → 512 字节 NUL 探测
 * - 其余保持 mime-types 的结果
 */
async function resolveMimeType(filePath: string): Promise<string> {
  const ext = extOf(filePath);
  const looked = mimeTypes.lookup(filePath) || null;

  if (NATIVE_TEXT_EXTENSIONS.has(ext)) {
    // 扩展名正确不代表内容一定是文本：.txt / .md 也可能被塞入二进制。
    // 保持原 MIME（text/markdown、text/html 等），只在内容含 NUL 时降级。
    return (await isProbablyText(filePath))
      ? looked || "text/plain; charset=utf-8"
      : "application/octet-stream";
  }

  if (TEXT_EXTENSIONS.has(ext)) {
    return "text/plain; charset=utf-8";
  }

  if (AMBIGUOUS_TEXT_EXTENSIONS.has(ext)) {
    return (await isProbablyText(filePath))
      ? "text/plain; charset=utf-8"
      : looked || "application/octet-stream";
  }

  if (!looked || looked === "application/octet-stream") {
    return (await isProbablyText(filePath))
      ? "text/plain; charset=utf-8"
      : "application/octet-stream";
  }

  return looked;
}

/**
 * 解析单段 Range。
 *
 * 返回 `null` 表示「忽略该头、回整份内容」（语法不合法 / 多段 Range —— 按 RFC 7233
 * 就是这么处理的）；返回 `"unsatisfiable"` 表示起点越界，调用方回 416。
 */
function parseRange(
  header: string | null | undefined,
  size: number,
): { start: number; end: number } | "unsatisfiable" | null {
  const raw = header?.trim();
  if (!raw) return null;

  const match = RANGE_RE.exec(raw);
  if (!match) return null;

  const [, startRaw = "", endRaw = ""] = match;
  if (!startRaw && !endRaw) return null;

  let start: number;
  let end: number;

  if (!startRaw) {
    // `bytes=-N`：最后 N 字节
    const suffix = Number(endRaw);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(startRaw);
    end = endRaw ? Math.min(Number(endRaw), size - 1) : size - 1;
  }

  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  if (start >= size) return "unsatisfiable";
  if (end < start) return null;

  return { start, end };
}

/**
 * Safely resolve and read a file from a directory.
 * Prevents directory traversal — any path escaping the root is rejected.
 *
 * Shared by:
 *   - Electron's custom `fello://` protocol handler
 *   - WebUI/file-routes HTTP handler
 */
export async function serveFile(
  filename: string,
  cwd: string,
  options: ServeFileOptions = {},
): Promise<ServeFileResult> {
  // 1. Resolve the path relative to the root
  const safeCwd = resolve(cwd);
  const fullPath = resolve(safeCwd, filename || "");

  // 2. Prevent directory traversal
  const rel = relative(safeCwd, fullPath);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    return {
      status: 403,
      body: "Forbidden: path traversal detected",
      mimeType: "text/plain",
      error: `Path traversal: ${filename} is outside root`,
    };
  }

  // 3. Check the file exists and is a regular file
  let fileStat;
  try {
    fileStat = await stat(fullPath);
  } catch {
    return {
      status: 404,
      body: "Not Found",
      mimeType: "text/plain",
      error: `File not found: ${filename}`,
    };
  }

  if (!fileStat.isFile()) {
    // If it's a directory, try serving index.html inside it
    const indexPath = resolve(fullPath, "index.html");
    try {
      const indexStat = await stat(indexPath);
      if (indexStat.isFile()) {
        const mimeType = await resolveMimeType(indexPath);
        const etag = await getEtag(indexPath, indexStat);
        if (etagMatches(options.ifNoneMatch, etag)) {
          return { status: 304, mimeType, headers: cacheHeaders(etag) };
        }
        if (options.head) {
          return {
            status: 200,
            mimeType,
            headers: {
              ...cacheHeaders(etag),
              "Accept-Ranges": "bytes",
              "Content-Length": String(indexStat.size),
            },
          };
        }
        const content = await readFile(indexPath);
        return {
          status: 200,
          body: new Uint8Array(content),
          mimeType,
          headers: {
            ...cacheHeaders(etag),
            "Accept-Ranges": "bytes",
            "Content-Length": String(indexStat.size),
          },
        };
      }
    } catch {
      // index.html not found either
    }

    return {
      status: 404,
      body: "Not Found",
      mimeType: "text/plain",
      error: `Not a file: ${filename}`,
    };
  }

  // 4. Read and return the file（或按 Range 回分片）
  const mimeType = await resolveMimeType(fullPath);
  const size = fileStat.size;
  const etag = await getEtag(fullPath, fileStat);

  if (etagMatches(options.ifNoneMatch, etag)) {
    return { status: 304, mimeType, headers: cacheHeaders(etag) };
  }

  // HEAD 忽略 Range，只返回完整文件的元信息。
  if (options.head) {
    return {
      status: 200,
      mimeType,
      headers: {
        ...cacheHeaders(etag),
        "Accept-Ranges": "bytes",
        "Content-Length": String(size),
      },
    };
  }

  // If-Range 不匹配时忽略 Range，避免把旧片段拼到新文件上。
  const rangeAllowed = !options.ifRange || normalizeEtag(options.ifRange) === normalizeEtag(etag);
  // 空文件不做 Range：否则每个探测请求都会吃一个 416
  const range = size > 0 && rangeAllowed ? parseRange(options.range, size) : null;

  if (range === "unsatisfiable") {
    return {
      status: 416,
      body: "",
      mimeType,
      headers: { "Accept-Ranges": "bytes", "Content-Range": `bytes */${size}` },
      error: `Range not satisfiable: ${options.range} (size ${size})`,
    };
  }

  if (range) {
    return {
      status: 206,
      stream: createReadStream(fullPath, { start: range.start, end: range.end }),
      mimeType,
      headers: {
        ...cacheHeaders(etag),
        "Accept-Ranges": "bytes",
        "Content-Length": String(range.end - range.start + 1),
        "Content-Range": `bytes ${range.start}-${range.end}/${size}`,
      },
    };
  }

  try {
    const content = await readFile(fullPath);
    return {
      status: 200,
      body: new Uint8Array(content),
      mimeType,
      // 声明支持 Range：媒体元素据此决定能否拖动进度条
      headers: {
        ...cacheHeaders(etag),
        "Accept-Ranges": "bytes",
        "Content-Length": String(size),
      },
    };
  } catch (err) {
    return {
      status: 500,
      body: "Internal Server Error",
      mimeType: "text/plain",
      error: `Failed to read file: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
