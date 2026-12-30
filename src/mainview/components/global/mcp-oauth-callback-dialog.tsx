import { useState } from "react";
import { useTranslation } from "react-i18next";
import { request } from "@/backend";
import { electron } from "@/electron";
import { extractErrorMessage } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export interface McpOAuthCallbackTarget {
  serverId: string;
  /** 已生成的授权页地址：由用户在对话框里点击按钮打开。 */
  url?: string;
  /** 从 pending 流程恢复时直接进入粘贴步骤（用户此前已经打开过授权页）。 */
  resumeAtPaste?: boolean;
}

interface McpOAuthCallbackDialogProps {
  target: McpOAuthCallbackTarget | null;
  /** 关闭对话框（提交成功或取消后由调用方移除 target）。 */
  onClose: () => void;
}

type Step = "prompt" | "paste";

/**
 * MCP OAuth 对话框，两步：
 * 1. 提示某个 MCP Server 需要 OAuth 登录，点按钮才打开授权页
 *    —— 不能在事件回调里直接 window.open，WebUI 下不是用户手势会被弹窗拦截；
 * 2. 授权页（GitHub Pages 固定页面）展示回调地址，用户把地址粘回来，由后端校验 state 并换 token。
 */
export function McpOAuthCallbackDialog({ target, onClose }: McpOAuthCallbackDialogProps) {
  const { t } = useTranslation();
  const serverId = target?.serverId ?? null;
  const authorizeUrl = target?.url;
  const [step, setStep] = useState<Step>(
    target?.resumeAtPaste || !target?.url ? "paste" : "prompt",
  );
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // 取消 = 关掉后端进行中的授权流程（立刻结束等待，不删已有凭证）：会话创建 / 加载会马上失败，
  // 用户可以调整 MCP 配置或停用该 server 后重试；对话框随之关闭。
  const handleCancel = () => {
    if (serverId) {
      void request.cancelMcpOAuth({ serverId }).catch((error) => {
        console.warn("[mcp-oauth] Failed to cancel authorization:", error);
      });
    }
    onClose();
  };

  const handleOpenAuthorization = () => {
    if (authorizeUrl) {
      void electron.openInBrowser(authorizeUrl).catch((err) => {
        console.error("[mcp-oauth] Failed to open authorization URL:", err);
      });
    }
    setStep("paste");
  };

  const handleSubmit = async () => {
    if (!serverId || submitting) return;
    const input = value.trim();
    if (!input) {
      setError(
        t("mcpOAuth.emptyInput", "Paste the callback URL copied from the authorization page."),
      );
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await request.submitMcpOAuthCallback({ serverId, callbackInput: input });
      onClose();
    } catch (err) {
      setError(
        extractErrorMessage(err) || t("mcpOAuth.failed", "Failed to complete authorization."),
      );
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={!!target}
      onOpenChange={(open) => {
        if (!open) handleCancel();
      }}
    >
      <DialogContent showCloseButton={!submitting} className="md:max-w-lg">
        {step === "prompt" ? (
          <>
            <DialogHeader>
              <DialogTitle>
                {t("mcpOAuth.promptTitle", "{{serverId}} requires OAuth sign-in", {
                  serverId: serverId ?? "",
                })}
              </DialogTitle>
            </DialogHeader>
            <DialogDescription>
              {t(
                "mcpOAuth.promptDescription",
                "Fello will open the authorization page in your browser. After signing in, copy the callback URL from the page back into this dialog.",
              )}
            </DialogDescription>
            <DialogFooter>
              <Button size="sm" variant="outline" className="h-7 text-xs" onClick={handleCancel}>
                {t("mcpOAuth.cancel", "Cancel")}
              </Button>
              <Button size="sm" className="h-7 text-xs" onClick={handleOpenAuthorization}>
                {t("mcpOAuth.openAuthorization", "Open authorization page")}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{t("mcpOAuth.title", "Complete MCP Authorization")}</DialogTitle>
            </DialogHeader>
            <DialogDescription>
              {t(
                "mcpOAuth.description",
                "Finish signing in in the browser, copy the callback URL from the authorization page, then paste it here.",
              )}
            </DialogDescription>
            <div className="space-y-2">
              <Textarea
                autoFocus
                value={value}
                onChange={(event) => {
                  setValue(event.target.value);
                  if (error) setError(null);
                }}
                placeholder={t(
                  "mcpOAuth.placeholder",
                  "https://zythum.github.io/Fello/mcp/oauth/callback.html?code=...&state=...",
                )}
                rows={3}
                disabled={submitting}
                spellCheck={false}
                className="max-h-32 font-mono text-xs! break-all"
              />
              {error ? (
                <p className="text-xs break-all text-destructive">{error}</p>
              ) : (
                <p className="text-[0.6875rem] text-muted-foreground">
                  {t(
                    "mcpOAuth.hint",
                    "Closing keeps the authorization pending; click Authorize again to reopen.",
                  )}
                </p>
              )}
            </div>
            <DialogFooter>
              {authorizeUrl && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 text-xs md:mr-auto"
                  disabled={submitting}
                  onClick={handleOpenAuthorization}
                >
                  {t("mcpOAuth.reopen", "Reopen authorization page")}
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                disabled={submitting}
                onClick={handleCancel}
              >
                {t("mcpOAuth.cancel", "Cancel")}
              </Button>
              <Button
                size="sm"
                className="h-7 text-xs"
                disabled={submitting || value.trim() === ""}
                onClick={() => void handleSubmit()}
              >
                {submitting
                  ? t("mcpOAuth.submitting", "Completing...")
                  : t("mcpOAuth.submit", "Complete")}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
