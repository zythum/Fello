import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { BellOff, BellRing, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { request } from "../../../backend";
import { getCurrentPushEndpoint, unsubscribeWebPush } from "../../../lib/web-push";
import { useMessage } from "../../providers/message";
import { Button } from "@/components/ui/button";

interface SubscriptionRow {
  endpoint: string;
  createdAt: number;
}

/** 订阅只展示推送服务域名和 endpoint 尾部，避免把一长串地址铺满列表。 */
function describeEndpoint(endpoint: string): { host: string; tail: string } {
  try {
    const url = new URL(endpoint);
    const segments = url.pathname.split("/").filter(Boolean);
    const last = segments[segments.length - 1] ?? "";
    return { host: url.host, tail: last.length > 8 ? `…${last.slice(-8)}` : last };
  } catch {
    return { host: endpoint, tail: "" };
  }
}

/**
 * 设置 · Web Push 订阅管理：列出服务端保存的推送订阅，支持发送测试通知和删除订阅。
 *
 * 删除当前浏览器的订阅时会一并取消浏览器侧订阅，否则状态核对（readWebPushStatus）会把
 * 它自动补交回服务端。
 */
export function WebPushSubscriptions() {
  const { t, i18n } = useTranslation();
  const { toast, confirm } = useMessage();
  const [rows, setRows] = useState<SubscriptionRow[] | null>(null);
  const [currentEndpoint, setCurrentEndpoint] = useState<string | null>(null);
  const [busyEndpoint, setBusyEndpoint] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      const [list, current] = await Promise.all([
        request.listWebPushSubscriptions(),
        getCurrentPushEndpoint(),
      ]);
      setRows(list);
      setCurrentEndpoint(current);
      setLoadFailed(false);
    } catch (error) {
      console.warn("[web-push] Failed to list subscriptions:", error);
      setRows((previous) => previous ?? []);
      setLoadFailed(true);
    }
  }, []);

  useEffect(() => {
    // 首次加载走异步请求（setState 在 await 之后，不在 effect 同步阶段）；
    // 与本项目其它设置页同一写法（react/set-state-in-effect）。
    // eslint-disable-next-line react/set-state-in-effect
    void load();
    // 可能在其他设备上刚订阅 / 删除，切回页面时刷新一次。
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [load]);

  const handleTest = async (endpoint: string) => {
    if (busyEndpoint) return;
    setBusyEndpoint(endpoint);
    try {
      const result = await request.testWebPush({ endpoint });
      if (result.ok) {
        toast.success(t("settings.general.webPushTestSent", "Test notification sent."));
      } else if (result.gone) {
        toast.info(
          t("settings.general.webPushTestGone", "The subscription has expired and was removed."),
        );
        await load();
      } else {
        toast.error(
          result.statusCode
            ? t(
                "settings.general.webPushTestFailedStatus",
                "Test notification failed ({{status}}).",
                { status: result.statusCode },
              )
            : t("settings.general.webPushTestFailed", "Test notification failed."),
        );
      }
    } catch (error) {
      console.warn("[web-push] Test push failed:", error);
      toast.error(t("settings.general.webPushTestFailed", "Test notification failed."));
    } finally {
      setBusyEndpoint(null);
    }
  };

  const handleDelete = async (endpoint: string) => {
    if (busyEndpoint) return;
    const confirmed = await confirm({
      title: t("settings.general.webPushDeleteTitle", "Remove push subscription?"),
      content: t(
        "settings.general.webPushDeleteContent",
        "This browser will no longer receive system notification pushes.",
      ),
      buttons: [
        { text: t("message.cancel", "Cancel"), value: null, variant: "outline" },
        {
          text: t("settings.general.webPushDelete", "Remove"),
          value: "confirm",
          variant: "destructive",
        },
      ],
    });
    if (!confirmed) return;
    setBusyEndpoint(endpoint);
    try {
      if (endpoint === currentEndpoint) {
        await unsubscribeWebPush();
      } else {
        await request.unsubscribeWebPush({ endpoint });
      }
      toast.success(t("settings.general.webPushDeleted", "Subscription removed."));
      await load();
    } catch (error) {
      console.warn("[web-push] Delete subscription failed:", error);
      toast.error(t("settings.general.webPushDeleteFailed", "Failed to remove subscription."));
    } finally {
      setBusyEndpoint(null);
    }
  };

  return (
    <div data-slot="web-push-subscriptions">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <label className="text-sm font-medium leading-none">
            {t("settings.general.webPushManage", "Manage subscriptions")}
          </label>
          <span className="text-xs text-muted-foreground/90">
            {t(
              "settings.general.webPushDesc",
              "Once subscribed, this browser receives system notifications (confirmations, finished replies, automation results, assistant reminders) even when the WebUI page is closed.",
            )}
          </span>
        </div>
        <Button
          variant="outline"
          size="sm"
          className="h-7 shrink-0 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
          title={t("settings.general.webPushRefresh", "Refresh")}
          aria-label={t("settings.general.webPushRefresh", "Refresh")}
          onClick={() => void load()}
        >
          <RefreshCw className="size-3" />
        </Button>
      </div>

      <div className="mt-3 space-y-2">
        {rows === null ? (
          <div className="flex items-center gap-2 rounded-lg border border-dashed border-border bg-secondary/20 px-3 py-3 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 shrink-0 animate-spin" />
            {t("settings.general.webPushLoading", "Loading subscriptions…")}
          </div>
        ) : rows.length === 0 ? (
          <div className="flex items-start gap-2.5 rounded-lg border border-dashed border-border bg-secondary/20 px-3 py-3">
            <BellOff className="mt-px size-4 shrink-0 text-muted-foreground/60" />
            <div className="flex min-w-0 flex-col gap-1">
              <span className="text-sm text-foreground/80">
                {t(
                  "settings.general.webPushEmpty",
                  "No browser has subscribed to push notifications yet.",
                )}
              </span>
              <span className="text-xs text-muted-foreground/90">
                {t(
                  "settings.general.webPushEmptyHint",
                  "In the WebUI sidebar, click the bell button in the top-right corner to enable push notifications for this browser.",
                )}
              </span>
            </div>
          </div>
        ) : (
          rows.map((row) => {
            const { host, tail } = describeEndpoint(row.endpoint);
            const isCurrent = row.endpoint === currentEndpoint;
            const busy = busyEndpoint === row.endpoint;
            return (
              <div
                key={row.endpoint}
                className="flex items-center gap-3 rounded-lg border border-border bg-secondary/40 px-3 py-2"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-sm font-medium">{host}</span>
                    {isCurrent && (
                      <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-[0.625rem] leading-none text-primary">
                        {t("settings.general.webPushCurrent", "This browser")}
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 truncate text-[0.6875rem] text-muted-foreground/80">
                    {tail ? `${tail} · ` : ""}
                    {new Date(row.createdAt).toLocaleString(i18n.language)}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    variant="outline"
                    size="xs"
                    className="h-7 gap-1 text-xs text-foreground/70"
                    disabled={busy}
                    onClick={() => void handleTest(row.endpoint)}
                  >
                    <BellRing className="size-3" />
                    {t("settings.general.webPushTest", "Test")}
                  </Button>
                  <Button
                    variant="ghost"
                    size="xs"
                    className="h-7 gap-1 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
                    disabled={busy}
                    onClick={() => void handleDelete(row.endpoint)}
                  >
                    <Trash2 className="size-3" />
                    {t("settings.general.webPushDelete", "Remove")}
                  </Button>
                </div>
              </div>
            );
          })
        )}
        {loadFailed && (
          <p className="text-xs text-destructive">
            {t("settings.general.webPushLoadFailed", "Failed to load push subscriptions.")}
          </p>
        )}
      </div>
    </div>
  );
}
