import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { fileSourceKey, type FileSource } from "../../../../../shared/file-source";
import { fileSourcePathname } from "../../../../lib/file-source";
import { resolveFileUrl } from "../../../../lib/file-url";
import { subscribe } from "../../../../backend";
import { parseFileReference } from "../../../common/file-reference";

interface UseFileOptions {
  encoding?: "text" | "base64";
  gitHead?: boolean;
  /** Upper bound for file contents; defaults to 10MB. */
  maxSize?: number;
}

interface UseFileResult {
  content: string;
  gitContent: string | null;
  arrayBuffer: ArrayBuffer;
  loading: boolean;
  errorMsg: string;
  filePath: string;
  search: string;
  hash: string;
  /** 文件大小（字节），来自 HEAD 的 Content-Length；加载失败时为 0 */
  fileSize: number;
  /** 浏览器可直接消费的 URL（带 search/hash），用于 iframe / img / media */
  url: string;
  /** 重新读取文件内容；默认静默（保存成功后用），传 false 时显示 loading。 */
  reload: (silent?: boolean) => void;
}

class FileTooLargeError extends Error {}

function isTextContentType(contentType: string): boolean {
  const type = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!type) return true;
  return (
    type.startsWith("text/") ||
    type === "application/json" ||
    type === "application/xml" ||
    type === "application/javascript" ||
    type === "application/typescript" ||
    type === "application/x-sh" ||
    type === "application/toml" ||
    type === "application/yaml" ||
    type === "application/x-yaml" ||
    type === "image/svg+xml" ||
    type === "application/x-httpd-php"
  );
}

async function readBodyWithLimit(res: Response, maxSize: number): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxSize) {
        await reader.cancel();
        throw new FileTooLargeError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

export function useFile(
  source: FileSource,
  file: string,
  options: UseFileOptions = {},
): UseFileResult {
  const { encoding = "text", gitHead = false, maxSize = 10 * 1024 * 1024 } = options;
  const { t } = useTranslation();
  const { path: filePath, search, hash } = useMemo(() => parseFileReference(file), [file]);
  const sourceKey = fileSourceKey(source);
  const pathname = fileSourcePathname(source, filePath);
  const baseUrl = resolveFileUrl(pathname);
  const url = resolveFileUrl(`${pathname}${search}${hash}`);

  const [content, setContent] = useState("");
  const [gitContent, setGitContent] = useState<string | null>(null);
  const [arrayBuffer, setArrayBuffer] = useState<ArrayBuffer>(new ArrayBuffer(0));
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState("");
  const [fileSize, setFileSize] = useState(0);
  // 静默刷新标记：reload() 触发时跳过 loading/清空，避免保存后视图闪烁
  const silentRef = useRef(false);
  const [reloadToken, setReloadToken] = useState(0);

  const reload = useCallback((silent = true) => {
    silentRef.current = silent;
    setReloadToken((n) => n + 1);
  }, []);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const silent = silentRef.current;
    silentRef.current = false;
    const startedAt = Date.now();

    if (!silent) {
      // eslint-disable-next-line react/set-state-in-effect
      setErrorMsg("");
      setLoading(true);
      setContent("");
      setGitContent(null);
      setArrayBuffer(new ArrayBuffer(0));
      setFileSize(0);
    }

    async function load() {
      try {
        // 1. HEAD 预检：拿大小和 Content-Type，避免下载超大文件。
        let declaredSize = 0;
        let contentType = "";
        try {
          const head = await fetch(baseUrl, {
            method: "HEAD",
            cache: "no-cache",
            signal: controller.signal,
          });
          // HEAD 只是预检：405（不支持）、404、304（缓存已是最新）都继续让
          // GET 给出最终结果，避免自定义协议或条件请求误判文件不存在。
          if (!head.ok && head.status !== 405 && head.status !== 404 && head.status !== 304) {
            if (!active) return;
            setErrorMsg(t("fileDetail.errorLoading"));
            return;
          }
          if (head.ok) {
            const length = Number(head.headers.get("content-length"));
            declaredSize = Number.isFinite(length) ? length : 0;
            contentType = head.headers.get("content-type") ?? "";
            setFileSize(declaredSize);
            if (declaredSize > maxSize) {
              setErrorMsg(t("fileDetail.fileTooLarge"));
              return;
            }
          }
        } catch {
          // HEAD 不支持或网络层拒绝时退化为直接 GET；GET 仍会再次检查大小。
        }

        // 2. GET 实际内容。
        const res = await fetch(baseUrl, {
          cache: "no-cache",
          signal: controller.signal,
        });
        if (!active) return;
        if (!res.ok) {
          setErrorMsg(
            res.status === 404 ? t("fileDetail.fileNotFound") : t("fileDetail.errorLoading"),
          );
          return;
        }

        const responseType = res.headers.get("content-type") || contentType;
        const length = Number(res.headers.get("content-length"));
        const responseSize = Number.isFinite(length) ? length : 0;
        if (responseSize > maxSize) {
          await res.body?.cancel();
          setErrorMsg(t("fileDetail.fileTooLarge"));
          return;
        }

        if (encoding === "text" && !isTextContentType(responseType)) {
          await res.body?.cancel();
          setErrorMsg(t("fileDetail.fileFormatNotSupported"));
          return;
        }

        const bytes = await readBodyWithLimit(res, maxSize);
        if (!active) return;

        if (encoding === "base64") {
          setArrayBuffer(toArrayBuffer(bytes));
        } else {
          setContent(new TextDecoder().decode(bytes));
        }
        setFileSize(bytes.byteLength);

        if (gitHead && source.source === "project") {
          const gitRes = await fetch(resolveFileUrl(`${pathname}?git-ref=HEAD`), {
            cache: "no-store",
            signal: controller.signal,
          });
          if (!active) return;
          setGitContent(gitRes.ok ? await gitRes.text() : "");
        }

        if (!silent) {
          const elapsed = Date.now() - startedAt;
          if (elapsed < 300) {
            await new Promise((resolve) => setTimeout(resolve, 300 - elapsed));
          }
        }
      } catch (err) {
        if (!active) return;
        if (err instanceof FileTooLargeError) {
          setErrorMsg(t("fileDetail.fileTooLarge"));
        } else if (err instanceof DOMException && err.name === "AbortError") {
          return;
        } else {
          setErrorMsg(t("fileDetail.errorLoading"));
        }
      } finally {
        if (active) setLoading(false);
      }
    }

    void load();
    return () => {
      active = false;
      controller.abort();
    };
  }, [sourceKey, pathname, baseUrl, encoding, gitHead, maxSize, t, reloadToken, source.source]);

  // 提交、切换分支后 HEAD 版本会变，而工作区文件不一定变（不触发 fs-changed）：
  // 只重新拉取 HEAD 内容，不重读工作区文件，避免覆盖正在进行的编辑。
  const gitProjectId = source.source === "project" ? source.projectId : null;
  useEffect(() => {
    if (!gitHead || !gitProjectId) return;
    let controller: AbortController | null = null;
    const handler = (payload: { projectId: string }) => {
      if (payload.projectId !== gitProjectId) return;
      controller?.abort();
      const current = new AbortController();
      controller = current;
      void (async () => {
        try {
          const res = await fetch(resolveFileUrl(`${pathname}?git-ref=HEAD`), {
            cache: "no-store",
            signal: current.signal,
          });
          const text = res.ok ? await res.text() : "";
          // 主加载尚未完成时（gitContent 为 null）不更新，避免先于 content 到位而闪出整文件被删除的 diff
          if (!current.signal.aborted) setGitContent((prev) => (prev === null ? prev : text));
        } catch {
          // 请求被取消或失败时保留旧内容
        }
      })();
    };
    subscribe.on("git-changed", handler);
    return () => {
      subscribe.off("git-changed", handler);
      controller?.abort();
    };
  }, [gitHead, gitProjectId, pathname]);

  return {
    content,
    gitContent,
    arrayBuffer,
    loading,
    errorMsg,
    filePath,
    search,
    hash,
    fileSize,
    url,
    reload,
  };
}
