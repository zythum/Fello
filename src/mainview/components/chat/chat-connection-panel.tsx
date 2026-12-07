import { useState, type ReactNode } from "react";
import { Loader2, RotateCw, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";

export type ChatConnectionView = "connecting" | "failed";

export interface ChatConnectionPanelProps {
  /** 当前处于连接中还是连接失败。 */
  state: ChatConnectionView;
  /** 连接中的提示文案。 */
  connectingLabel: string;
  /** 失败态的标题。 */
  failedTitle: string;
  /** 失败态的兜底提示（没有原始错误时展示）。 */
  failedHint?: string;
  /** 最近一次连接失败的原始错误。 */
  error?: string | null;
  reloadLabel: string;
  reloadingLabel: string;
  /**
   * 直接执行重试。resolve 表示提交成功（连接状态由上层通过 props 回流），
   * reject 表示失败，具体错误提示由调用方负责。
   */
  onReload: () => Promise<void>;
  /** 失败态下的附加内容（例如会话 / 助理的配置区）。 */
  children?: ReactNode;
}

/**
 * 占满 header 以下整列（原 chat-area + chat-input 的位置）的连接状态：
 * 连接中显示 spinner，失败时平铺原来的失败卡片与重试按钮。
 *
 * 右侧 panel 与 header 不受影响，加载期间仍可查看文件 / 终端。
 */
export function ChatConnectionPanel({
  state,
  connectingLabel,
  failedTitle,
  failedHint,
  error,
  reloadLabel,
  reloadingLabel,
  onReload,
  children,
}: ChatConnectionPanelProps) {
  const [isReloading, setIsReloading] = useState(false);
  const failed = state === "failed";

  const handleReload = async () => {
    if (isReloading) return;
    setIsReloading(true);
    try {
      await onReload();
    } catch {
      // 调用方已经 toast 了具体错误；保持失败态让用户修正后重试。
    } finally {
      setIsReloading(false);
    }
  };

  if (!failed) {
    return (
      <div className="flex flex-1 min-h-0 flex-col items-center justify-center gap-4">
        <Loader2 className="size-8 animate-spin text-primary" />
        <p className="text-sm font-normal text-muted-foreground/60">{connectingLabel}</p>
      </div>
    );
  }

  return (
    <ScrollArea className="flex-1 min-h-0">
      <div className="flex min-h-full w-full flex-col items-center justify-center px-6 py-8">
        <div className="flex w-full max-w-md flex-col items-center gap-4">
          <div className="flex flex-col items-center gap-1.5">
            <TriangleAlert className="size-6 text-amber-500" />
            <p className="text-sm font-normal text-muted-foreground">{failedTitle}</p>
            {failedHint && (
              <p className="text-center text-xs text-muted-foreground/60">{failedHint}</p>
            )}
          </div>

          {error && (
            <div className="w-full rounded-md border border-amber-500/30 bg-amber-500/5 p-2.5 text-xs whitespace-pre-wrap wrap-break-word text-muted-foreground">
              {error}
            </div>
          )}

          {children}

          <Button size="sm" onClick={() => void handleReload()} disabled={isReloading}>
            {isReloading ? (
              <Loader2 className="mr-1.5 size-3.5 animate-spin" />
            ) : (
              <RotateCw className="mr-1.5 size-3.5" />
            )}
            {isReloading ? reloadingLabel : reloadLabel}
          </Button>
        </div>
      </div>
    </ScrollArea>
  );
}
