import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import {
  Code,
  Copy,
  Eye,
  FolderOpen,
  Loader2,
  MessageSquarePlus,
  Search,
  Trash2,
} from "lucide-react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { FileMatchRow } from "@/components/common/file-match-row";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { EDITOR_LABELS } from "../../../../shared/constants";
import { cn } from "@/lib/utils";
import { isWebUI } from "../../../backend";
import { useAppStore } from "../../../store";
import { resolveGitRowBadge } from "../tree/git-status";
import { basename } from "../tree/tree-utils";
import type { FileTreeActions } from "../tree/types";
import type { FileSearchResultItem } from "./use-file-panel-search";

export function fileSearchResultId(index: number) {
  return `file-panel-search-result-${index}`;
}

export interface FileSearchResultsProps {
  results: FileSearchResultItem[];
  activeIndex: number;
  previewFileId: string | null;
  gitStatusMap: Map<string, string>;
  loading: boolean;
  deletedIds: ReadonlySet<string>;
  actions: FileTreeActions;
  showAddToChat?: boolean;
  onSelect: (item: FileSearchResultItem) => void;
  onActiveChange: (index: number) => void;
  onDelete: (item: FileSearchResultItem) => void;
}

/** 搜索模式下的扁平结果列表：文件名 + 小号父目录，行样式对齐 git 面板。 */
export function FileSearchResults({
  results,
  activeIndex,
  previewFileId,
  gitStatusMap,
  loading,
  deletedIds,
  actions,
  showAddToChat = true,
  onSelect,
  onActiveChange,
  onDelete,
}: FileSearchResultsProps) {
  const { t } = useTranslation();
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    containerRef.current
      ?.querySelector(`[data-file-search-index="${activeIndex}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, results]);

  if (results.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 text-muted-foreground">
        {loading ? (
          <>
            <Loader2 className="size-4 animate-spin text-muted-foreground/60" />
            <p className="text-xs text-muted-foreground/70">{t("filePanel.searching")}</p>
          </>
        ) : (
          <>
            <div className="flex size-10 items-center justify-center rounded-full bg-muted">
              <Search className="size-5 text-muted-foreground/60" />
            </div>
            <p className="text-xs text-muted-foreground/70">{t("filePanel.searchNoResults")}</p>
          </>
        )}
      </div>
    );
  }

  return (
    <ScrollArea className="min-h-0 flex-1 px-1">
      <div
        ref={containerRef}
        id="file-panel-search-results"
        role="listbox"
        aria-label={t("filePanel.search")}
        className="py-1"
      >
        {results.map((item, index) => {
          const name = basename(item.id);
          const status = gitStatusMap.get(item.id);
          const { text: statusText, color: statusColor } = status
            ? resolveGitRowBadge(status)
            : { text: "", color: "" };
          const statusBadge = statusText ? (
            <span
              className={cn(
                "mx-1 shrink-0 text-[0.625rem] font-medium tracking-tighter",
                statusColor,
              )}
            >
              {statusText}
            </span>
          ) : null;
          const isActive = index === activeIndex;
          const isPreview = item.id === previewFileId;
          const isDeleted = deletedIds.has(item.id);

          if (isDeleted) {
            return (
              <div
                key={item.id}
                id={fileSearchResultId(index)}
                role="option"
                aria-selected={false}
                aria-disabled
                data-file-search-index={index}
                title={item.id}
                className="flex h-6 cursor-default select-none items-center gap-1.5 rounded-md px-1.5 text-sx leading-none text-muted-foreground/40 line-through opacity-50 pointer-events-none"
              >
                <FileMatchRow
                  name={name}
                  path={item.id}
                  trailing={statusBadge}
                  className="w-full"
                />
              </div>
            );
          }

          return (
            <ContextMenu
              key={item.id}
              onOpenChange={(open, eventDetails) => {
                if (!open) return;
                // 触屏长按没有 hover / contextmenu，打开菜单时同步高亮与选中
                onActiveChange(index);
                const native = eventDetails.event;
                actions.select(
                  item.id,
                  native instanceof MouseEvent
                    ? { metaKey: native.metaKey, shiftKey: native.shiftKey }
                    : undefined,
                );
              }}
            >
              <ContextMenuTrigger
                render={
                  <div
                    id={fileSearchResultId(index)}
                    role="option"
                    aria-selected={isActive}
                    data-file-search-index={index}
                    title={item.id}
                    className={cn(
                      "flex h-6 cursor-default select-none items-center gap-1.5 rounded-md px-1.5 text-sx leading-none",
                      isActive
                        ? "bg-sidebar-accent text-foreground"
                        : isPreview
                          ? "bg-sidebar-accent/60 text-foreground/80"
                          : "text-foreground/60 hover:bg-sidebar-accent/50 hover:text-foreground",
                    )}
                  />
                }
                onMouseDown={(event) => {
                  // 左键点击保持输入框焦点；右键交给 ContextMenu 处理。
                  if (event.button === 0) event.preventDefault();
                }}
                onClick={() => onSelect(item)}
                onMouseEnter={() => onActiveChange(index)}
                onContextMenu={(event) => {
                  event.stopPropagation();
                }}
              >
                <FileMatchRow
                  name={name}
                  path={item.id}
                  matches={item.matches}
                  trailing={statusBadge}
                  className="w-full"
                />
              </ContextMenuTrigger>
              <ContextMenuContent>
                <ContextMenuItem onClick={() => onSelect(item)}>
                  <Eye />
                  {t("filePanel.view")}
                </ContextMenuItem>
                {showAddToChat && (
                  <>
                    <ContextMenuSeparator />
                    <ContextMenuItem onClick={() => actions.addToChat(item.id)}>
                      <MessageSquarePlus />
                      {t("filePanel.addToChat")}
                    </ContextMenuItem>
                  </>
                )}
                <ContextMenuSeparator />
                <ContextMenuItem onClick={() => actions.copyPath(item.id, true)}>
                  <Copy />
                  {t("filePanel.copyPath")}
                </ContextMenuItem>
                <ContextMenuItem onClick={() => actions.copyPath(item.id, false)}>
                  <Copy />
                  {t("filePanel.copyRelativePath")}
                </ContextMenuItem>
                {!isWebUI && (
                  <>
                    <ContextMenuSeparator />
                    <ContextMenuItem onClick={() => actions.revealInFinder(item.id)}>
                      <FolderOpen />
                      {t("filePanel.revealInFinder")}
                    </ContextMenuItem>
                    <ContextMenuItem onClick={() => actions.openInEditor(item.id)}>
                      <Code />
                      {t("filePanel.openInEditor", {
                        editor: EDITOR_LABELS[useAppStore.getState().editor.name] ?? "Editor",
                      })}
                    </ContextMenuItem>
                  </>
                )}
                <ContextMenuSeparator />
                <ContextMenuItem variant="destructive" onClick={() => onDelete(item)}>
                  <Trash2 />
                  {t("filePanel.delete")}
                </ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
          );
        })}
      </div>
    </ScrollArea>
  );
}
