import { Fragment, useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { request, subscribe } from "../../backend";
import type { Schedule } from "../../../shared/schema";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Item,
  ItemGroup,
  ItemSeparator,
  ItemContent,
  ItemTitle,
  ItemDescription,
  ItemActions,
} from "@/components/ui/item";
import {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
} from "@/components/ui/context-menu";
import { SettingDialog } from "./common/setting-dialog";
import { Play, Settings2, Trash2, LoaderCircle, Plus, ClockCheck, RefreshCw } from "lucide-react";
import { useMessage } from "../providers/message";
import { cn } from "@/lib/utils";
import { useAppStore } from "../../store";
import { useSidebarInlineOpen } from "../../lib/sidebar-layout";
import { useWebUIConnectionEpoch } from "../../lib/webui-connection";

export function Automation() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const { confirm, toast } = useMessage();
  const sidebarInlineOpen = useSidebarInlineOpen();
  const isMacApp = useAppStore((s) => s.isMacApp);
  const isFullScreen = useAppStore((s) => s.isFullScreen);
  const showMacTrafficLightSpace = isMacApp && !isFullScreen;
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  /** 首次加载完成前显示整页 loading；之后的手动刷新 / 事件刷新只让刷新按钮转圈，列表保持可见。 */
  const [loaded, setLoaded] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [showLoading, setShowLoading] = useState(false);
  const [newDialogOpen, setNewDialogOpen] = useState(false);
  const [editSchedule, setEditSchedule] = useState<Schedule | null>(null);
  const [timezone, setTimezone] = useState("");
  // WebUI 断线重连恢复后重新拉取：断线期间漏掉的 schedules-changed / task-update 不会补发。
  const connectionEpoch = useWebUIConnectionEpoch();

  useEffect(() => {
    request
      .getServerTimezone()
      .then(setTimezone)
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (loaded) {
      // eslint-disable-next-line react/set-state-in-effect
      setShowLoading(false);
      return;
    }
    const timer = setTimeout(() => setShowLoading(true), 500);
    return () => clearTimeout(timer);
  }, [loaded]);

  const loadSchedules = useCallback(async () => {
    setRefreshing(true);
    try {
      const list = await request.listSchedules();
      setSchedules(list ?? []);
    } catch (err) {
      console.error("Failed to load schedules:", err);
    } finally {
      setRefreshing(false);
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react/set-state-in-effect
    void loadSchedules();
  }, [loadSchedules, connectionEpoch]);

  // Re-render every 30s to keep countdown text up-to-date (no data fetch)
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((t) => t + 1), 30_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const handleChanged = () => void loadSchedules();
    subscribe.on("schedules-changed", handleChanged);
    subscribe.on("task-update", handleChanged);
    return () => {
      subscribe.off("schedules-changed", handleChanged);
      subscribe.off("task-update", handleChanged);
    };
  }, [loadSchedules]);

  const handleTrigger = async (scheduleId: string) => {
    try {
      const task = await request.triggerSchedule({ scheduleId });
      navigate(`/automation/schedule/${scheduleId}/task/${task.id}`);
    } catch (err) {
      toast.error(String(err));
    }
  };

  const handleDelete = async (schedule: Schedule) => {
    await confirm({
      title: t("automation.deleteTitle", "Delete Schedule"),
      content: t("automation.deleteConfirm", 'Delete "{{name}}" permanently?', {
        name: schedule.name,
      }),
      buttons: [
        { text: t("automation.cancel", "Cancel"), value: null, variant: "outline" },
        {
          text: t("automation.delete", "Delete"),
          value: async () => {
            await request.deleteSchedule({ scheduleId: schedule.id });
            await loadSchedules();
            return "deleted";
          },
          variant: "destructive",
        },
      ],
    });
  };

  const formatNextRun = (schedule: Schedule): string => {
    if (!schedule.nextRunAt) return "-";
    // eslint-disable-next-line react/purity
    const diff = schedule.nextRunAt - Date.now();
    if (diff <= 0) return t("automation.anyMoment", "Any moment now");
    if (diff < 60 * 1000) return t("automation.lessThanMinute", "Less than 1 min");
    if (diff < 60 * 60 * 1000)
      return t("automation.duration.minutes", "{{minutes}} min", {
        minutes: Math.max(1, Math.floor(diff / 60000)),
      });
    if (diff < 24 * 60 * 60 * 1000)
      return t("automation.duration.hoursMinutes", "{{hours}}h {{minutes}}m", {
        hours: Math.floor(diff / 3600000),
        minutes: Math.floor((diff % 3600000) / 60000),
      });
    return t("automation.duration.daysHours", "{{days}}d {{hours}}h", {
      days: Math.floor(diff / 86400000),
      hours: Math.floor((diff % 86400000) / 3600000),
    });
  };

  const getScheduleLabel = (schedule: Schedule): string => {
    if (schedule.cron.type === "manual") return t("automation.manual", "Manual");
    // 单次的具体时刻由后面的「下次执行 / 已错过」统一展示，这里只显示类型，避免重复
    if (schedule.cron.type === "once") return t("automation.once", "Once");
    return schedule.cron.expr ?? "-";
  };

  // 单次计划：到达计划时间却从未自动触发 → 已错过（不补跑）
  const isMissed = (schedule: Schedule): boolean => {
    // eslint-disable-next-line react/purity
    const now = Date.now();
    return (
      schedule.cron.type === "once" &&
      (schedule.remainingRuns ?? 1) > 0 && // 尚未执行
      schedule.cron.at !== undefined &&
      schedule.cron.at <= now
    );
  };

  const refreshButton = (
    <Button
      variant="ghost"
      size="icon"
      className="size-7 text-muted-foreground hover:text-foreground"
      disabled={refreshing}
      onClick={() => void loadSchedules()}
      title={t("automation.refresh", "Refresh")}
    >
      <RefreshCw className={cn("size-3.5", refreshing && "animate-spin")} />
    </Button>
  );

  if (!loaded) {
    return (
      <main className="flex min-w-0 flex-1 flex-col relative overflow-hidden">
        <div
          className={cn(
            "h-12 shrink-0 border-b border-border flex items-center justify-between pr-2 transition-[padding] duration-200",
            sidebarInlineOpen ? "pl-6" : showMacTrafficLightSpace ? "pl-27" : "pl-12",
          )}
          style={{ WebkitAppRegion: "drag" as any }}
        >
          <div className="flex items-center gap-2">
            <h1 className="text-sm font-medium">{t("automation.title", "Automation")}</h1>
            <span className="text-xs text-muted-foreground font-normal"></span>
          </div>
          <div className="flex items-center gap-1" style={{ WebkitAppRegion: "no-drag" as any }}>
            {refreshButton}
            <Button variant="default" size="sm" className="h-7 text-xs">
              <Plus className="size-3" />
              {t("automation.newSchedule", "New Schedule")}
            </Button>
          </div>
        </div>
        {showLoading && (
          <div className="flex flex-1 items-center justify-center">
            <LoaderCircle className="size-6 animate-spin text-muted-foreground" />
          </div>
        )}
      </main>
    );
  }

  return (
    <main className="flex min-w-0 flex-1 flex-col relative overflow-hidden">
      {/* Header */}
      <div
        className={cn(
          "h-12 shrink-0 border-b border-border flex items-center justify-between pr-2 transition-[padding] duration-200",
          sidebarInlineOpen ? "pl-6" : showMacTrafficLightSpace ? "pl-27" : "pl-12",
        )}
        style={{ WebkitAppRegion: "drag" as any }}
      >
        <div className="flex items-center gap-2">
          <h1 className="text-sm font-medium">{t("automation.title", "Automation")}</h1>
          <span className="text-xs text-muted-foreground font-normal">
            · {t("automation.schedules", "schedules")}: {schedules.length}
          </span>
        </div>
        <div className="flex items-center gap-1" style={{ WebkitAppRegion: "no-drag" as any }}>
          {refreshButton}
          <Button
            variant="default"
            size="sm"
            className="h-7 text-xs"
            onClick={() => setNewDialogOpen(true)}
          >
            <Plus className="size-3" />
            {t("automation.newSchedule", "New Schedule")}
          </Button>
        </div>
      </div>

      {/* List */}
      {schedules.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center py-20 text-muted-foreground">
          <div className="size-12 rounded-full bg-muted flex items-center justify-center mb-4 -mt-10">
            <ClockCheck className="size-6 text-muted-foreground/60" />
          </div>
          <p className="text-sm font-medium text-foreground/70 mb-1">
            {t("automation.noSchedules", "No schedules yet")}
          </p>
          <p className="text-xs text-muted-foreground/70 mb-4 max-w-60 text-center">
            {t(
              "automation.emptyHint",
              "Schedule AI tasks to run automatically with cron expressions",
            )}
          </p>
          <Button
            variant="outline"
            size="sm"
            className="h-7 text-xs"
            onClick={() => setNewDialogOpen(true)}
          >
            <Plus className="size-3 mr-1" />
            {t("automation.createFirst", "Create your first schedule")}
          </Button>
        </div>
      ) : (
        <ScrollArea className="flex-1 overflow-hidden">
          <div className="p-4 w-full max-w-4xl mx-auto">
            <ItemGroup className="gap-0">
              {schedules.map((schedule, index) => (
                <Fragment key={schedule.id}>
                  <ContextMenu>
                    <ContextMenuTrigger className="group/ctx">
                      <Item
                        size="sm"
                        className="hover:bg-muted group-data-popup-open/ctx:bg-muted select-none"
                        onClick={() => navigate(`/automation/schedule/${schedule.id}`)}
                      >
                        <ItemContent className="gap-1.5">
                          <ItemTitle className="truncate">
                            {schedule.name}
                            <Badge
                              variant="outline"
                              className="px-1 text-[0.5625rem] leading-none uppercase shrink-0"
                            >
                              {schedule.agentId}
                            </Badge>
                            {schedule.cron.type === "cron" && schedule.remainingRuns !== null && (
                              <Badge
                                variant="outline"
                                className={cn(
                                  "px-1 text-[0.5625rem] leading-none shrink-0",
                                  schedule.remainingRuns === 0
                                    ? "border-destructive/40 text-destructive"
                                    : "text-muted-foreground",
                                )}
                              >
                                {t("automation.remainingRunsCount", "{{count}} runs left", {
                                  count: schedule.remainingRuns,
                                })}
                              </Badge>
                            )}
                          </ItemTitle>
                          <ItemDescription className="line-clamp-1 text-xs">
                            {getScheduleLabel(schedule)}
                            {isMissed(schedule) && (
                              <>
                                <span className="text-muted-foreground/40 mx-1.5">·</span>
                                <span className="text-destructive">
                                  {t("automation.missed", "Missed")}
                                </span>
                                {schedule.cron.at && (
                                  <>
                                    <span className="text-muted-foreground/40 mx-1.5">·</span>
                                    {new Date(schedule.cron.at).toLocaleString(i18n.language)}
                                  </>
                                )}
                              </>
                            )}
                            {schedule.lastRunAt && (
                              <>
                                <span className="text-muted-foreground/40 mx-1.5">·</span>
                                {t("automation.lastTriggered", "Last triggered")}:{" "}
                                {new Date(schedule.lastRunAt).toLocaleString(i18n.language)}
                              </>
                            )}
                            {schedule.nextRunAt && (
                              <>
                                <span className="text-muted-foreground/40 mx-1.5">·</span>
                                {t("automation.cron.nextRun", "Next run")}:{" "}
                                {new Date(schedule.nextRunAt).toLocaleString(i18n.language)}
                                <span className="text-muted-foreground/40 mx-1.5">·</span>
                                {t("automation.cron.nextRunIn", "Next run in")}{" "}
                                {formatNextRun(schedule)}
                                {timezone && (
                                  <span className="text-muted-foreground/50 ml-0.5">
                                    ({timezone})
                                  </span>
                                )}
                              </>
                            )}
                          </ItemDescription>
                        </ItemContent>
                        <ItemActions className="gap-0.5">
                          <Button
                            variant="ghost"
                            size="icon"
                            className="size-7 text-foreground/50 hover:text-foreground hover:bg-accent"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleTrigger(schedule.id);
                            }}
                            title={t("automation.triggerNow", "Trigger now")}
                          >
                            <Play className="size-3.5" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="size-7 text-foreground/50 hover:text-foreground hover:bg-accent"
                            onClick={(e) => {
                              e.stopPropagation();
                              setEditSchedule(schedule);
                            }}
                            title={t("automation.editSettings", "Edit settings")}
                          >
                            <Settings2 className="size-3.5" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="size-7 text-destructive/50 hover:text-destructive hover:bg-destructive/10"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDelete(schedule);
                            }}
                            title={t("automation.delete", "Delete")}
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
                        </ItemActions>
                      </Item>
                    </ContextMenuTrigger>
                    <ContextMenuContent>
                      <ContextMenuItem onClick={() => void handleTrigger(schedule.id)}>
                        <Play className="size-3.5 mr-2" />
                        {t("automation.triggerNow", "Trigger now")}
                      </ContextMenuItem>
                      <ContextMenuItem onClick={() => setEditSchedule(schedule)}>
                        <Settings2 className="size-3.5 mr-2" />
                        {t("automation.editSettings", "Edit settings")}
                      </ContextMenuItem>
                      <ContextMenuSeparator />
                      <ContextMenuItem
                        variant="destructive"
                        onClick={() => void handleDelete(schedule)}
                      >
                        <Trash2 className="size-3.5 mr-2" />
                        {t("automation.delete", "Delete")}
                      </ContextMenuItem>
                    </ContextMenuContent>
                  </ContextMenu>
                  {index < schedules.length - 1 && <ItemSeparator />}
                </Fragment>
              ))}
            </ItemGroup>
          </div>
        </ScrollArea>
      )}

      <SettingDialog
        open={newDialogOpen}
        onOpenChange={setNewDialogOpen}
        onSuccess={() => void loadSchedules()}
      />
      {editSchedule && (
        <SettingDialog
          schedule={editSchedule}
          open={editSchedule !== null}
          onOpenChange={(open) => {
            if (!open) setEditSchedule(null);
          }}
          onSuccess={() => void loadSchedules()}
        />
      )}
    </main>
  );
}
