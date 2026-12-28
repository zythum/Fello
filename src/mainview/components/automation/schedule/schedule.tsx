import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useParams, useNavigate, Outlet, useLocation } from "react-router-dom";
import { request, subscribe } from "../../../backend";
import type { Schedule, Task } from "../../../../shared/schema";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
} from "@/components/ui/context-menu";
import { ResizablePanelGroup, ResizablePanel, ResizableHandle } from "@/components/ui/resizable";
import { SettingDialog } from "../common/setting-dialog";
import {
  ArrowLeft,
  Check,
  FileText,
  ListChecks,
  Mail,
  MailCheck,
  Minus,
  Play,
  RefreshCw,
  Settings2,
  Trash2,
  X,
} from "lucide-react";
import { useMessage } from "../../providers/message";
import { cn } from "@/lib/utils";
import { useAppStore } from "../../../store";
import { useSidebarInlineOpen } from "../../../lib/sidebar-layout";
import { useIsNarrowViewport } from "../../../lib/viewport";
import { useWebUIConnectionEpoch } from "../../../lib/webui-connection";

/** 列表/全选共用的小复选框（只做展示，点击由外层负责） */
function SelectionCheckbox({
  checked,
  indeterminate = false,
}: {
  checked: boolean;
  indeterminate?: boolean;
}) {
  const active = checked || indeterminate;
  return (
    <span
      className={cn(
        "-ml-1.5 flex size-3 items-center justify-center rounded-lg border transition-colors",
        active ? "border-blue-500 bg-blue-500 text-white" : "border-foreground/40 bg-background",
      )}
    >
      {indeterminate ? (
        <Minus className="size-2" strokeWidth={4} />
      ) : checked ? (
        <Check className="size-2" strokeWidth={4} />
      ) : null}
    </span>
  );
}

export function Schedule() {
  const { scheduleId } = useParams<{ scheduleId: string }>();
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const { confirm, toast } = useMessage();
  const sidebarInlineOpen = useSidebarInlineOpen();
  const isNarrowViewport = useIsNarrowViewport();
  const isMacApp = useAppStore((s) => s.isMacApp);
  const isFullScreen = useAppStore((s) => s.isFullScreen);
  const showMacTrafficLightSpace = isMacApp && !isFullScreen;

  const hasTaskRoute = location.pathname.includes("/task/");

  const [schedule, setSchedule] = useState<Schedule | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [loading, setLoading] = useState(true);
  /** 静默刷新中（手动 / 事件 / 重连）：只在刷新按钮上转圈，不切整页 loading。 */
  const [refreshing, setRefreshing] = useState(false);
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [timezone, setTimezone] = useState("");
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    request
      .getServerTimezone()
      .then(setTimezone)
      .catch(() => {});
  }, []);

  const loadData = useCallback(async () => {
    if (!scheduleId) return;
    setRefreshing(true);
    try {
      const [scheduleData, tasksData] = await Promise.all([
        request.listSchedules().then((list) => list.find((s: Schedule) => s.id === scheduleId)),
        request.getTasks({ scheduleId }),
      ]);
      setSchedule(scheduleData ?? null);
      setTasks(tasksData ?? []);
    } catch {
    } finally {
      setRefreshing(false);
      setLoading(false);
    }
  }, [scheduleId]);

  // WebUI 断线重连恢复后重新拉取：断线期间漏掉的 schedules-changed / task-update /
  // tasks-changed 事件不会补发，靠这里的原地刷新覆盖。
  const connectionEpoch = useWebUIConnectionEpoch();

  useEffect(() => {
    // eslint-disable-next-line react/set-state-in-effect
    void loadData();
  }, [loadData, connectionEpoch]);
  useEffect(() => {
    const h = () => void loadData();
    subscribe.on("schedules-changed", h);
    return () => subscribe.off("schedules-changed", h);
  }, [loadData]);
  useEffect(() => {
    const h = (p: any) => {
      if (p.scheduleId === scheduleId) {
        setTasks((prev) => {
          const idx = prev.findIndex((t) => t.id === p.task.id);
          if (idx >= 0) {
            const n = [...prev];
            n[idx] = p.task;
            return n;
          }
          return [p.task, ...prev];
        });
      }
    };
    subscribe.on("task-update", h);
    return () => subscribe.off("task-update", h);
  }, [scheduleId]);

  // 任务被删除后重新拉取列表；批量删除会产生多条通知，合并成一次刷新
  useEffect(() => {
    let timer: number | null = null;
    const h = (payload: { scheduleId: string }) => {
      if (payload.scheduleId !== scheduleId) return;
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        void loadData();
      }, 100);
    };
    subscribe.on("tasks-changed", h);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      subscribe.off("tasks-changed", h);
    };
  }, [scheduleId, loadData]);

  // 任务被删空后退出多选，避免空列表残留选择状态
  useEffect(() => {
    if (tasks.length > 0 || !selectionMode) return;
    // eslint-disable-next-line react/set-state-in-effect
    setSelectionMode(false);
    // eslint-disable-next-line react/set-state-in-effect
    setSelectedIds(new Set());
  }, [tasks.length, selectionMode]);

  // 切换调度时退出多选
  useEffect(() => {
    // eslint-disable-next-line react/set-state-in-effect
    setSelectionMode(false);
    // eslint-disable-next-line react/set-state-in-effect
    setSelectedIds(new Set());
  }, [scheduleId]);

  // Esc 退出多选；弹窗或输入框自己处理 Esc 时不抢
  useEffect(() => {
    if (!selectionMode) return;
    const handler = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest('input, textarea, [contenteditable="true"], [role="dialog"]')
      ) {
        return;
      }
      setSelectionMode(false);
      setSelectedIds(new Set());
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [selectionMode]);

  const handleTrigger = async () => {
    if (!scheduleId) return;
    try {
      await request.triggerSchedule({ scheduleId });
    } catch (err) {
      toast.error(String(err));
    }
  };

  // 单次计划：到达计划时间却从未自动触发 → 已错过（不补跑）
  const isMissed = (s: Schedule): boolean => {
    // eslint-disable-next-line react/purity
    const now = Date.now();
    return (
      s.cron.type === "once" &&
      (s.remainingRuns ?? 1) > 0 && // 尚未执行
      s.cron.at !== undefined &&
      s.cron.at <= now
    );
  };

  /** 每行的时间戳：今天 / 昨天 / 月日 + 时分 */
  const formatTaskWhen = (timestamp: number): string => {
    // eslint-disable-next-line react/purity
    const now = Date.now();
    const date = new Date(timestamp);
    const current = new Date(now);
    const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const dayDiff = Math.round((startOfDay(current) - startOfDay(date)) / 86_400_000);
    const time = date.toLocaleTimeString(i18n.language, { hour: "2-digit", minute: "2-digit" });
    if (dayDiff === 0) return t("automation.today", "Today") + " " + time;
    if (dayDiff === 1) return t("automation.yesterday", "Yesterday") + " " + time;
    const day = date.toLocaleDateString(i18n.language, {
      year: date.getFullYear() === current.getFullYear() ? undefined : "numeric",
      month: "short",
      day: "numeric",
    });
    return day + " " + time;
  };

  /** 运行耗时：秒 / 分钟 / 小时分钟 */
  const formatDuration = (ms: number): string => {
    const seconds = Math.max(1, Math.round(ms / 1000));
    if (seconds < 60) {
      return t("automation.durationSeconds", "{{seconds}}s", { seconds });
    }
    const minutes = Math.round(seconds / 60);
    if (minutes < 60) {
      return t("automation.duration.minutes", "{{minutes}} min", { minutes });
    }
    return t("automation.duration.hoursMinutes", "{{hours}}h {{minutes}}m", {
      hours: Math.floor(minutes / 60),
      minutes: minutes % 60,
    });
  };

  /** 列表主行：优先展示 Agent 输出摘要，失败时展示错误原因 */
  const getTaskPrimary = (task: Task): string => {
    if (task.status === "running") {
      return t("automation.taskStatus.running", "Running");
    }
    if (task.status === "error") {
      return task.error?.trim() || t("automation.taskStatus.error", "Failed");
    }
    return task.summary?.trim() || t("automation.taskStatus.success", "Completed");
  };

  /** 列表次行：状态 + 耗时；主行已是状态（无摘要）时只显示耗时，避免重复 */
  const getTaskSecondary = (task: Task): string => {
    if (task.status === "running") {
      return t("automation.taskStatus.runningHint", "Running…");
    }
    const statusLabel =
      task.status === "error"
        ? t("automation.taskStatus.error", "Failed")
        : t("automation.taskStatus.success", "Completed");
    // 主行展示摘要或错误原因时，次行补上状态；主行就是状态时不再重复
    const showStatus = task.status === "success" ? !!task.summary?.trim() : !!task.error?.trim();
    const parts: string[] = [];
    if (showStatus) parts.push(statusLabel);
    if (task.completedAt) {
      parts.push(
        t("automation.taskStatus.took", "Took {{duration}}", {
          duration: formatDuration(task.completedAt - task.startedAt),
        }),
      );
    }
    return parts.join(" · ");
  };

  const sortedTasks = [...tasks].sort((a, b) => b.startedAt - a.startedAt);
  // 窄屏进入任务详情时，头部标题用「schedule 名 · 任务时间」区分当前所在运行
  const activeTask = hasTaskRoute
    ? sortedTasks.find((task) => location.pathname.endsWith(`/task/${task.id}`))
    : null;
  // readAt 缺失属于旧数据，按已读处理；运行中的任务还没有结果可读，不算未读
  const isUnread = (task: Task): boolean => task.status !== "running" && task.readAt === null;
  const unreadCount = tasks.filter(isUnread).length;
  const selectedTasks = sortedTasks.filter((task) => selectedIds.has(task.id));
  const selectedCount = selectedTasks.length;
  const allSelected = sortedTasks.length > 0 && selectedCount === sortedTasks.length;
  const hasRunningSelected = selectedTasks.some((task) => task.status === "running");
  // 选中项里没有未读任务时，「标记为已读」无事可做
  const hasUnreadSelected = selectedTasks.some(isUnread);

  const exitSelection = () => {
    setSelectionMode(false);
    setSelectedIds(new Set());
  };

  const toggleSelected = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSelectAll = () => {
    setSelectedIds(allSelected ? new Set() : new Set(sortedTasks.map((task) => task.id)));
  };

  const handleRowClick = (task: Task) => {
    // 只有通过顶部「选择」进入多选后，点击行才切换选中；否则打开详情
    if (selectionMode) {
      toggleSelected(task.id);
      return;
    }
    navigate(`/automation/schedule/${scheduleId}/task/${task.id}`);
  };

  /** 逐条设置已读/未读；批量操作不要求原子性，运行中的任务不参与 */
  const applyReadState = async (targets: Task[], read: boolean) => {
    const applicable = targets.filter((task) => task.status !== "running");
    if (!scheduleId || applicable.length === 0) return;
    const results = await Promise.allSettled(
      applicable.map((task) => request.setTaskRead({ scheduleId, taskId: task.id, read })),
    );
    if (results.some((result) => result.status === "rejected")) {
      toast.error(t("automation.readUpdateFailed", "Failed to update read state."));
    }
  };

  /** 删除单条或批量任务（产物目录一并删除）；运行中的任务也可删除，本轮结果丢弃 */
  const handleDeleteTasks = async (targets: Task[]) => {
    if (!scheduleId || targets.length === 0) return;
    const isBatch = targets.length > 1;
    const hasRunning = targets.some((task) => task.status === "running");
    let content: string;
    if (hasRunning) {
      content = isBatch
        ? t(
            "automation.deleteSelectedRunningConfirm",
            "Delete {{count}} tasks? Running ones will lose their output.",
            { count: targets.length },
          )
        : t(
            "automation.deleteTaskRunningConfirm",
            "This task is still running. Delete it and discard its output?",
          );
    } else {
      content = isBatch
        ? t(
            "automation.deleteSelectedConfirm",
            "Delete {{count}} tasks? Their generated files will also be removed.",
            { count: targets.length },
          )
        : t("automation.deleteTaskConfirm", "Delete this task permanently?");
    }
    await confirm({
      title: isBatch
        ? t("automation.deleteSelectedTitle", "Delete Tasks")
        : t("automation.deleteTaskTitle", "Delete Task"),
      content,
      buttons: [
        { text: t("automation.cancel", "Cancel"), value: null, variant: "outline" },
        {
          text: t("automation.delete", "Delete"),
          value: async () => {
            const results = await Promise.allSettled(
              targets.map((task) => request.deleteTask({ scheduleId, taskId: task.id })),
            );
            const deletedIds = new Set(
              targets
                .filter((_, index) => results[index].status === "fulfilled")
                .map((task) => task.id),
            );
            setTasks((prev) => prev.filter((task) => !deletedIds.has(task.id)));
            const activeDeleted = targets.some(
              (task) => deletedIds.has(task.id) && location.pathname.endsWith(`/task/${task.id}`),
            );
            if (deletedIds.size > 0) exitSelection();
            if (activeDeleted) navigate(`/automation/schedule/${scheduleId}`);
            const failedCount = targets.length - deletedIds.size;
            if (failedCount > 0) {
              toast.error(
                t("automation.deleteSomeFailed", "{{count}} tasks could not be deleted.", {
                  count: failedCount,
                }),
              );
            }
            return "deleted";
          },
          variant: "destructive",
        },
      ],
    });
  };

  const handleBack = () => {
    // 窄屏（<768px）任务详情独占全屏：返回先回到该 schedule 的任务列表。
    if (isNarrowViewport && hasTaskRoute && scheduleId) {
      navigate(`/automation/schedule/${scheduleId}`);
    } else {
      navigate("/automation");
    }
  };

  // 窄屏下「立即触发」收成纯图标，给名称与徽标让出空间
  const triggerButton = isNarrowViewport ? (
    <Button
      variant="default"
      size="icon"
      className="size-7 shrink-0"
      onClick={handleTrigger}
      title={t("automation.triggerNow", "Trigger now")}
      aria-label={t("automation.triggerNow", "Trigger now")}
    >
      <Play className="size-3" />
    </Button>
  ) : (
    <Button variant="default" size="sm" className="h-7 text-xs shrink-0" onClick={handleTrigger}>
      <Play className="size-3 mr-1" />
      {t("automation.triggerNow", "Trigger now")}
    </Button>
  );

  const refreshButton = (
    <Button
      variant="ghost"
      size="icon"
      className="size-6 text-muted-foreground hover:text-foreground"
      disabled={refreshing}
      onClick={() => void loadData()}
      title={t("automation.refresh", "Refresh")}
    >
      <RefreshCw className={cn("size-3.5", refreshing && "animate-spin")} />
    </Button>
  );

  if (loading) {
    return (
      <main className="flex min-w-0 flex-1 flex-col relative overflow-hidden">
        <div
          className={cn(
            "h-12 shrink-0 border-b border-border flex items-center gap-1 pr-2 transition-[padding] duration-200",
            sidebarInlineOpen ? "pl-6" : showMacTrafficLightSpace ? "pl-27" : "pl-12",
          )}
          style={{ WebkitAppRegion: "drag" }}
        >
          <div style={{ WebkitAppRegion: "no-drag" }}>
            <Button
              variant="ghost"
              size="icon"
              className="size-7 shrink-0 -ml-1"
              onClick={handleBack}
            >
              <ArrowLeft className="size-3.5" />
            </Button>
          </div>
          <div className="flex items-center gap-2 flex-1 min-w-0"></div>
          <div className="text-xs text-muted-foreground hidden sm:block shrink-0 mr-2"></div>
          <div className="flex items-center gap-2" style={{ WebkitAppRegion: "no-drag" as any }}>
            <Button
              variant="ghost"
              size="icon"
              className="size-7"
              title={t("automation.editSettings", "Edit settings")}
            >
              <Settings2 className="size-3.5" />
            </Button>
            {triggerButton}
          </div>
        </div>
      </main>
    );
  }

  if (!schedule) {
    return (
      <main className="flex min-w-0 flex-1 flex-col items-center justify-center relative overflow-hidden gap-3">
        <div className="absolute left-0 top-0 right-0 h-12" style={{ WebkitAppRegion: "drag" }} />
        <p className="text-sm font-normal text-muted-foreground">
          {t("automation.scheduleNotFound", "Schedule not found")}
        </p>
        <Button
          variant="outline"
          size="sm"
          className="h-7 text-xs"
          onClick={() => navigate("/automation")}
        >
          <ArrowLeft className="size-3" />
          {t("automation.back", "Back")}
        </Button>
      </main>
    );
  }

  const taskListElement = (
    <div className="flex h-full min-h-0 flex-col">
      {/* List header：与右侧 FileDetail / FilePanel 的 h-10 header 齐平 */}
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-border pr-2 pl-3">
        {selectionMode ? (
          <div
            key="selection"
            className="flex min-w-0 flex-1 items-center gap-1 animate-in fade-in-0 duration-150 motion-reduce:animate-none"
          >
            <button
              type="button"
              onClick={handleSelectAll}
              title={t("automation.selectAll", "Select all")}
              className="flex size-3 shrink-0 items-center justify-center"
            >
              <SelectionCheckbox
                checked={allSelected}
                indeterminate={!allSelected && selectedCount > 0}
              />
            </button>
            <span className="min-w-0 truncate text-[0.6875rem] font-medium text-blue-500/80">
              {t("automation.selectedCount", "{{count}} selected", {
                count: selectedCount,
              })}
            </span>
            <div className="ml-auto flex shrink-0 items-center gap-0.5">
              <Button
                variant="ghost"
                size="icon"
                className="size-6 text-muted-foreground hover:text-foreground"
                disabled={!hasUnreadSelected}
                onClick={() => void applyReadState(selectedTasks, true)}
                title={t("automation.markRead", "Mark as read")}
              >
                <MailCheck className="size-3.5" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="size-6 text-muted-foreground hover:text-destructive"
                disabled={selectedCount === 0}
                onClick={() => void handleDeleteTasks(selectedTasks)}
                title={
                  hasRunningSelected
                    ? t(
                        "automation.deleteRunningHint",
                        "Some selected tasks are still running; their output will be discarded.",
                      )
                    : t("automation.delete", "Delete")
                }
              >
                <Trash2 className="size-3.5" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="size-6 text-muted-foreground hover:text-foreground"
                onClick={exitSelection}
                title={t("automation.exitSelection", "Exit selection")}
              >
                <X className="size-3.5" />
              </Button>
            </div>
          </div>
        ) : (
          <div
            key="normal"
            className="flex min-w-0 flex-1 items-center gap-1 animate-in fade-in-0 duration-150 motion-reduce:animate-none"
          >
            <span className="shrink-0 text-[0.6875rem] text-muted-foreground ml-4">
              {t("automation.totalCount", "{{count}} runs", { count: tasks.length })}
            </span>
            {unreadCount > 0 && (
              <span className="shrink-0 text-[0.6875rem] font-medium text-blue-500 ml-1.5">
                {t("automation.unreadCount", "{{count}} unread", { count: unreadCount })}
              </span>
            )}
            <div className="ml-auto flex items-center gap-0.5">
              {refreshButton}
              <Button
                variant="ghost"
                size="icon"
                className="size-6 text-muted-foreground hover:text-foreground"
                onClick={() => setSelectionMode(true)}
                title={t("automation.select", "Select")}
              >
                <ListChecks className="size-3.5" />
              </Button>
            </div>
          </div>
        )}
      </div>

      <ScrollArea className="flex-1 overflow-hidden" viewportClassName="py-2">
        {sortedTasks.map((task, index) => {
          // 多选模式下选中项只靠复选框表示，不再加背景和边框
          const isActive = !selectionMode && location.pathname.endsWith(`/task/${task.id}`);
          const selected = selectedIds.has(task.id);
          // 分割线画在每行底部：高亮行自身、以及它上一行的底边都要隐藏，
          // 用透明边框保留 1px，行高不变
          const nextTask = sortedTasks[index + 1];
          const nextIsActive =
            !selectionMode && !!nextTask && location.pathname.endsWith(`/task/${nextTask.id}`);
          const hideDividers = isActive || nextIsActive;
          const unread = isUnread(task);
          const primary = getTaskPrimary(task);
          const secondary = getTaskSecondary(task);
          return (
            <ContextMenu key={task.id}>
              <ContextMenuTrigger
                render={<div />}
                className={cn(
                  "group flex min-h-17 cursor-default items-start border-b p-3 pl-1 mx-2 select-none transition-[background-color,box-shadow,border-color] duration-150 motion-reduce:transition-none",
                  hideDividers ? "border-transparent" : "border-border",
                  isActive && "bg-accent/70 rounded-sm ring ring-border",
                )}
                title={new Date(task.startedAt).toLocaleString(i18n.language)}
                onClick={() => handleRowClick(task)}
              >
                <div className="flex min-w-0 flex-1 items-start gap-1">
                  {/* 未读点 / 多选复选框共用同一个点位；切换时做入场动画 */}
                  <span className="flex h-4 w-3 shrink-0 items-center justify-center">
                    {selectionMode ? (
                      <span className="flex animate-in items-center justify-center fade-in-0 zoom-in-50 duration-150 motion-reduce:animate-none">
                        <SelectionCheckbox checked={selected} />
                      </span>
                    ) : (
                      <span className="flex animate-in items-center justify-center fade-in-0 duration-150 motion-reduce:animate-none">
                        {task.status === "running" ? (
                          <span className="size-1.5 animate-pulse rounded-full bg-amber-500" />
                        ) : unread ? (
                          <span className="size-1.5 rounded-full bg-blue-500" />
                        ) : null}
                      </span>
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    {/* 摘要最多两行，固定两行高度，保证所有卡片等高 */}
                    <p
                      className={cn(
                        "h-9 line-clamp-2 text-xs leading-normal transition-colors duration-150 motion-reduce:transition-none",
                        unread ? "font-medium text-foreground" : "text-foreground/80",
                        isActive && "text-accent-foreground",
                      )}
                    >
                      {primary}
                    </p>
                    <div className="mt-1 flex items-baseline gap-2">
                      <span
                        className={cn(
                          "min-w-0 flex-1 truncate text-[0.6875rem] leading-4",
                          task.status === "error"
                            ? "text-destructive/80"
                            : "text-muted-foreground/60",
                        )}
                      >
                        {secondary}
                      </span>
                      <span className="shrink-0 text-[0.6875rem] leading-4 tabular-nums text-muted-foreground/60">
                        {formatTaskWhen(task.startedAt)}
                      </span>
                    </div>
                  </div>
                </div>
              </ContextMenuTrigger>
              <ContextMenuContent>
                {/* 右键操作只作用于当前任务，不跟随多选 */}
                {task.status !== "running" &&
                  (unread ? (
                    <ContextMenuItem onClick={() => void applyReadState([task], true)}>
                      <MailCheck className="size-3.5 mr-2" />
                      {t("automation.markRead", "Mark as read")}
                    </ContextMenuItem>
                  ) : (
                    <ContextMenuItem onClick={() => void applyReadState([task], false)}>
                      <Mail className="size-3.5 mr-2" />
                      {t("automation.markUnread", "Mark as unread")}
                    </ContextMenuItem>
                  ))}
                {task.status !== "running" && <ContextMenuSeparator />}
                <ContextMenuItem
                  variant="destructive"
                  onClick={() => void handleDeleteTasks([task])}
                >
                  <Trash2 className="size-3.5 mr-2" />
                  {t("automation.delete", "Delete")}
                </ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
          );
        })}
      </ScrollArea>
    </div>
  );

  return (
    <main className="flex min-w-0 flex-1 flex-col relative overflow-hidden">
      {/* Header */}
      <div
        className={cn(
          "h-12 shrink-0 border-b border-border flex items-center gap-1 pr-2 transition-[padding] duration-200",
          sidebarInlineOpen ? "pl-6" : showMacTrafficLightSpace ? "pl-27" : "pl-12",
        )}
        style={{ WebkitAppRegion: "drag" }}
      >
        <div style={{ WebkitAppRegion: "no-drag" }}>
          <Button
            variant="ghost"
            size="icon"
            className="size-7 shrink-0 -ml-1"
            onClick={handleBack}
          >
            <ArrowLeft className="size-3.5" />
          </Button>
        </div>
        <div className="flex items-center gap-2 flex-1 min-w-0">
          <h1 className="flex min-w-0 items-baseline gap-1.5">
            <span className="min-w-0 truncate text-sm font-medium">{schedule.name}</span>
            {isNarrowViewport && activeTask && (
              // 只给变化的任务时间做淡入，schedule 名称保持不变、不跟着闪
              <span className="shrink-0 text-xs text-muted-foreground animate-in fade-in-0 duration-150 motion-reduce:animate-none">
                · {formatTaskWhen(activeTask.startedAt)}
              </span>
            )}
          </h1>
          {!isNarrowViewport && (
            <Badge
              variant="outline"
              className="px-1 text-[0.5625rem] leading-none uppercase shrink-0"
            >
              {schedule.agentId}
            </Badge>
          )}
          {!(isNarrowViewport && activeTask) &&
            schedule.cron.type === "cron" &&
            schedule.remainingRuns !== null && (
              <Badge
                variant="outline"
                className={`px-1 text-[0.5625rem] leading-none shrink-0 ${
                  schedule.remainingRuns === 0
                    ? "border-destructive/40 text-destructive"
                    : "text-muted-foreground"
                }`}
              >
                {t("automation.remainingRunsCount", "{{count}} runs left", {
                  count: schedule.remainingRuns,
                })}
              </Badge>
            )}
        </div>
        <div className="text-xs text-muted-foreground hidden sm:block shrink-0 mr-2">
          {schedule.cron.type === "once"
            ? t("automation.once", "Once")
            : schedule.cron.type === "cron"
              ? schedule.cron.expr
              : t("automation.manual", "Manual")}
          {isMissed(schedule) && (
            <>
              <span className="text-muted-foreground/40 mx-1">·</span>
              <span className="text-destructive">{t("automation.missed", "Missed")}</span>
              {schedule.cron.at && (
                <>
                  <span className="text-muted-foreground/40 mx-1">·</span>
                  {new Date(schedule.cron.at).toLocaleString(i18n.language)}
                </>
              )}
            </>
          )}
          {schedule.nextRunAt && (
            <>
              <span className="text-muted-foreground/40 mx-1">·</span>
              {t("automation.cron.nextRun", "Next")}:{" "}
              {new Date(schedule.nextRunAt).toLocaleString(i18n.language)}
              {timezone && <span className="text-muted-foreground/50 ml-0.5">({timezone})</span>}
            </>
          )}
        </div>
        <div className="flex items-center gap-2" style={{ WebkitAppRegion: "no-drag" as any }}>
          <Button
            variant="ghost"
            size="icon"
            className="size-7"
            onClick={() => setEditDialogOpen(true)}
            title={t("automation.editSettings", "Edit settings")}
          >
            <Settings2 className="size-3.5" />
          </Button>
          {triggerButton}
        </div>
      </div>

      {/* Layout: taskList | task (Outlet) */}
      {tasks.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center text-center px-6">
          <div className="size-12 rounded-full bg-muted flex items-center justify-center mb-4">
            <Play className="size-6 text-muted-foreground/60" />
          </div>
          <p className="text-xs text-muted-foreground">
            {t(
              "automation.noTasksDesc",
              'No runs yet. Click "Trigger now" to start the first run.',
            )}
          </p>
        </div>
      ) : isNarrowViewport ? (
        // 窄屏（<768px）：任务列表与任务详情二选一占满全宽
        hasTaskRoute ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <Outlet />
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{taskListElement}</div>
        )
      ) : (
        <ResizablePanelGroup className="flex-1 min-h-0">
          {/* Left: Task list */}
          <ResizablePanel
            id="taskList"
            groupResizeBehavior="preserve-pixel-size"
            defaultSize={260}
            minSize={260}
            maxSize={400}
          >
            {taskListElement}
          </ResizablePanel>

          {<ResizableHandle className="bg-border/70" />}

          {/* Right: Task detail (Outlet) or empty placeholder */}
          <ResizablePanel id="right" defaultSize={1000} minSize={400}>
            {hasTaskRoute ? (
              <Outlet />
            ) : (
              <div className="flex flex-col items-center justify-center h-full text-center px-6">
                <div className="size-12 rounded-full bg-muted flex items-center justify-center mb-4">
                  <FileText className="size-6 text-muted-foreground/60" />
                </div>
                <p className="text-xs text-muted-foreground">
                  {t("automation.selectTaskToPreview", "Select a task to preview files")}
                </p>
              </div>
            )}
          </ResizablePanel>
        </ResizablePanelGroup>
      )}

      <SettingDialog
        schedule={schedule}
        open={editDialogOpen}
        onOpenChange={setEditDialogOpen}
        onSuccess={() => void loadData()}
      />
    </main>
  );
}
