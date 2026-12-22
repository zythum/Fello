import { memo, Suspense, useCallback, useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { RefreshCw, Code, FolderOpen } from "lucide-react";
import { FileIcon } from "../../common/file-icon";
import { DetailHeader } from "../../common/detail-frame";
import { subscribe, isWebUI } from "../../../backend";
import { electron } from "../../../electron";
import { useAppStore } from "../../../store";
import { EDITOR_LABELS } from "../../../../shared/constants";
import { fileSourceKey, type FileSource } from "../../../../shared/file-source";
import { getFileAbsolutePath } from "../../../lib/file-actions";
import { getFileKind } from "./file-types";
import { parseFileReference } from "../../common/file-reference";
import { LoadingState } from "../../common/loading-state";
import { lazyNamed, preloadWhenIdle } from "../../../lib/lazy-named";
import { ImageDetail } from "./image-detail/image-detail";
import { HtmlDetail } from "./html-detail/html-detail";
import { MediaDetail } from "./media-detail/media-detail";
import { FallbackDetail } from "./fallback-detail/fallback-detail";

// 体积大的查看器按需加载：打开 Markdown 不必下载 PDF / Office 渲染器，反之亦然。
// 图片、HTML、音视频和兜底视图很小，保持同步，避免最常见的情形出现加载闪烁。
const CodeDetail = lazyNamed(() => import("./code-detail/code-detail"), "CodeDetail");
const MarkdownDetail = lazyNamed(
  () => import("./markdown-detail/markdown-detail"),
  "MarkdownDetail",
);
const ConversationDetail = lazyNamed(
  () => import("./conversation-detail/conversation-detail"),
  "ConversationDetail",
);
const PdfDetail = lazyNamed(() => import("./pdf-detail/pdf-detail"), "PdfDetail");
const DocxDetail = lazyNamed(() => import("./docx-detail/docx-detail"), "DocxDetail");
const PptxDetail = lazyNamed(() => import("./pptx-detail/pptx-detail"), "PptxDetail");
const XlsxDetail = lazyNamed(() => import("./xlsx-detail/xlsx-detail"), "XlsxDetail");

export interface FileDetailProps {
  source: FileSource | null;
  file: string | null;
  /** Hide “Add to Chat” in viewers when the host page has no chat context. */
  showAddToChat?: boolean;
  /**
   * 详情头部层级：
   * - `primary`：独立详情面板的顶部标题（h-12，参与窗口拖拽）
   * - `secondary`：嵌入其他页面内容区的二级标题（h-10，与文件面板 header 齐平，不参与拖拽）
   */
  headerLevel?: "primary" | "secondary";
  /** Extra controls rendered after the back/forward buttons (e.g. narrow-screen file tree toggle). */
  headerActions?: ReactNode;
}

function FileDetailImpl({
  source,
  file,
  showAddToChat = true,
  headerLevel = "primary",
  headerActions,
}: FileDetailProps) {
  const { t } = useTranslation();
  const editorName = useAppStore((s) => s.editor.name);
  const filePath = file ? parseFileReference(file).path : "";
  const fileKind = getFileKind(filePath);
  const sourceKey = source ? fileSourceKey(source) : "";
  const projectId = source?.source === "project" ? source.projectId : null;
  const [fileModified, setFileModified] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  // 代码和 Markdown 是最常打开的文件：空闲时提前下载，其余查看器第一次用到时再加载。
  useEffect(() => preloadWhenIdle([CodeDetail.preload, MarkdownDetail.preload]), []);

  // Reset modified state when file changes
  useEffect(() => {
    // eslint-disable-next-line react/set-state-in-effect
    setFileModified(false);
    setRefreshKey(0);
  }, [sourceKey, filePath]);

  // Listen for external file modifications (project files only; shares are snapshots)
  useEffect(() => {
    if (!projectId || !filePath) return;
    const handler = (payload: { projectId: string; changes: string[]; selfChanges?: string[] }) => {
      if (payload.projectId !== projectId || !payload.changes.includes(filePath)) return;
      // 应用自身保存触发的变更（selfChanges）不提示「文件已被修改」
      if (payload.selfChanges?.includes(filePath)) return;
      setFileModified(true);
    };
    subscribe.on("fs-changed", handler);
    return () => {
      subscribe.off("fs-changed", handler);
    };
  }, [projectId, filePath]);

  const handleRefresh = useCallback(() => {
    setFileModified(false);
    setRefreshKey((k) => k + 1);
  }, []);

  const handleRevealInFinder = useCallback(async () => {
    if (isWebUI || !source || !filePath) return;
    electron.revealInFinder(await getFileAbsolutePath(source, filePath));
  }, [source, filePath]);

  const handleOpenInEditor = useCallback(async () => {
    if (isWebUI || !source || !filePath) return;
    const absPath = await getFileAbsolutePath(source, filePath);
    electron.openInEditor(absPath, editorName);
  }, [source, filePath, editorName]);

  const canAddToChat = showAddToChat && source?.source === "project";

  return (
    <div className="flex flex-col w-full h-full min-w-0 relative overflow-hidden">
      <DetailHeader
        level={headerLevel}
        actions={
          fileModified && (
            <div className="flex items-center gap-2 px-2 py-1 rounded bg-sky-50 dark:bg-sky-950 border border-sky-200 dark:border-sky-800 text-xs text-sky-800 dark:text-sky-200">
              <span className="whitespace-nowrap">
                {t("fileDetail.fileModifiedNotice", "文件已被修改，请刷新")}
              </span>
              <button
                type="button"
                onClick={handleRefresh}
                className="flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-sky-200/60 hover:bg-sky-300/60 dark:bg-sky-800/50 dark:hover:bg-sky-700/50 transition-colors shrink-0"
                style={{ WebkitAppRegion: "no-drag" }}
              >
                <RefreshCw className="size-3" />
                {t("filePanel.refresh", "刷新")}
              </button>
            </div>
          )
        }
        trailingActions={headerActions}
      >
        <FileIcon name={filePath} className="size-4 shrink-0 text-muted-foreground/80" />
        <span className="min-w-0 truncate text-xs leading-tight text-foreground/60">
          {filePath}
        </span>
        {!isWebUI && (
          <div
            className="flex items-center gap-0.5 ml-0.5 shrink-0"
            style={{ WebkitAppRegion: "no-drag" }}
          >
            <button
              type="button"
              onClick={handleRevealInFinder}
              title={t("filePanel.revealInFinder")}
              className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground/60 hover:bg-muted-foreground/10 hover:text-foreground transition-colors"
            >
              <FolderOpen className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={handleOpenInEditor}
              title={t("filePanel.openInEditor", {
                editor: EDITOR_LABELS[editorName] ?? "Editor",
              })}
              className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground/60 hover:bg-muted-foreground/10 hover:text-foreground transition-colors"
            >
              <Code className="size-3.5" />
            </button>
          </div>
        )}
      </DetailHeader>

      {/* content */}
      {source && filePath && file && (
        <div className="relative flex-1 min-h-0 overflow-hidden">
          <Suspense fallback={<LoadingState />}>
            {fileKind === "conversation" ? (
              <ConversationDetail key={refreshKey} source={source} file={file} />
            ) : fileKind === "text" ? (
              <CodeDetail
                key={refreshKey}
                source={source}
                file={file}
                showAddToChat={canAddToChat}
              />
            ) : fileKind === "markdown" ? (
              <MarkdownDetail
                key={refreshKey}
                source={source}
                file={file}
                showAddToChat={canAddToChat}
              />
            ) : fileKind === "image" ? (
              <ImageDetail key={refreshKey} source={source} file={file} />
            ) : fileKind === "pdf" ? (
              <PdfDetail key={refreshKey} source={source} file={file} />
            ) : fileKind === "docx" ? (
              <DocxDetail key={refreshKey} source={source} file={file} />
            ) : fileKind === "pptx" ? (
              <PptxDetail key={refreshKey} source={source} file={file} />
            ) : fileKind === "xlsx" ? (
              <XlsxDetail key={refreshKey} source={source} file={file} />
            ) : fileKind === "html" ? (
              <HtmlDetail
                key={refreshKey}
                source={source}
                file={file}
                showAddToChat={canAddToChat}
              />
            ) : fileKind === "audio" || fileKind === "video" ? (
              <MediaDetail key={refreshKey} source={source} file={file} kind={fileKind} />
            ) : (
              <FallbackDetail source={source} file={file} />
            )}
          </Suspense>
        </div>
      )}
    </div>
  );
}

export const FileDetail = memo(FileDetailImpl);
