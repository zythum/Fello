import { memo, useState, useEffect, useLayoutEffect, useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useAppStore } from "../../store";
import { Chat } from "./chat/chat";
import { Detail, type DetailType } from "./detail/detail";
import { Panel, type PanelTab } from "./panel/panel";
import {
  clearSessionConnectionError,
  loadSession,
  SessionLifecycleBusyError,
} from "../../lib/session-lifecycle";
import { ResizablePanelGroup, ResizablePanel, ResizableHandle } from "@/components/ui/resizable";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { useIsNarrowViewport } from "../../lib/viewport";
import { cn, extractErrorMessage } from "@/lib/utils";
import type { SessionInfo } from "../../../shared/schema";
import { fileSourceKey, type FilePreviewTarget } from "../../../shared/file-source";
import { useMessage } from "../providers/message";
import { useDetailHistory } from "../../lib/detail-history";

/** Everything the session detail column can show. Each one is an entry in the back/forward history. */
type SessionDetailEntry =
  | { type: "file"; target: FilePreviewTarget }
  | { type: "terminal"; terminalId: string }
  | { type: "token-usage" };

function isSameSessionDetail(a: SessionDetailEntry, b: SessionDetailEntry): boolean {
  if (a.type === "file" && b.type === "file") {
    return (
      fileSourceKey(a.target) === fileSourceKey(b.target) &&
      a.target.relativePath === b.target.relativePath
    );
  }
  if (a.type === "terminal" && b.type === "terminal") return a.terminalId === b.terminalId;
  return a.type === b.type;
}

export { type PanelTab } from "./panel/panel";

function SessionImpl({ session }: { session: SessionInfo }) {
  const { t } = useTranslation();
  const { toast } = useMessage();
  const sessionId = session.id;
  const isCreatingSession = useAppStore((s) => s.isCreatingSession);
  const currentProjectId = session.projectId;

  // Panel state — defaults to "files" so Panel always shows content
  const [panelTab, setPanelTab] = useState<PanelTab>("files");
  const panelOpen = useAppStore((s) => s.panelOpen);
  const setPanelOpen = useAppStore((s) => s.setPanelOpen);
  const panelDrawerOpen = useAppStore((s) => s.panelDrawerOpen);
  const setPanelDrawerOpen = useAppStore((s) => s.setPanelDrawerOpen);
  const panelTransitioning = useAppStore((s) => s.panelTransitioning);
  const isNarrowViewport = useIsNarrowViewport();
  const [mainEl, setMainEl] = useState<HTMLElement | null>(null);
  const [compact, setCompact] = useState<boolean>(false);

  // 离开窄屏时复位抽屉态，避免跨断点缩放后残留（与 router.tsx 对侧栏抽屉的处理一致）。
  useEffect(() => {
    if (!isNarrowViewport) setPanelDrawerOpen(false);
  }, [isNarrowViewport, setPanelDrawerOpen]);

  // 切换会话时收起面板抽屉，避免全局抽屉状态带到另一个会话。
  useEffect(() => {
    setPanelDrawerOpen(false);
  }, [sessionId, setPanelDrawerOpen]);

  useEffect(() => {
    if (!mainEl) {
      return;
    }
    const callback = () => setCompact(mainEl.offsetWidth < 1000);
    const observer = new ResizeObserver(callback);
    observer.observe(mainEl);
    callback();
    return () => observer.disconnect();
  }, [mainEl]);

  // Detail state: one back/forward history. Closing the detail clears it.
  const detailHistory = useDetailHistory<SessionDetailEntry>(isSameSessionDetail);
  const { push: pushDetail, close: closeDetail } = detailHistory;
  const detailEntry = detailHistory.current;
  const detailType: DetailType | null = detailEntry?.type ?? null;
  const detailOpen = detailEntry !== null;
  const detailFile = detailEntry?.type === "file" ? detailEntry.target : null;
  const detailTerminalId = detailEntry?.type === "terminal" ? detailEntry.terminalId : null;

  // Handle preview file from file tree
  const handlePreviewFile = useCallback(
    (target: FilePreviewTarget) => pushDetail({ type: "file", target }),
    [pushDetail],
  );

  const handlePreviewProjectFile = useCallback(
    (file: string) => {
      if (!currentProjectId) return;
      // 窄屏下面板是抽屉，选中文件后收起抽屉让详情列可见
      if (isNarrowViewport) setPanelDrawerOpen(false);
      handlePreviewFile({ source: "project", projectId: currentProjectId, relativePath: file });
    },
    [currentProjectId, handlePreviewFile, isNarrowViewport, setPanelDrawerOpen],
  );

  // Handle select terminal from terminal tab list
  const handleSelectTerminal = useCallback(
    (terminalId: string) => {
      // 窄屏下面板是抽屉，选中终端后收起抽屉让详情列可见
      if (isNarrowViewport) setPanelDrawerOpen(false);
      pushDetail({ type: "terminal", terminalId });
    },
    [isNarrowViewport, pushDetail, setPanelDrawerOpen],
  );

  // Clear detail on session change
  useEffect(() => {
    closeDetail();
  }, [sessionId, closeDetail]);

  // Listen for fello-preview-file events (from tool-bubble, etc.)
  useEffect(() => {
    const handlePreviewFileEvent = (e: Event) => {
      const detail = (e as CustomEvent<FilePreviewTarget>).detail;
      if (!detail?.relativePath) return;
      if (detail.source === "share") {
        if (detail.projectId !== currentProjectId || detail.sessionId !== sessionId) return;
      } else if (detail.projectId !== currentProjectId) {
        return;
      }
      handlePreviewFile(detail);
    };
    document.addEventListener("fello-preview-file", handlePreviewFileEvent);
    return () => document.removeEventListener("fello-preview-file", handlePreviewFileEvent);
  }, [currentProjectId, handlePreviewFile, sessionId]);

  // Listen for fello-open-token-usage events (from UsageButton)
  useEffect(() => {
    const handleOpenTokenUsage = () => pushDetail({ type: "token-usage" });
    document.addEventListener("fello-open-token-usage", handleOpenTokenUsage);
    return () => document.removeEventListener("fello-open-token-usage", handleOpenTokenUsage);
  }, [pushDetail]);

  // 进入会话时先清掉上一次挂载遗留的失败态（真正的重试紧随其后）。
  // 用 layout effect 保证在浏览器绘制前完成，避免首帧闪一下失败页再回到 loading。
  useLayoutEffect(() => {
    clearSessionConnectionError(sessionId);
  }, [sessionId]);

  // Coordinate initial loading and history hydration with restart/close/delete actions.
  const fetchingRef = useRef<string | null>(null);
  useEffect(() => {
    const sessionState = useAppStore.getState().getSessionState(sessionId);
    const shouldLoadHistory =
      sessionState.messages.length === 0 && !isCreatingSession && sessionState.loadedAt === null;
    if (shouldLoadHistory && fetchingRef.current === sessionId) return;
    if (shouldLoadHistory) fetchingRef.current = sessionId;

    void loadSession(sessionId, { loadHistory: shouldLoadHistory })
      .catch((err) => {
        if (err instanceof SessionLifecycleBusyError) return;
        // 连接失败已由 session-lifecycle 写进 store，chat 列的失败面板会呈现它；
        // 这里只补 toast 那些没有落到 connectionError 的错误（例如历史读盘失败）。
        const recordedError = useAppStore.getState().getSessionState(sessionId).connectionError;
        if (recordedError === null) {
          toast.error(
            extractErrorMessage(err) || t("session.failedToLoadSession", "Failed to load session."),
          );
        }
      })
      .finally(() => {
        if (fetchingRef.current === sessionId) fetchingRef.current = null;
      });
  }, [sessionId, isCreatingSession, t, toast]);

  // 桌面端嵌在 ResizablePanel 里；窄屏放进右侧 Sheet 抽屉，宽度与开关状态都由抽屉接管。
  const panelElement = (
    <Panel
      open={isNarrowViewport ? panelDrawerOpen : panelOpen}
      transitioning={isNarrowViewport ? false : panelTransitioning}
      tab={panelTab}
      onOpenChange={isNarrowViewport ? setPanelDrawerOpen : setPanelOpen}
      onTabChange={(tab) => setPanelTab(tab)}
      inDrawer={isNarrowViewport}
      projectId={currentProjectId}
      previewFileId={detailType === "file" ? (detailFile?.relativePath ?? null) : null}
      activeTerminalId={detailType === "terminal" ? detailTerminalId : null}
      onPreviewFile={handlePreviewProjectFile}
      onSelectTerminal={handleSelectTerminal}
    />
  );

  return (
    <main ref={setMainEl} className="flex min-w-0 flex-1 flex-col relative overflow-hidden">
      {/* 会话 UI 始终挂载：文件 / 终端 / header 不依赖 bridge，只有 chat 列由连接状态决定。 */}
      <div key={sessionId} className="relative flex h-full flex-col flex-1 min-h-0">
        {/* Outer: always 2 panels → Panel width stable */}
        <ResizablePanelGroup
          className={cn(
            "flex h-full min-h-0",
            // 库用 flex 布局、通过 Panel 的 flex-grow 分配宽度；仅在点收起 / 展开时过渡，
            // 拖拽与窗口缩放保持即时（窄屏没有内联面板，不需要过渡）
            !isNarrowViewport &&
              panelTransitioning &&
              "*:data-panel:transition-[flex-grow] *:data-panel:duration-200 *:data-panel:ease-out",
          )}
        >
          {/* Left: chat + optional detail (inner resizable group) */}
          <ResizablePanel id="left" defaultSize={600} minSize={300}>
            <ResizablePanelGroup className="flex h-full min-h-0">
              {/* Chat — collapses when window too small with detail open */}
              <ResizablePanel
                id="chat"
                minSize={400}
                disabled={compact && detailOpen}
                collapsedSize={0}
                maxSize={compact && detailOpen ? 0 : undefined}
              >
                <Chat session={session} />
              </ResizablePanel>

              {/* Detail (conditional — only affects inner group) */}
              {detailOpen && (
                <>
                  {!compact && (
                    <ResizableHandle className="bg-border/70 data-[separator=hover]:bg-ring/50 data-[separator=focus]:bg-ring/50 data-[separator=active]:bg-ring/80 duration-250" />
                  )}
                  <ResizablePanel id="detail" defaultSize={600} minSize={300}>
                    <Detail
                      compact={compact}
                      detailType={detailType}
                      projectId={currentProjectId}
                      fileTarget={detailFile}
                      terminalId={detailTerminalId}
                      session={session}
                      onClose={closeDetail}
                      history={detailHistory}
                    />
                  </ResizablePanel>
                </>
              )}
            </ResizablePanelGroup>
          </ResizablePanel>

          {/* 窄屏（<768px）时右侧面板改为 Sheet 抽屉，不占布局宽度；桌面端保持内联分栏。 */}
          {!isNarrowViewport && (
            <>
              {/* 面板收起时不显示分隔条，也不让它还能拖动（展开走 chat header 的按钮）。
                  用 disabled 而不是 pointer-events-none：前者会同时撤掉 tabIndex 与方向键行为。
                  不卸载 DOM：分隔条也是网格轨道的一部分，卸载会让轨道数与面板数对不上。 */}
              <ResizableHandle
                disabled={!panelOpen}
                className={cn(
                  "bg-border/70 data-[separator=hover]:bg-ring/50 data-[separator=focus]:bg-ring/50 data-[separator=active]:bg-ring/80 duration-250",
                  !panelOpen && "opacity-0",
                )}
              />

              {/* Right Panel — fixed pixel width, never recalculates */}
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
          // keepMounted 让文件树 / 终端状态在抽屉关闭时保持存活，focus target 也始终注册。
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
      </div>
    </main>
  );
}

export const Session = memo(SessionImpl);
