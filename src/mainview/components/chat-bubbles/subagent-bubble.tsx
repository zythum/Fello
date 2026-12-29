import { memo, useState, useRef, useEffect, useCallback } from "react";
import { useTranslation } from "react-i18next";
import {
  Bot,
  ChevronsDownUp,
  ChevronsUpDown,
  Check,
  X,
  Loader2,
  Ellipsis,
  MessageSquareQuote,
  MessageSquareMore,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { SubagentMessage } from "../../lib/chat-message";
import type { SubagentStatus } from "../../../shared/schema";
import { ScrollArea } from "../../components/ui/scroll-area";
import { ToolBubble } from "./tool-bubble";
import { ThinkingBubble } from "./thinking-bubble";
import { AgentBubble } from "./agent-bubble";
import { PlanBubble } from "./plan-bubble";
import { SessionMessageBubble } from "./session-message-bubble";
import type { BaseBubbleProps } from "./base-bubble";
import { StreamMarkdown } from "../common/stream-markdown";

const statusIcons: Record<SubagentStatus, React.ReactNode> = {
  pending: <Ellipsis className="size-3 text-muted-foreground" />,
  in_progress: <Loader2 className="size-3 animate-spin text-primary" />,
  completed: <Check className="size-3 text-green-400" />,
  failed: <X className="size-3 text-destructive" />,
};

const typographyClasses = cn(
  "w-full max-w-none wrap-anywhere whitespace-pre-wrap",
  "prose dark:prose-invert",
  "prose-p:text-[0.6875rem] prose-p:leading-normal prose-p:text-muted-foreground/70 prose-p:m-0 prose-p:mb-1.5",
  "prose-headings:text-muted-foreground/70 prose-headings:font-medium prose-headings:mt-1.5 prose-headings:mb-1",
  "prose-h1:text-[0.8125rem] prose-h2:text-[0.75rem] prose-h3:text-[0.6875rem] prose-h4:text-[0.6875rem] prose-h5:text-[0.6875rem] prose-h6:text-[0.6875rem]",
  "prose-strong:text-muted-foreground/70 prose-strong:font-medium",
  "prose-a:text-blue-500/70 dark:prose-a:text-blue-400/70 prose-a:underline-offset-4",
  "prose-code:text-muted-foreground/70 prose-code:bg-muted/30 prose-code:px-1 prose-code:py-0.5 prose-code:rounded prose-code:font-normal prose-code:text-[0.6875rem]!",
  "prose-pre:bg-transparent prose-pre:p-0 prose-pre:m-0",
  "prose-li:marker:text-muted-foreground/70 prose-li:text-[0.6875rem] prose-li:text-muted-foreground/70 prose-li:py-px",
  "prose-ul:my-1 prose-ol:my-1 prose-li:my-0 prose-ul:pl-1 prose-ol:pl-1",
  "prose-table:my-2 prose-th:border-border prose-td:border-border",
  "prose-blockquote:border-l-border prose-blockquote:text-muted-foreground/60 prose-blockquote:text-[0.6875rem]",
  "prose-hr:my-4",
);

type SubchatMessage = SubagentMessage["messages"][number];

/**
 * 子代理气泡顶部的 prompt 引用：优先用 `subagent_update.description`；
 * 没有 description 时（例如 Fello 自己的 api-agent 只发 session_message）退回到
 * 子会话收到的第一条来自其他会话的消息文本，保持和迁移前一样的可读性。
 */
function subagentPromptText(message: SubagentMessage): string {
  if (message.prompt) return message.prompt;
  for (const entry of message.messages) {
    if (entry.role !== "session_message") continue;
    if (entry.senderSessionId != null && entry.senderSessionId === message.sessionId) continue;
    const text = entry.contents
      .map((block) => (block.type === "text" ? block.text : ""))
      .join("")
      .trim();
    if (text) return text;
  }
  return "";
}

const MessageBubble = memo(function MessageBubble({
  session,
  message,
  isStreaming,
  readOnly,
  viewerSessionId,
}: BaseBubbleProps<SubchatMessage> & { viewerSessionId?: string }) {
  switch (message.role) {
    case "tool_call":
      return (
        <ToolBubble
          session={session}
          message={message}
          isStreaming={isStreaming}
          readOnly={readOnly}
        />
      );
    case "agent_thought":
      return <ThinkingBubble session={session} message={message} isStreaming={isStreaming} />;
    case "agent_message":
      return <AgentBubble session={session} message={message} isStreaming={isStreaming} />;
    case "plan":
      return <PlanBubble session={session} message={message} isStreaming={isStreaming} />;
    case "session_message":
      return (
        <SessionMessageBubble
          session={session}
          message={message}
          viewerSessionId={viewerSessionId}
        />
      );
    default:
      return null;
  }
});

export const SubagentBubble = memo(function SubagentBubble({
  session,
  message,
  isStreaming: _isStreaming,
  readOnly,
}: BaseBubbleProps<SubagentMessage>) {
  const { t } = useTranslation();
  const status: SubagentStatus = message.status ?? "completed";
  const promptText = subagentPromptText(message);
  const subagentSessionId = message.sessionId;
  // 子任务仍在执行中（pending / in_progress）时，在底部显示状态条
  const isActive = status === "pending" || status === "in_progress";
  // 最后一条消息如果是尚未完成的工具调用，则显示「等待任务完成」而不是「思考中」
  const lastInnerMessage = message.messages[message.messages.length - 1];
  const isWaitingForTask =
    lastInnerMessage?.role === "tool_call" &&
    (lastInnerMessage.status === "in_progress" || lastInnerMessage.status === "pending");
  const userAction = useRef<boolean>(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (userAction.current === true) {
      return;
    }
    if (message.status === "in_progress") {
      // eslint-disable-next-line react/set-state-in-effect
      setOpen(true);
    } else {
      setOpen(false);
    }
  }, [message.status]);

  const toggle = useCallback(() => {
    userAction.current = true;
    setOpen((open) => !open);
  }, []);

  return (
    <div className="subagent-bubble w-full pointer-events-auto py-2 my-4">
      <div className="flex items-center gap-2">
        <Bot className="size-4" />
        <div>
          <span className="text-xs">{message.name}</span>
        </div>
        {message.messages.length > 0 && (
          <button className="text-muted-foreground/80 hover:text-muted-foreground" onClick={toggle}>
            {!open ? <ChevronsUpDown className="size-3" /> : <ChevronsDownUp className="size-3" />}
          </button>
        )}
        <div className="flex-1"></div>
        <div className="mr-3">{statusIcons[status]}</div>
      </div>
      <div className="pl-4 ml-2 pt-1 border-l border-dashed">
        {promptText && (
          <>
            <div className="mt-2 relative min-h-6">
              <MessageSquareQuote className="size-4 absolute top-px -left-6 bg-background text-muted-foreground/70 scale-70" />
              <ScrollArea viewportClassName={cn("pb-4", { "max-h-50": !open })}>
                <StreamMarkdown className={typographyClasses} isStreaming={false}>
                  {promptText}
                </StreamMarkdown>
              </ScrollArea>
            </div>
            <div className="border-t border-dashed -ml-4 mt-px -mb-1" />
          </>
        )}
        <div className="relative">
          {open && message.messages.length > 0 && (
            <>
              <MessageSquareMore className="size-4 absolute top-2 -left-6 bg-background text-muted-foreground/70 scale-70" />
              {message.messages.map((message, index, list) => {
                return (
                  <MessageBubble
                    key={index}
                    session={session}
                    message={message}
                    isStreaming={
                      status !== "completed" && status !== "failed" && index === list.length - 1
                    }
                    readOnly={readOnly}
                    viewerSessionId={subagentSessionId}
                  />
                );
              })}
              {isActive && (
                <div className="text-[0.6875rem] text-muted-foreground/50 -mt-2 mb-2 uppercase tracking-widest">
                  <span className="animate-shimmer-text">
                    {isWaitingForTask
                      ? t("subagentBubble.waitingForTask", "Waiting for task...")
                      : t("subagentBubble.thinking", "Thinking...")}
                  </span>
                </div>
              )}
              <div className="border-b border-dashed -ml-4 -mb-1" />
            </>
          )}
        </div>
      </div>
    </div>
  );
});
