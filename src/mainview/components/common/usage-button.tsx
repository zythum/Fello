import { useTranslation } from "react-i18next";
import { ReceiptTurkishLira } from "lucide-react";
import { useAppStore } from "../../store";
import { buttonVariants } from "@/components/ui/button";
import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import type { SessionInfo } from "../../../shared/schema";

export function UsageButton({
  session,
  onOpenMemory,
  onDreamNow,
}: {
  session: SessionInfo;
  /** Personal Assistant only: opens memory.md from the usage panel. */
  onOpenMemory?: () => void;
  /** Personal Assistant only: runs a Dream (memory consolidation) now. */
  onDreamNow?: () => void;
}) {
  const { t } = useTranslation();
  const configuredAgents = useAppStore((s) => s.configuredAgents);
  const { usage } = session;
  // 「查看明细」只对 Fello 自己的 api-agent 有意义：它同进程，直接把每轮用量与本地
  // breakdown 交给后端（不走 ACP），stdio 第三方 agent 没有这份数据。
  const isApiAgent = configuredAgents.some(
    (agent) => agent.id === session.agentId && agent.type === "api",
  );

  // The assistant always exposes memory actions from this panel, even before the first usage arrives.
  if (!usage && !onOpenMemory && !onDreamNow) return null;

  const pct = usage?.size ? (usage.used / usage.size) * 100 : 0;
  const pctColor = pct > 90 ? "bg-red-500" : pct > 75 ? "bg-amber-500" : "bg-primary";

  return (
    <PopoverPrimitive.Root>
      <PopoverPrimitive.Trigger className="flex size-7 items-center justify-center rounded-md text-sidebar-foreground/45 hover:bg-sidebar-accent/30 hover:text-sidebar-foreground/70 outline-none transition-colors data-pressed:bg-sidebar-accent/40">
        <ReceiptTurkishLira className="size-4" />
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Positioner side="bottom" align="end" sideOffset={4}>
          <PopoverPrimitive.Popup className="z-10 w-80 max-w-[calc(100vw-1rem)] rounded-xl border border-border bg-popover text-popover-foreground shadow-lg outline-none p-4 origin-(--transform-origin) data-ending-style:scale-90 data-starting-style:scale-90 data-ending-style:opacity-0 data-starting-style:opacity-0 transition-[transform,opacity] duration-100">
            <div className="space-y-4 text-xs">
              {/* Context window */}
              {usage && (
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <span className="font-semibold text-foreground/80">
                      {t("chatHeader.contextWindow")}
                    </span>
                    {usage.size > 1 ? (
                      <span className="font-mono text-[0.6875rem] text-muted-foreground tabular-nums">
                        {usage.used.toLocaleString()} / {usage.size.toLocaleString()}
                      </span>
                    ) : null}
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all ${pctColor}`}
                      style={{ width: `${Math.min(pct, 100)}%` }}
                    />
                  </div>
                  <div className="mt-1 flex justify-between text-[0.6875rem] text-muted-foreground/60">
                    <span>{t("chatHeader.percentUsed", { pct: pct.toFixed(2) })}</span>
                    {usage.size > 1 ? (
                      <span>
                        {t("chatHeader.remaining", {
                          count: (usage.size - usage.used).toLocaleString(),
                        })}
                      </span>
                    ) : null}
                  </div>
                  {usage.cost && (
                    <div className="mt-2 flex justify-between text-[0.6875rem]">
                      <span className="text-muted-foreground">{t("chatHeader.cost")}</span>
                      <span className="font-mono tabular-nums text-foreground/80">
                        {usage.cost.amount} {usage.cost.currency}
                      </span>
                    </div>
                  )}
                </div>
              )}
              {isApiAgent && (
                <PopoverPrimitive.Close
                  className={buttonVariants({
                    variant: "outline",
                    size: "xs",
                    className: "w-full py-3 font-normal border-border!",
                  })}
                  onClick={() => {
                    document.dispatchEvent(new CustomEvent("fello-open-token-usage"));
                  }}
                >
                  {t("chatHeader.viewBreakdown", "View Breakdown")}
                </PopoverPrimitive.Close>
              )}
              {(onDreamNow || onOpenMemory) && (
                <div className="flex gap-2">
                  {onDreamNow && (
                    <PopoverPrimitive.Close
                      className={buttonVariants({
                        variant: "outline",
                        size: "xs",
                        className: "flex-1 py-3 font-normal border-border!",
                      })}
                      onClick={onDreamNow}
                    >
                      {t("assistant.dreamNow", "Dream now")}
                    </PopoverPrimitive.Close>
                  )}
                  {onOpenMemory && (
                    <PopoverPrimitive.Close
                      className={buttonVariants({
                        variant: "outline",
                        size: "xs",
                        className: "flex-1 py-3 font-normal border-border!",
                      })}
                      onClick={onOpenMemory}
                    >
                      {t("assistant.memory.view", "View Memory")}
                    </PopoverPrimitive.Close>
                  )}
                </div>
              )}
            </div>
          </PopoverPrimitive.Popup>
        </PopoverPrimitive.Positioner>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
