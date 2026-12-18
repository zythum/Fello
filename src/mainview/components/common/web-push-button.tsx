import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { BellCheck, BellOff, BellPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useMessage } from "../providers/message";
import {
  getUnsupportedReason,
  readWebPushStatus,
  subscribeWebPush,
  unsubscribeWebPush,
  type WebPushStatus,
  type WebPushUnsupportedReason,
} from "../../lib/web-push";

/**
 * WebUI-only toggle for receiving push notifications on this browser. Never subscribes by
 * itself: the permission prompt only appears after a click.
 */
export function WebPushButton({ className }: { className?: string }) {
  const { t } = useTranslation();
  const { toast } = useMessage();
  const [status, setStatus] = useState<WebPushStatus>("loading");
  const [busy, setBusy] = useState(false);

  const readStatus = useCallback(async (): Promise<WebPushStatus> => {
    try {
      return await readWebPushStatus();
    } catch (error) {
      console.warn("[web-push] Failed to read status:", error);
      return "unsubscribed";
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      void readStatus().then((next) => {
        if (!cancelled) setStatus(next);
      });
    };
    load();
    // The user may change the permission in the browser's site settings while the page is open.
    const onVisible = () => {
      if (document.visibilityState === "visible") load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [readStatus]);

  const toggle = async () => {
    if (busy || (status !== "subscribed" && status !== "unsubscribed")) return;
    setBusy(true);
    try {
      setStatus(status === "subscribed" ? await unsubscribeWebPush() : await subscribeWebPush());
    } catch (error) {
      console.error("[web-push] Toggle failed:", error);
      toast.error(t("webPush.failed", "Failed to change push notifications."));
      setStatus(await readStatus());
    } finally {
      setBusy(false);
    }
  };

  const unsupportedReasons: Record<WebPushUnsupportedReason, string> = {
    insecure: t(
      "webPush.unsupportedInsecure",
      "Push notifications need HTTPS. Open this page over HTTPS (for example through a tunnel).",
    ),
    "no-service-worker": t(
      "webPush.unsupportedNoServiceWorker",
      "This browser does not support service workers.",
    ),
    "no-push": t("webPush.unsupportedNoPush", "This browser does not support push notifications."),
    "ios-install": t(
      "webPush.unsupportedIosInstall",
      'On iOS, add this page to the Home Screen first (Share, then "Add to Home Screen"), then open it from there.',
    ),
  };
  const reason = getUnsupportedReason();

  const label =
    status === "unsupported"
      ? reason
        ? unsupportedReasons[reason]
        : t("webPush.unsupported", "Push notifications are not supported here.")
      : status === "denied"
        ? t(
            "webPush.denied",
            "Notifications are blocked for this site. Allow them in the browser's site settings.",
          )
        : status === "subscribed"
          ? t(
              "webPush.subscribed",
              "Push notifications are on for this browser. Click to turn off.",
            )
          : t("webPush.unsubscribed", "Turn on push notifications for this browser.");

  const Icon =
    status === "subscribed"
      ? BellCheck
      : status === "unsupported" || status === "denied"
        ? BellOff
        : BellPlus;

  return (
    <Tooltip>
      {/* The span is the trigger so the tooltip still shows while the button is disabled. */}
      <TooltipTrigger render={<span className={cn("inline-flex", className)} />}>
        <Button
          variant="ghost"
          size="icon"
          aria-label={label}
          disabled={busy || status === "loading" || status === "unsupported" || status === "denied"}
          className="size-6 text-sidebar-foreground/60 hover:bg-sidebar-accent hover:text-sidebar-foreground/70"
          onClick={() => void toggle()}
        >
          <Icon className={cn("size-4", status === "subscribed" && "text-foreground")} />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6} className="max-w-64">
        {label}
      </TooltipContent>
    </Tooltip>
  );
}
