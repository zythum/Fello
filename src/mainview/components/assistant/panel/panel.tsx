import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { CalendarDays, Folders, PanelRightClose, SquareChevronRight } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { FilePanel } from "../../files/panel/file-panel";
import type { AssistantDiary, AssistantWorkerInfo } from "../../../../shared/schema";
import { useFocusTarget, useFocusTargetRegistry } from "../../../lib/keyboard";
import { usePanelContentWidth } from "../../../lib/use-panel-content-width";
import { CalendarPanel } from "./calendar-panel/calendar-panel";
import { WorkerPanel } from "./worker-panel/worker-panel";

export type PanelTab = "files" | "calendar" | "workers";

interface PanelProps {
  /** 面板是否展开。收起时宽度归零但仍挂载。 */
  open: boolean;
  /** 收起 / 展开过渡动画进行中，期间冻结内容宽度避免重新排版。 */
  transitioning: boolean;
  tab: PanelTab;
  onTabChange: (tab: PanelTab) => void;
  /** 收起按钮的入口，和 Session 的面板一致。 */
  onOpenChange: (open: boolean) => void;
  /** 窄屏抽屉内渲染：宽度由 Sheet 决定，不再冻结 ResizablePanel 的展开宽度。 */
  inDrawer?: boolean;
  assistantId: string;
  /** Virtual project id of this assistant's workspace. */
  projectId: string;
  /** Assistant workspace (the virtual project's cwd). */
  workspace: string;
  previewFileId: string | null;
  onPreviewFile: (file: string) => void;
  /** Opens a diary entry in the detail column, with the server time zone used by the calendar. */
  onOpenDiary: (diary: AssistantDiary, timeZone: string) => void;
  /** Opens a worker's read-only transcript in the detail column. */
  onOpenWorker: (worker: AssistantWorkerInfo) => void;
}

export function Panel({
  open,
  transitioning,
  tab,
  onTabChange,
  onOpenChange,
  inDrawer = false,
  assistantId,
  projectId,
  workspace,
  previewFileId,
  onPreviewFile,
  onOpenDiary,
  onOpenWorker,
}: PanelProps) {
  const { t } = useTranslation();
  const { focus } = useFocusTargetRegistry();
  // 260 与 assistant.tsx 里 ResizablePanel 的 defaultSize 一致
  // 抽屉里没有 ResizablePanel 的 flex-grow 可反算，宽度由 Sheet 决定，跳过冻结
  const { ref: contentRef, style: contentStyle } = usePanelContentWidth(
    inDrawer || open,
    !inDrawer && transitioning,
    260,
  );
  const panelStyle = inDrawer ? undefined : contentStyle;
  const focusFileTree = useCallback(() => {
    if (tab !== "files") onTabChange("files");
    onOpenChange(true);
    // Wait one frame so the panel is expanded and its inert attribute is gone.
    window.requestAnimationFrame(() => focus("file-tree-content"));
  }, [focus, onOpenChange, onTabChange, tab]);
  useFocusTarget("file-tree", focusFileTree);

  return (
    // 收起 / 展开动画期间由 contentStyle 冻结为收起瞬间的实际宽度
    <div
      ref={contentRef}
      style={panelStyle}
      className="flex h-full w-full overflow-hidden flex-col min-h-0 bg-background"
    >
      <Tabs
        value={tab}
        onValueChange={(v) => onTabChange(v as PanelTab)}
        className="flex h-full flex-col min-h-0 gap-0"
      >
        <div
          className={cn(
            "shrink-0 border-b border-border h-12 flex items-center gap-1",
            // 抽屉里没有收起按钮，左右内边距取对称值，避免 tabs 偏左
            inDrawer ? "px-2" : "pl-2 pr-1",
          )}
        >
          <TabsList className="flex-1 gap-0" variant="default">
            <TabsTrigger value="calendar" className="flex-1 min-w-0 text-xs gap-1.5">
              <CalendarDays className="size-3.5 shrink-0" />
              <span className="min-w-0 truncate">{t("assistant.calendar.title", "Calendar")}</span>
            </TabsTrigger>
            <TabsTrigger value="files" className="flex-1 min-w-0 text-xs gap-1.5">
              <Folders className="size-3.5 shrink-0" />
              <span className="min-w-0 truncate">{t("panel.files", "Files")}</span>
            </TabsTrigger>
            <TabsTrigger value="workers" className="flex-1 min-w-0 text-xs gap-1.5">
              <SquareChevronRight className="size-3.5 shrink-0" />
              <span className="min-w-0 truncate">{t("assistant.workers.title", "Workers")}</span>
            </TabsTrigger>
          </TabsList>
          {/* 抽屉模式收起按钮由 chat header 的开关接管（与 sidebar 抽屉一致），这里不再重复提供 */}
          {!inDrawer && (
            <Button
              variant="ghost"
              size="icon"
              onClick={() => onOpenChange(false)}
              title={t("panel.collapse", "Collapse panel")}
              aria-label={t("panel.collapse", "Collapse panel")}
              className="mr-0.5 text-sidebar-foreground/60 hover:text-sidebar-foreground/70"
            >
              <PanelRightClose className="size-4" />
            </Button>
          )}
        </div>

        <TabsContent value="calendar" keepMounted className="flex-1 min-h-0 w-full overflow-hidden">
          <CalendarPanel assistantId={assistantId} onOpenDiary={onOpenDiary} />
        </TabsContent>
        <TabsContent value="files" keepMounted className="flex-1 min-h-0 w-full overflow-hidden">
          <FilePanel
            projectId={projectId}
            cwd={workspace}
            previewFileId={previewFileId}
            onPreviewFile={onPreviewFile}
          />
        </TabsContent>
        <TabsContent value="workers" keepMounted className="flex-1 min-h-0 w-full overflow-hidden">
          <WorkerPanel assistantId={assistantId} onOpenWorker={onOpenWorker} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
