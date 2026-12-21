import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AssistantDiary, AssistantStatus, AssistantWorkerInfo } from "../../../shared/schema";
import type { FilePreviewTarget } from "../../../shared/file-source";
import { assistantProjectId } from "../../../shared/assistant";
import { request, subscribe } from "../../backend";
import { useAppStore } from "../../store";
import { loadSession, SessionLifecycleBusyError } from "../../lib/session-lifecycle";
import { useDetailHistory, type IsSameEntry } from "../../lib/detail-history";
import { DetailFrame } from "../common/detail-frame";
import { FileDetail } from "../files/detail/file-detail";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { useIsNarrowViewport } from "../../lib/viewport";
import { cn } from "@/lib/utils";
import { useTtsAutoRead } from "../../lib/tts/use-tts-auto-read";
import { AssistantChat } from "./chat/chat";
import { DiaryDetail } from "./detail/diary-detail";
import { MemoryDetail } from "./detail/memory-detail";
import { WorkerDetail } from "./detail/worker-detail";
import { Panel, type PanelTab } from "./panel/panel";

/** Everything the assistant detail column can show. Each one is an entry in the back/forward history. */
type AssistantDetailEntry =
  | { kind: "file"; file: string }
  | { kind: "diary"; diary: AssistantDiary; timeZone: string }
  | { kind: "memory" }
  | { kind: "worker"; worker: AssistantWorkerInfo };

const isSameAssistantDetail: IsSameEntry<AssistantDetailEntry> = (a, b) => {
  if (a.kind === "file" && b.kind === "file") return a.file === b.file;
  if (a.kind === "diary" && b.kind === "diary") return a.diary.file === b.diary.file;
  if (a.kind === "worker" && b.kind === "worker") return a.worker.id === b.worker.id;
  return a.kind === b.kind;
};

/**
 * 个人助理页面：负责状态订阅、详情 / 面板布局与初始化遮罩。
 * 聊天列（header / 消息流 / 输入区 / Ask User）在 `./chat/`，与 session 的 `session/chat/` 对应。
 */
export function Assistant({ assistantId }: { assistantId: string }) {
  const { t } = useTranslation();
  const assistantConfig = useAppStore((state) =>
    state.assistants.find((item) => item.id === assistantId),
  );
  const assistantName = assistantConfig?.name?.trim() || t("assistant.title", "Personal Assistant");
  const projectId = assistantProjectId(assistantId);

  const [panelTab, setPanelTab] = useState<PanelTab>("calendar");
  // Detail column: one back/forward history. Closing the detail clears it.
  const detailHistory = useDetailHistory<AssistantDetailEntry>(isSameAssistantDetail);
  const { push: pushDetail, close: closeDetail } = detailHistory;
  const detailEntry = detailHistory.current;
  const detailFile = detailEntry?.kind === "file" ? detailEntry.file : null;
  const [mainEl, setMainEl] = useState<HTMLElement | null>(null);
  const [compact, setCompact] = useState(false);
  const panelOpen = useAppStore((state) => state.panelOpen);
  const setPanelOpen = useAppStore((state) => state.setPanelOpen);
  const panelDrawerOpen = useAppStore((state) => state.panelDrawerOpen);
  const setPanelDrawerOpen = useAppStore((state) => state.setPanelDrawerOpen);
  const openPanel = useAppStore((state) => state.openPanel);
  const panelTransitioning = useAppStore((state) => state.panelTransitioning);
  const isNarrowViewport = useIsNarrowViewport();
  const [status, setStatus] = useState<AssistantStatus | null>(null);

  // 离开窄屏时复位抽屉态，避免跨断点缩放后残留（与 router.tsx 对侧栏抽屉的处理一致）。
  useEffect(() => {
    if (!isNarrowViewport) setPanelDrawerOpen(false);
  }, [isNarrowViewport, setPanelDrawerOpen]);

  // 切换助理时收起面板抽屉，避免全局抽屉状态带到另一个助理。
  useEffect(() => {
    setPanelDrawerOpen(false);
  }, [assistantId, setPanelDrawerOpen]);

  // Keep the source object stable so the memoized FileDetail does not re-render
  // on every assistant stream/status update.
  const fileSource = useMemo(() => ({ source: "project" as const, projectId }), [projectId]);
  useTtsAutoRead(assistantId);

  useEffect(() => {
    let active = true;

    const onStatus = (detail: { assistantId: string; status: AssistantStatus }) => {
      if (active && detail.assistantId === assistantId) setStatus(detail.status);
    };
    subscribe.on("assistant-status-changed", onStatus);

    // 状态与历史分开拉取：助理是伪会话，历史加载 / isLoading / pending 语义
    // 直接复用会话视图的同一条管线（后端已按 isAssistantSession 分派）。
    void request
      .getAssistantStatus({ assistantId })
      .then((nextStatus) => {
        if (active) setStatus(nextStatus);
      })
      .catch((error: unknown) => {
        if (!active) return;
        setStatus({
          connectionStatus: "error",
          error: error instanceof Error ? error.message : String(error),
          sourceAgentId: null,
          enabled: true,
          workspace: "",
          isStreaming: false,
          dreaming: false,
          models: null,
          thoughtLevels: null,
        });
      });

    // 与会话视图一致：只有从未加载过历史时才读盘。离开页面期间到达的通知由 App.tsx 的
    // 全局 session-update 管线写进同一个 store 桶，不需要每次挂载都重读一遍。
    const state = useAppStore.getState().getSessionState(assistantId);
    const shouldLoadHistory = state.messages.length === 0 && state.loadedAt === null;
    void loadSession(assistantId, { loadHistory: shouldLoadHistory }).catch((error: unknown) => {
      // StrictMode 二次挂载会与第一次加载撞锁：历史已由第一次加载写回，忽略即可。
      if (error instanceof SessionLifecycleBusyError) return;
      console.error(`[assistant:${assistantId}] Failed to load:`, error);
    });

    return () => {
      active = false;
      subscribe.off("assistant-status-changed", onStatus);
    };
  }, [assistantId]);

  // Tool/share bubbles dispatch this when their preview button is clicked.
  useEffect(() => {
    const handlePreviewFile = (event: Event) => {
      const detail = (event as CustomEvent<FilePreviewTarget>).detail;
      if (!detail?.relativePath) return;
      if (detail.source === "share") return;
      if (detail.projectId !== projectId) return;
      pushDetail({ kind: "file", file: detail.relativePath });
    };
    document.addEventListener("fello-preview-file", handlePreviewFile);
    return () => document.removeEventListener("fello-preview-file", handlePreviewFile);
  }, [projectId, pushDetail]);

  useEffect(() => {
    if (!mainEl) return;
    const callback = () => setCompact(mainEl.offsetWidth < 1000);
    const observer = new ResizeObserver(callback);
    observer.observe(mainEl);
    callback();
    return () => observer.disconnect();
  }, [mainEl]);

  const hasDetail = detailEntry !== null;

  // 窄屏下面板是抽屉，选中条目后收起抽屉让详情列可见
  const openFile = useCallback(
    (file: string) => {
      if (isNarrowViewport) setPanelDrawerOpen(false);
      pushDetail({ kind: "file", file });
    },
    [isNarrowViewport, pushDetail, setPanelDrawerOpen],
  );

  const openDiary = useCallback(
    (diary: AssistantDiary, timeZone: string) => {
      if (isNarrowViewport) setPanelDrawerOpen(false);
      pushDetail({ kind: "diary", diary, timeZone });
    },
    [isNarrowViewport, pushDetail, setPanelDrawerOpen],
  );

  const openMemory = useCallback(() => pushDetail({ kind: "memory" }), [pushDetail]);

  const openWorker = useCallback(
    (worker: AssistantWorkerInfo) => {
      if (isNarrowViewport) setPanelDrawerOpen(false);
      pushDetail({ kind: "worker", worker });
    },
    [isNarrowViewport, pushDetail, setPanelDrawerOpen],
  );

  // 桌面端嵌在 ResizablePanel 里；窄屏放进右侧 Sheet 抽屉，宽度与开关状态都由抽屉接管。
  const panelElement = (
    <Panel
      open={isNarrowViewport ? panelDrawerOpen : panelOpen}
      transitioning={isNarrowViewport ? false : panelTransitioning}
      tab={panelTab}
      onTabChange={setPanelTab}
      onOpenChange={isNarrowViewport ? setPanelDrawerOpen : setPanelOpen}
      inDrawer={isNarrowViewport}
      assistantId={assistantId}
      projectId={projectId}
      workspace={status?.workspace ?? ""}
      previewFileId={detailFile}
      onPreviewFile={openFile}
      onOpenDiary={openDiary}
      onOpenWorker={openWorker}
    />
  );

  return (
    <main
      ref={setMainEl}
      className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-background"
    >
      {/* 与 Session 一致：UI 始终挂载，连接状态只影响 chat 列。 */}
      <ResizablePanelGroup
        className={cn(
          "flex h-full min-h-0 flex-1",
          // 与 Session 一致：库用 flex 布局、通过 Panel 的 flex-grow 分配宽度；仅在点收起 / 展开时过渡，
          // 拖拽与窗口缩放保持即时（窄屏没有内联面板，不需要过渡）
          !isNarrowViewport &&
            panelTransitioning &&
            "*:data-panel:transition-[flex-grow] *:data-panel:duration-200 *:data-panel:ease-out",
        )}
      >
        {/* 与 Session 一致：外层永远两个 panel，detail 只影响左侧内层 group，右侧 panel 宽度稳定。 */}
        <ResizablePanel id="left" defaultSize={600} minSize={300}>
          <ResizablePanelGroup className="flex h-full min-h-0">
            <ResizablePanel
              id="chat"
              minSize={400}
              disabled={compact && hasDetail}
              collapsedSize={0}
              maxSize={compact && hasDetail ? 0 : undefined}
            >
              <AssistantChat
                assistantId={assistantId}
                assistantName={assistantName}
                status={status}
                onStatusChange={setStatus}
                onOpenMemory={openMemory}
                panelOpen={isNarrowViewport ? panelDrawerOpen : panelOpen}
                onTogglePanel={() => {
                  if (isNarrowViewport) {
                    setPanelDrawerOpen(!panelDrawerOpen);
                  } else {
                    openPanel();
                  }
                }}
              />
            </ResizablePanel>

            {hasDetail && (
              <>
                {!compact && (
                  <ResizableHandle className="bg-border/70 data-[separator=hover]:bg-ring/50 data-[separator=focus]:bg-ring/50 data-[separator=active]:bg-ring/80 duration-250" />
                )}
                <ResizablePanel id="detail" defaultSize={500} minSize={300}>
                  <DetailFrame compact={compact} onClose={closeDetail} history={detailHistory}>
                    {detailEntry?.kind === "file" ? (
                      <FileDetail source={fileSource} file={detailEntry.file} />
                    ) : detailEntry?.kind === "diary" ? (
                      <DiaryDetail
                        key={detailEntry.diary.file}
                        assistantId={assistantId}
                        diary={detailEntry.diary}
                        timeZone={detailEntry.timeZone}
                      />
                    ) : detailEntry?.kind === "memory" ? (
                      <MemoryDetail assistantId={assistantId} />
                    ) : detailEntry?.kind === "worker" ? (
                      <WorkerDetail
                        key={detailEntry.worker.id}
                        assistantId={assistantId}
                        worker={detailEntry.worker}
                      />
                    ) : null}
                  </DetailFrame>
                </ResizablePanel>
              </>
            )}
          </ResizablePanelGroup>
        </ResizablePanel>

        {/* 窄屏（<768px）时右侧面板改为 Sheet 抽屉，不占布局宽度；桌面端保持内联分栏。 */}
        {!isNarrowViewport && (
          <>
            {/* Collapsed: no handle, and the panel cannot be dragged open. Same pattern as Session. */}
            <ResizableHandle
              disabled={!panelOpen}
              className={cn(
                "bg-border/70 data-[separator=hover]:bg-ring/50 data-[separator=focus]:bg-ring/50 data-[separator=active]:bg-ring/80 duration-250",
                !panelOpen && "opacity-0",
              )}
            />

            <ResizablePanel
              id="panel"
              groupResizeBehavior="preserve-pixel-size"
              defaultSize={260}
              minSize={260}
              maxSize={panelOpen ? 320 : 0}
              inert={!panelOpen}
              // 收起动画 / 收起态时隐藏滚动，避免冻结宽度的面板内容在变窄的容器里出现横向滚动条
              style={panelOpen && !panelTransitioning ? undefined : { overflow: "hidden" }}
            >
              {panelElement}
            </ResizablePanel>
          </>
        )}
      </ResizablePanelGroup>

      {isNarrowViewport && (
        // keepMounted 让面板内的状态在抽屉关闭时保持存活，focus target 也始终注册。
        <Sheet open={panelDrawerOpen} onOpenChange={setPanelDrawerOpen}>
          <SheetContent
            side="right"
            showCloseButton={false}
            keepMounted
            overlayClassName="bg-black/30"
            className="w-80 gap-0 bg-background p-0 data-[side=right]:w-80 data-[side=right]:max-w-[85vw]"
          >
            {panelElement}
          </SheetContent>
        </Sheet>
      )}
    </main>
  );
}
