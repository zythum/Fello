import { memo, useState } from "react";
import { useTranslation } from "react-i18next";
import { MessageSquareText } from "lucide-react";
import { cn } from "@/lib/utils";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ContentBlocks } from "../content-blocks/content-blocks";
import { useSubagentName } from "../../lib/session-selectors";
import type { SessionMessage } from "../../lib/chat-message";
import type { BaseBubbleProps } from "./base-bubble";

/**
 * 会话之间的消息（ACP `session_message`）：父会话发给子代理的任务指令、子代理回报等。
 * 以 tool call 卡片的形式展示：单行头部（图标 + 来源/去向 + 对端子代理名），点开看消息内容。
 */
export const SessionMessageBubble = memo(function SessionMessageBubble({
  session,
  message,
  viewerSessionId,
}: BaseBubbleProps<SessionMessage> & {
  /** 当前查看的会话 id（子代理气泡里是子会话 id）；默认取主会话的 resumeId。 */
  viewerSessionId?: string;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const viewer = viewerSessionId ?? session.resumeId;
  // 发件人是当前会话 → 发往其他会话；其余（含发送方未知、协议要求不猜测）都算来自其他会话。
  const incoming = message.senderSessionId !== viewer;
  const peerSessionId = incoming ? message.senderSessionId : message.recipientSessionId;
  // 只显示能对应到子代理名字的对端（父会话的 resumeId 对用户没有意义）。
  const peerName = useSubagentName(session.id, peerSessionId);

  if (!message.contents || message.contents.length === 0) {
    return null;
  }
  const label = incoming
    ? t("sessionMessage.incoming", "Message from another session")
    : t("sessionMessage.outgoing", "Message to another session");

  return (
    <div className="session-message-bubble my-4 overflow-hidden rounded-md border border-border bg-secondary/40 pointer-events-auto">
      <Collapsible
        className="text-xs min-w-0 overflow-hidden group"
        open={open}
        onOpenChange={setOpen}
      >
        <CollapsibleTrigger
          render={<div />}
          nativeButton={false}
          className={cn(
            "flex select-none items-center gap-2 px-2.5 py-2 hover:bg-secondary",
            open && "bg-secondary/80",
          )}
        >
          <MessageSquareText className="size-3 text-cyan-400" />
          <span className="min-w-0 flex-1 font-normal text-foreground truncate">{label}</span>
          {peerSessionId && peerName && (
            <span
              className="inline-flex shrink-0 items-center gap-1 rounded bg-secondary px-1.5 h-5 text-[0.6875rem] text-secondary-foreground/80"
              title={`${peerName} · ${peerSessionId}`}
            >
              <span className="max-w-40 truncate">{peerName}</span>
            </span>
          )}
        </CollapsibleTrigger>
        <CollapsibleContent className="border-t border-border overflow-hidden bg-secondary/50">
          <ScrollArea viewportClassName="max-h-[70vh]">
            <div className="px-2.5 py-2 text-foreground/80">
              <ContentBlocks
                blocks={message.contents}
                role={message.role}
                session={session}
                isStreaming={false}
              />
            </div>
          </ScrollArea>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
});
