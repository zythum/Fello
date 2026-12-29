import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { ExternalLink, Globe, ShieldAlert } from "lucide-react";
import { request } from "@/backend";
import { electron } from "@/electron";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { ElicitationAction, ElicitationRequest } from "../../../shared/schema";

interface ElicitationUrlDialogProps {
  target: ElicitationRequest | null;
  /** 本端响应后由调用方移除 target。 */
  onClose: () => void;
}

interface UrlFacts {
  /** host（含端口），用于高亮展示。 */
  host: string;
  isHttp: boolean;
  /** 需要提醒用户注意：非 https、Punycode 域名、IP 直连、无法解析。 */
  suspicious: boolean;
}

const IPV4_HOST_RE = /^\d{1,3}(\.\d{1,3}){3}$/;

/**
 * 只做本地解析，不发任何网络请求（协议禁止预取：不能提前探活、拉 favicon 或做预览）。
 */
function inspectUrl(raw: string): UrlFacts {
  try {
    const parsed = new URL(raw);
    const isHttp = parsed.protocol === "https:" || parsed.protocol === "http:";
    const suspicious =
      !isHttp ||
      parsed.protocol === "http:" ||
      parsed.hostname.includes("xn--") ||
      IPV4_HOST_RE.test(parsed.hostname);
    return { host: parsed.host, isHttp, suspicious };
  } catch {
    return { host: raw, isHttp: false, suspicious: true };
  }
}

/**
 * ACP elicitation（url 模式）确认卡片。
 *
 * Agent 要求用户在浏览器里完成一个站外交互（例如 OAuth 授权）。客户端只负责把用户送到这个
 * URL 并取得明确的知情同意：
 * - 不预取 URL，不把 URL 渲染成可点击链接（只展示全文 + 域名高亮）；
 * - 用户在卡片上点按钮才打开系统浏览器（WebUI 下事件回调里的 window.open 不是用户手势，
 *   会被弹窗拦截，所以必须先有这张卡片）；
 * - accept 只表示「同意打开」，不代表外部交互完成；凭据全程在 Agent 侧。
 */
export function ElicitationUrlDialog({ target, onClose }: ElicitationUrlDialogProps) {
  const { t } = useTranslation();
  const facts = useMemo(() => (target ? inspectUrl(target.url) : null), [target]);

  const respond = (action: ElicitationAction) => {
    if (!target) return;
    void request
      .respondElicitation({ elicitationId: target.elicitationId, action })
      .catch((error) => {
        console.warn("[elicitation] Failed to respond:", error);
      });
    onClose();
  };

  const handleOpen = () => {
    if (!target || !facts?.isHttp) return;
    void electron.openInBrowser(target.url).catch((error) => {
      console.error("[elicitation] Failed to open URL:", error);
    });
    respond("accept");
  };

  const source = target?.title || target?.agentId || null;
  const canOpen = facts?.isHttp === true;

  return (
    <Dialog
      open={!!target}
      onOpenChange={(open) => {
        // 关闭按钮 / ESC = cancel（用户没有做出选择）。
        if (!open) respond("cancel");
      }}
    >
      <DialogContent className="md:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Globe className="size-4 shrink-0 text-sky-500" />
            {t("elicitation.title", "Requests to open a link in your browser")}
          </DialogTitle>
          <DialogDescription>
            {source
              ? t("elicitation.from", "{{source}}", { source })
              : t("elicitation.unknownSource", "An agent")}
          </DialogDescription>
        </DialogHeader>

        {target && (
          <div className="space-y-3">
            {target.message && (
              <p className="text-sm whitespace-pre-wrap break-words text-foreground">
                {target.message}
              </p>
            )}

            <div className="rounded-md border bg-muted/40 p-3 space-y-1">
              <div className="flex items-center gap-1.5 text-sm font-medium break-all">
                <ExternalLink className="size-3.5 shrink-0 text-muted-foreground" />
                <span>{facts?.host}</span>
              </div>
              {/* 完整地址原样展示：不可点击（只有「打开链接」按钮会真正导航）。 */}
              <div className="text-[0.6875rem] font-mono break-all text-muted-foreground select-all">
                {target.url}
              </div>
            </div>

            {!canOpen ? (
              <p className="flex items-start gap-1.5 text-xs text-destructive">
                <ShieldAlert className="size-3.5 shrink-0 mt-px" />
                {t("elicitation.unsupportedUrl", "Only http(s) links can be opened.")}
              </p>
            ) : (
              facts?.suspicious && (
                <p className="flex items-start gap-1.5 text-xs text-amber-600 dark:text-amber-500">
                  <ShieldAlert className="size-3.5 shrink-0 mt-px" />
                  {t(
                    "elicitation.suspiciousUrl",
                    "Double-check the domain before continuing; the link does not use HTTPS or uses an unusual host.",
                  )}
                </p>
              )
            )}
          </div>
        )}

        <DialogFooter>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 text-xs md:mr-auto"
            onClick={() => respond("decline")}
          >
            {t("elicitation.decline", "Decline")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-xs"
            onClick={() => respond("cancel")}
          >
            {t("elicitation.cancel", "Cancel")}
          </Button>
          <Button size="sm" className="h-7 text-xs" disabled={!canOpen} onClick={handleOpen}>
            {t("elicitation.open", "Open link")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
