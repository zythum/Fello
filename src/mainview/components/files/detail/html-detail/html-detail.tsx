import { useState, useMemo, useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import { copyText } from "@/lib/clipboard";
import { ExternalLink, RotateCcw, MessageSquarePlus, Copy, FolderOpen, Code } from "lucide-react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useAppStore } from "../../../../store";
import { isWebUI, webUIBaseUrl } from "../../../../backend";
import { EDITOR_LABELS } from "../../../../../shared/constants";
import type { FileSource } from "../../../../../shared/file-source";
import { electron } from "../../../../electron";
import { fileSourcePathname, fileSourceUrl } from "../../../../lib/file-source";
import { getFileAbsolutePath, getFileRelativePath } from "../../../../lib/file-actions";
import { ErrorState, LoadingState } from "../../../common/loading-state";
import { useFile } from "../common/use-file";
import type { ViewMode } from "../common/file-view-tabs";
import { FileViewTabs } from "../common/file-view-tabs";
import { CodeView } from "../../../common/code-view";
import { CodeCompareView } from "../../../common/code-compare-view";
import {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
} from "@/components/ui/context-menu";

interface HtmlDetailProps {
  source: FileSource;
  file: string;
  /** 是否显示 “Add to Chat”（任务产物等没有聊天上下文的场景传 false）。 */
  showAddToChat?: boolean;
}

export function HtmlDetail({ source, file, showAddToChat = true }: HtmlDetailProps) {
  const { t } = useTranslation();
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [viewMode, setViewMode] = useState<ViewMode>("preview");
  const [contextSelectedText, setContextSelectedText] = useState<string | null>(null);

  const { content, gitContent, loading, errorMsg, filePath, search, hash, reload } = useFile(
    source,
    file,
    { gitHead: true },
  );

  // useFile already performs the HEAD/GET existence check; the iframe can use
  // the same URL and the directory→index.html fallback is handled by serveFile.
  const pathname = useMemo(
    () => `${fileSourcePathname(source, filePath)}${search}${hash}`,
    [source, filePath, search, hash],
  );
  const iframeUrl = useMemo(
    () => fileSourceUrl(source, filePath, `${search}${hash}`),
    [source, filePath, search, hash],
  );

  const httpUrl = useMemo(() => {
    if (!webUIBaseUrl) return null;
    return `${webUIBaseUrl}${pathname}`;
  }, [pathname]);

  const handleOpenExternal = useCallback(() => {
    if (!httpUrl) return;
    if (isWebUI) {
      window.open(httpUrl, "_blank", "noopener,noreferrer");
    } else {
      electron.openInBrowser(httpUrl);
    }
  }, [httpUrl]);

  // Use a counter as a key to force iframe re-mount on retry
  const [retryKey, setRetryKey] = useState(0);

  const handleRetry = useCallback(() => {
    reload(false);
    setRetryKey((k) => k + 1);
  }, [reload]);

  // Available view modes
  const viewModes: ViewMode[] =
    source.source === "project" && gitContent != null
      ? ["preview", "code", "compare"]
      : ["preview", "code"];

  // ── Context menu handlers ──
  const handleMenuOpenChange = useCallback((open: boolean) => {
    if (open) setContextSelectedText(window.getSelection()?.toString() ?? "");
    else setContextSelectedText(null);
  }, []);

  const handleCopySelected = useCallback(() => {
    if (contextSelectedText) copyText(contextSelectedText);
  }, [contextSelectedText]);

  const handleCopyFileContent = useCallback(() => {
    if (content) copyText(content);
  }, [content]);

  const handleAddFileToChat = useCallback(() => {
    document.dispatchEvent(
      new CustomEvent("fello-add-to-chat", {
        detail: [{ id: filePath, name: filePath, isFolder: false }],
      }),
    );
  }, [filePath]);

  const handleCopyPath = useCallback(async () => {
    await copyText(await getFileAbsolutePath(source, filePath));
  }, [source, filePath]);

  const handleCopyRelativePath = useCallback(async () => {
    await copyText(await getFileRelativePath(source, filePath));
  }, [source, filePath]);

  const handleRevealInFinder = useCallback(async () => {
    if (isWebUI) return;
    electron.revealInFinder(await getFileAbsolutePath(source, filePath));
  }, [source, filePath]);

  const handleOpenInEditor = useCallback(async () => {
    if (isWebUI) return;
    const absPath = await getFileAbsolutePath(source, filePath);
    const editorName = useAppStore.getState().editor.name;
    electron.openInEditor(absPath, editorName);
  }, [source, filePath]);

  const contextMenuItems = (
    <ContextMenuContent>
      {contextSelectedText && (
        <ContextMenuItem onClick={handleCopySelected}>
          <Copy /> {t("contextMenu.copy")}
        </ContextMenuItem>
      )}
      <ContextMenuItem onClick={handleCopyFileContent}>
        <Copy /> {t("fileDetail.copyFileContent")}
      </ContextMenuItem>
      <ContextMenuSeparator />
      {showAddToChat && (
        <>
          <ContextMenuItem onClick={handleAddFileToChat}>
            <MessageSquarePlus /> {t("fileDetail.addFileToChat")}
          </ContextMenuItem>
          <ContextMenuSeparator />
        </>
      )}
      <ContextMenuItem onClick={handleCopyPath}>
        <Copy /> {t("filePanel.copyPath")}
      </ContextMenuItem>
      <ContextMenuItem onClick={handleCopyRelativePath}>
        <Copy /> {t("filePanel.copyRelativePath")}
      </ContextMenuItem>
      {!isWebUI && (
        <ContextMenuItem onClick={handleRevealInFinder}>
          <FolderOpen /> {t("filePanel.revealInFinder")}
        </ContextMenuItem>
      )}
      {!isWebUI && (
        <ContextMenuItem onClick={handleOpenInEditor}>
          <Code />{" "}
          {t("filePanel.openInEditor", {
            editor: EDITOR_LABELS[useAppStore.getState().editor.name] ?? "Editor",
          })}
        </ContextMenuItem>
      )}
    </ContextMenuContent>
  );

  if (loading) return <LoadingState />;
  if (errorMsg) {
    return (
      <div className="relative h-full flex flex-col items-center justify-center gap-4 p-8">
        <ErrorState message={errorMsg} />
        <button
          type="button"
          onClick={handleRetry}
          className="flex items-center gap-2 px-4 py-2 rounded-lg bg-muted hover:bg-muted/80 text-sm transition-colors"
        >
          <RotateCcw className="size-4" />
          {t("htmlDetail.retry", "Retry")}
        </button>
      </div>
    );
  }

  return (
    <div className="relative h-full w-full overflow-hidden">
      {viewMode === "preview" ? (
        <div className="h-full w-full flex flex-col">
          {/* Thin toolbar for Open in Browser / Retry */}
          <div className="h-10 shrink-0 flex items-center justify-between pl-3 pr-2 border-b border-border bg-background/80">
            <span className="text-xs text-muted-foreground truncate mr-4">{iframeUrl}</span>
            <div className="flex items-center shrink-0">
              <button
                type="button"
                onClick={handleOpenExternal}
                disabled={!httpUrl}
                className="flex items-center size-6 justify-center rounded text-xs text-muted-foreground hover:text-foreground hover:bg-muted transition-colors disabled:opacity-40 disabled:pointer-events-none"
                title={
                  httpUrl
                    ? t("htmlDetail.openInBrowser", "Open in browser")
                    : t("htmlDetail.webuiNotEnabled", "Enable WebUI first to open in browser")
                }
              >
                <ExternalLink className="size-3.5" />
              </button>
              <button
                type="button"
                onClick={handleRetry}
                className="flex items-center size-6 justify-center rounded text-xs text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                title={t("htmlDetail.refresh", "Refresh")}
              >
                <RotateCcw className="size-3" />
              </button>
            </div>
          </div>

          {/* Iframe — key={retryKey} forces re-mount when retrying */}
          <iframe
            key={retryKey}
            ref={iframeRef}
            src={iframeUrl}
            className="flex-1 w-full border-0 bg-white"
            sandbox="allow-scripts allow-popups allow-forms allow-modals"
            title={filePath}
          />
        </div>
      ) : viewMode === "code" ? (
        <ScrollArea className="w-full h-full">
          <ContextMenu onOpenChange={handleMenuOpenChange}>
            <ContextMenuTrigger className="h-full">
              <CodeView
                className="min-h-full"
                content={content}
                filename={filePath}
                addLineToChat={showAddToChat}
              />
            </ContextMenuTrigger>
            {contextMenuItems}
          </ContextMenu>
        </ScrollArea>
      ) : (
        <ScrollArea className="w-full h-full">
          <ContextMenu onOpenChange={handleMenuOpenChange}>
            <ContextMenuTrigger className="h-full">
              <CodeCompareView
                className="min-h-full"
                oldContent={gitContent ?? ""}
                newContent={content}
                filename={filePath}
                addLineToChat={showAddToChat}
              />
            </ContextMenuTrigger>
            {contextMenuItems}
          </ContextMenu>
        </ScrollArea>
      )}

      {/* bottom tabs */}
      <FileViewTabs viewMode={viewMode} viewModes={viewModes} onViewModeChange={setViewMode} />
    </div>
  );
}
