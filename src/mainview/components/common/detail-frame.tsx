import { createContext, useContext, useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ArrowRight, X } from "lucide-react";
import { useAppStore } from "../../store";
import { useSidebarInlineOpen } from "../../lib/sidebar-layout";
import type { DetailHistoryNav } from "../../lib/detail-history";
import { cn } from "@/lib/utils";

/**
 * What a detail column host (Session / Assistant / Task) provides to the detail it shows:
 * layout mode, how to close it, and optional back/forward navigation.
 * Detail components only render a `DetailHeader` and read none of this directly.
 */
interface DetailFrameValue {
  compact: boolean;
  onClose?: () => void;
  history?: DetailHistoryNav;
}

const DetailFrameContext = createContext<DetailFrameValue>({ compact: false });

export function DetailFrame({
  compact,
  onClose,
  history,
  children,
}: DetailFrameValue & { children: ReactNode }) {
  // Depend on the individual fields, not the history object, so that pushing a new
  // entry (which only changes the history's `current`) does not re-render every consumer.
  const hasHistory = history !== undefined;
  const canBack = history?.canBack ?? false;
  const canForward = history?.canForward ?? false;
  const back = history?.back;
  const forward = history?.forward;
  const value = useMemo<DetailFrameValue>(
    () => ({
      compact,
      onClose,
      history: hasHistory && back && forward ? { canBack, canForward, back, forward } : undefined,
    }),
    [compact, onClose, hasHistory, canBack, canForward, back, forward],
  );
  return <DetailFrameContext.Provider value={value}>{children}</DetailFrameContext.Provider>;
}

const iconButtonClass =
  "flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted-foreground/10 hover:text-foreground transition-colors";

function HistoryButtons({ history }: { history: DetailHistoryNav }) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-0.5" style={{ WebkitAppRegion: "no-drag" }}>
      <button
        type="button"
        onClick={history.back}
        disabled={!history.canBack}
        title={t("detail.back", "Back")}
        aria-label={t("detail.back", "Back")}
        className={cn(iconButtonClass, "disabled:pointer-events-none disabled:opacity-30")}
      >
        <ArrowLeft className="size-3.5" />
      </button>
      <button
        type="button"
        onClick={history.forward}
        disabled={!history.canForward}
        title={t("detail.forward", "Forward")}
        aria-label={t("detail.forward", "Forward")}
        className={cn(iconButtonClass, "disabled:pointer-events-none disabled:opacity-30")}
      >
        <ArrowRight className="size-3.5" />
      </button>
    </div>
  );
}

interface DetailHeaderProps {
  /** Left side: icon and title. */
  children: ReactNode;
  /** Extra controls shown before the back/forward and close buttons. */
  actions?: ReactNode;
  /** Extra controls shown after the back/forward buttons (before the close button). */
  trailingActions?: ReactNode;
  /**
   * - `primary`: the title bar of a standalone detail panel (h-12, draggable window region)
   * - `secondary`: a sub-header inside other page content (h-10, not draggable)
   */
  level?: "primary" | "secondary";
}

/** The shared detail header: window chrome spacing, history buttons and the close button. */
export function DetailHeader({
  children,
  actions,
  trailingActions,
  level = "primary",
}: DetailHeaderProps) {
  const { compact, onClose, history } = useContext(DetailFrameContext);
  const { t } = useTranslation();
  const sidebarInlineOpen = useSidebarInlineOpen();
  const isMacApp = useAppStore((s) => s.isMacApp);
  const isFullScreen = useAppStore((s) => s.isFullScreen);
  const showMacTrafficLightSpace = compact && isMacApp && !isFullScreen;
  const secondary = level === "secondary";

  return (
    <div
      className={cn(
        "shrink-0 border-b border-border flex items-center justify-between gap-2 px-2 bg-background transition-[padding]",
        secondary ? "h-10" : "h-12",
        !compact ? "" : sidebarInlineOpen ? "pl-2.5" : showMacTrafficLightSpace ? "pl-27" : "pl-10",
      )}
      style={secondary ? undefined : { WebkitAppRegion: "drag" }}
    >
      <div className="flex min-w-0 flex-1 items-center gap-1.5">{children}</div>
      <div className="flex shrink-0 items-center gap-2">
        {actions}
        {history && (history.canBack || history.canForward) && <HistoryButtons history={history} />}
        {trailingActions}
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label={t("detail.close", "Close")}
            className={iconButtonClass}
            style={{ WebkitAppRegion: "no-drag" }}
          >
            <X className="size-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}
