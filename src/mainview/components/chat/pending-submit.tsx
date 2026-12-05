import { ArrowUp, Clock3, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { PendingPromptInfo } from "../../../shared/schema";

/**
 * 流式生成期间的待发送列表，展示在输入框上方。
 *
 * 只负责呈现与取消；正文保存在 backend 内存，入队 / 自动发送由 backend 负责。
 */
export function PendingSubmitBar({
  items,
  onCancel,
  paused = false,
  canSendNow = false,
  onSendNow,
}: {
  items: PendingPromptInfo[];
  onCancel: (item: PendingPromptInfo) => void;
  /** 队列是否因停止 / 报错 / iLink 接管而暂停自动发送。 */
  paused?: boolean;
  /** 当前空闲时显示「发送」按钮，由用户决定是否继续执行队列。 */
  canSendNow?: boolean;
  onSendNow?: (item: PendingPromptInfo) => void;
}) {
  const { t } = useTranslation();
  if (items.length === 0) return null;

  const hint = paused
    ? t("chatInput.pendingPausedHint", "Auto-send paused. Click Send to continue.")
    : canSendNow
      ? t("chatInput.pendingQueuedHint", "Waiting to auto-send")
      : t("chatInput.pendingHint", "Will send when the current reply finishes");

  return (
    <div className="ml-0.5 -mb-1 flex flex-col">
      <div className="pb-1.5 mb-1 text-[10px] text-muted-foreground/60 border-b border-border/60">
        {hint}
      </div>
      <div className="flex flex-col divide-y divide-border/60 border-b border-border/60">
        {items.map((item) => {
          const preview = item.text.replace(/\s+/g, " ").trim();
          return (
            <div
              key={item.id}
              className="flex items-center gap-2 py-1 text-xs text-muted-foreground first:pt-0"
            >
              <Clock3 className="size-3.5 shrink-0" />
              <span className="min-w-0 flex-1 truncate">
                {preview || t("chatInput.pendingAttachmentsOnly", "Attachments")}
              </span>
              {item.attachmentCount > 0 && (
                <span className="shrink-0 text-[10px] text-muted-foreground/60">
                  {t("chatInput.pendingAttachmentCount", {
                    n: item.attachmentCount,
                    defaultValue: "{{n}} attachment(s)",
                  })}
                </span>
              )}
              <div className="flex items-center gap-0.5">
                {canSendNow && onSendNow && (
                  <button
                    type="button"
                    onClick={() => onSendNow(item)}
                    title={t("chatInput.pendingSendNow", "Send")}
                    aria-label={t("chatInput.pendingSendNow", "Send")}
                    className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground/60 outline-none transition-colors hover:bg-accent hover:text-foreground"
                  >
                    <ArrowUp className="size-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onCancel(item)}
                  title={t("chatInput.pendingCancel", "Cancel queued message")}
                  aria-label={t("chatInput.pendingCancel", "Cancel queued message")}
                  className="-mr-1 flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground/60 outline-none transition-colors hover:bg-accent hover:text-foreground"
                >
                  <X className="size-3.5" />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
