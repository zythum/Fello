import { useEffect, useId, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { Loader2, RotateCw, WifiOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { isWebUI, probeWebUIConnection } from "../../backend";
import { showWebUIAuthErrorPage } from "../../lib/webui-auth-error";
import { getWebUIConnectionState, subscribeWebUIConnection } from "../../lib/webui-connection";

/** 断线后先宽限一小段时间再显示提示，避免网络抖动闪一下遮罩。 */
const DISCONNECT_GRACE_MS = 1500;

/**
 * WebUI 断线提示：整页遮罩，提示连接已断开并让用户手动触发「重新初始化」。
 *
 * 检测在 backend.ts（onclose / 心跳超时 / 首次连接失败）。点击「重新连接」先探测后端
 * 是否可达，可达再整页 reload（重建 WS、清空内存状态、重跑首屏数据拉取）；后端仍不可用
 * 时留在遮罩上提示，避免浏览器直接跳到自带的离线页。
 */
export function WebUIConnectionLost() {
  const connection = useSyncExternalStore(
    subscribeWebUIConnection,
    getWebUIConnectionState,
    getWebUIConnectionState,
  );
  if (!isWebUI || connection.status !== "disconnected") return null;
  return <WebUIDisconnectedOverlay />;
}

/** 只在断线期间挂载：宽限期与探测状态都随重新连上挂载卸载自然复位。 */
function WebUIDisconnectedOverlay() {
  const { t } = useTranslation();
  const titleId = useId();
  const [visible, setVisible] = useState(false);
  const [probing, setProbing] = useState(false);
  const [unreachable, setUnreachable] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), DISCONNECT_GRACE_MS);
    return () => window.clearTimeout(timer);
  }, []);

  if (!visible) return null;

  const handleReconnect = async () => {
    if (probing) return;
    setProbing(true);
    setUnreachable(false);
    const result = await probeWebUIConnection();
    if (result === "ok") {
      // 探测通过：整页 reload 完成重新初始化（新 WS + 清空 store + 重拉初始数据）。
      window.location.reload();
      return;
    }
    if (result === "unauthorized") {
      showWebUIAuthErrorPage();
      return;
    }
    setProbing(false);
    setUnreachable(true);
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
                "Still unable to reach Fello. Make sure Fello is running and the network or tunnel is available, then try again.",
              )
            : t(
                "webUI.connectionLostBody",
                "Make sure Fello is running and the network or tunnel is available, then reconnect.",
              )}
        </p>
        <Button
          size="sm"
          className="mt-1"
          onClick={() => void handleReconnect()}
          disabled={probing}
        >
          {probing ? (
            <Loader2 className="mr-1.5 size-3.5 animate-spin" />
          ) : (
            <RotateCw className="mr-1.5 size-3.5" />
          )}
          {probing
            ? t("webUI.connectionLostReconnecting", "Reconnecting…")
            : t("webUI.connectionLostReconnect", "Reconnect")}
        </Button>
      </div>
    </div>
  );
}
