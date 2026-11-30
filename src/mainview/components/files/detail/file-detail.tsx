import { memo, useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { X, RefreshCw, Code, FolderOpen } from "lucide-react";
import { FileIcon } from "../../common/file-icon";
import { subscribe, isWebUI } from "../../../backend";
import { electron } from "../../../electron";
import { useAppStore } from "../../../store";
import { EDITOR_LABELS } from "../../../../shared/constants";
import { fileSourceKey, type FileSource } from "../../../../shared/file-source";
import { getFileAbsolutePath } from "../../../lib/file-actions";
import { getFileKind } from "./file-types";
import { parseFileReference } from "../../common/file-reference";
import { CodeDetail } from "./code-detail/code-detail";
import { MarkdownDetail } from "./markdown-detail/markdown-detail";
import { ImageDetail } from "./image-detail/image-detail";
import { PdfDetail } from "./pdf-detail/pdf-detail";
import { DocxDetail } from "./docx-detail/docx-detail";
import { PptxDetail } from "./pptx-detail/pptx-detail";
import { XlsxDetail } from "./xlsx-detail/xlsx-detail";
import { HtmlDetail } from "./html-detail/html-detail";
import { MediaDetail } from "./media-detail/media-detail";
import { ConversationDetail } from "./conversation-detail/conversation-detail";
import { FallbackDetail } from "./fallback-detail/fallback-detail";
import { cn } from "@/lib/utils";

export interface FileDetailProps {
  compact: boolean;
  source: FileSource | null;
  file: string | null;
  onClose?: () => void;
  /** Hide “Add to Chat” in viewers when the host page has no chat context. */
  showAddToChat?: boolean;
  /**
   * 详情头部层级：
   * - `primary`：独立详情面板的顶部标题（h-12，参与窗口拖拽）
   * - `secondary`：嵌入其他页面内容区的二级标题（h-10，与文件面板 header 齐平，不参与拖拽）
   */
  headerLevel?: "primary" | "secondary";
}

function FileDetailImpl({
  compact,
  source,
  file,
  onClose,
  showAddToChat = true,
  headerLevel = "primary",
}: FileDetailProps) {
  const { t } = useTranslation();
  const editorName = useAppStore((s) => s.editor.name);
  const filePath = file ? parseFileReference(file).path : "";
  const fileKind = getFileKind(filePath);
  const sourceKey = source ? fileSourceKey(source) : "";
  const projectId = source?.source === "project" ? source.projectId : null;
  const [fileModified, setFileModified] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  const sidebarOpen = useAppStore((s) => s.sidebarOpen);
  const isMacApp = useAppStore((s) => s.isMacApp);
  const isFullScreen = useAppStore((s) => s.isFullScreen);
  const showMacTrafficLightSpace = compact && isMacApp && !isFullScreen;
  const isSecondaryHeader = headerLevel === "secondary";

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

  const handleClose = useCallback(() => {
    onClose?.();
  }, [onClose]);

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
      {/* header */}
      <div
        className={cn(
          "shrink-0 border-b border-border flex items-center justify-between gap-2 px-2 bg-background transition-[padding]",
          isSecondaryHeader ? "h-10" : "h-12",
          !compact ? "" : sidebarOpen ? "pl-2.5" : showMacTrafficLightSpace ? "pl-27" : "pl-10",
        )}
        style={isSecondaryHeader ? undefined : { WebkitAppRegion: "drag" }}
      >
        <div className="flex items-center min-w-0 flex-1">
          <div className="min-w-0 flex items-center gap-1.5">
            <FileIcon name={filePath} className="size-4 shrink-0 text-muted-foreground/80" />
            <div className="flex flex-col min-w-0">
              <span className="text-xs truncate leading-tight text-foreground/60">{filePath}</span>
            </div>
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
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {fileModified && (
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
          )}
          {onClose && (
            <button
              type="button"
              onClick={handleClose}
              className="flex size-6 shrink-0 items-center justify-center rounded hover:bg-muted-foreground/10 text-muted-foreground hover:text-foreground transition-colors"
              style={{ WebkitAppRegion: "no-drag" }}
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* content */}
      {source && filePath && file && (
        <div className="relative flex-1 min-h-0 overflow-hidden">
          {fileKind === "conversation" ? (
            <ConversationDetail key={refreshKey} source={source} file={file} />
          ) : fileKind === "text" ? (
            <CodeDetail key={refreshKey} source={source} file={file} showAddToChat={canAddToChat} />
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
            <HtmlDetail key={refreshKey} source={source} file={file} showAddToChat={canAddToChat} />
          ) : fileKind === "audio" || fileKind === "video" ? (
            <MediaDetail key={refreshKey} source={source} file={file} kind={fileKind} />
          ) : (
            <FallbackDetail source={source} file={file} />
          )}
        </div>
      )}
    </div>
  );
}

export const FileDetail = memo(FileDetailImpl);
