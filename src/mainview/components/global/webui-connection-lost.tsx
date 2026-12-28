import { useEffect, useId, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { Loader2, RotateCw, WifiOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { isWebUI, requestReconnectNow } from "../../backend";
import { subscribeWebUIConnection, getWebUIConnectionState } from "../../lib/webui-connection";

/**
 * 断线后先宽限一段时间再显示提示：短暂抖动由后台自动重连消化，不打扰用户。
 * 超过这个时长还没连上才盖遮罩。
 */
const DISCONNECT_OVERLAY_DELAY_MS = 4000;
/** 自动重连连续失败到这个次数后（约退避 1s/2s/4s 都失败），文案改成排查提示。 */
const UNREACHABLE_ATTEMPT_THRESHOLD = 4;

/**
 * WebUI 断线提示：整页遮罩，仅在自动重连一段时间仍未恢复时出现。
 *
 * 检测与自动重连都在 backend.ts（onclose / 心跳超时 / 首连失败 → 指数退避重试）。
 * 这里的按钮只是「不等退避，立刻再试一次」；重连成功后由 App 做原地数据重同步，
 * 不再整页 reload（草稿、路由、滚动位置都保留）。
 */
export function WebUIConnectionLost() {
  const connection = useSyncExternalStore(
    subscribeWebUIConnection,
    getWebUIConnectionState,
    getWebUIConnectionState,
  );
  if (!isWebUI || connection.status !== "reconnecting") return null;
  return <WebUIDisconnectedOverlay />;
}

/** 只在断线期间挂载：宽限期与重试状态都随重新连上挂载卸载自然复位。 */
function WebUIDisconnectedOverlay() {
  const { t } = useTranslation();
  const titleId = useId();
  const connection = useSyncExternalStore(
    subscribeWebUIConnection,
    getWebUIConnectionState,
    getWebUIConnectionState,
  );
  const since = connection.since;
  const [visible, setVisible] = useState(false);
  // 点下「立即重连」时记住当时的失败次数：失败一轮（attempt 增加）后 spinner 自然消失，
  // 不需要再用 effect 去重置状态。
  const [retryFromAttempt, setRetryFromAttempt] = useState<number | null>(null);
  const retrying = retryFromAttempt === connection.attempt;

  // 从上一次失败开始计时（不是组件挂载），避免遮罩把宽限期重新算一遍。
  useEffect(() => {
    if (since === null) return;
    const remaining = Math.max(0, since + DISCONNECT_OVERLAY_DELAY_MS - Date.now());
    const timer = window.setTimeout(() => setVisible(true), remaining);
    return () => window.clearTimeout(timer);
  }, [since]);

  if (!visible) return null;

  const unreachable = connection.attempt >= UNREACHABLE_ATTEMPT_THRESHOLD;

  const handleReconnect = () => {
    if (retrying) return;
    setRetryFromAttempt(connection.attempt);
    requestReconnectNow();
  };

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className="fixed inset-0 z-100 flex items-center justify-center bg-background px-6"
    >
      <div className="flex w-full max-w-sm flex-col items-center gap-3 text-center">
        <WifiOff className="size-7 text-muted-foreground" />
        <p id={titleId} className="text-sm font-medium text-foreground">
          {t("webUI.connectionLostTitle", "Connection to Fello was lost")}
        </p>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {unreachable
            ? t(
                "webUI.connectionLostUnreachable",
                "Still unable to reach Fello. Make sure Fello is running and the network or tunnel is available. We will keep retrying automatically.",
              )
            : t(
                "webUI.connectionLostBody",
                "Trying to reconnect automatically. No need to refresh this page.",
              )}
        </p>
        <Button size="sm" className="mt-1" onClick={handleReconnect} disabled={retrying}>
          {retrying ? (
            <Loader2 className="mr-1.5 size-3.5 animate-spin" />
          ) : (
            <RotateCw className="mr-1.5 size-3.5" />
          )}
          {retrying
            ? t("webUI.connectionLostReconnecting", "Reconnecting…")
            : t("webUI.connectionLostReconnect", "Reconnect now")}
        </Button>
      </div>
    </div>
  );
}
