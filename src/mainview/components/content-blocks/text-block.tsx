import { memo } from "react";
import { cn } from "@/lib/utils";
import type { TextContent } from "@agentclientprotocol/sdk";
import type { SessionInfo } from "../../../shared/schema";
import type { ChatMessage } from "../../lib/chat-message";
import { useChatImageSource } from "../../lib/chat-image-source";
import { StreamMarkdown } from "../common/stream-markdown";

interface TextBlockProps {
  block: TextContent;
  role: ChatMessage["role"];
  session?: SessionInfo;
  isStreaming?: boolean;
}

const baseClasses = "max-w-none wrap-anywhere whitespace-pre-wrap";

const typographyClasses: Record<string, string> = {
  agent_thought: cn(
    baseClasses,
    "prose dark:prose-invert",
    "prose-p:text-[0.6875rem] prose-p:leading-normal prose-p:text-muted-foreground/60 prose-p:italic prose-p:m-0 prose-p:mb-1.5",
    "prose-headings:text-muted-foreground/70 prose-headings:font-medium prose-headings:mt-1.5 prose-headings:mb-1",
    "prose-h1:text-[0.8125rem] prose-h2:text-[0.75rem] prose-h3:text-[0.6875rem] prose-h4:text-[0.6875rem] prose-h5:text-[0.6875rem] prose-h6:text-[0.6875rem]",
    "prose-strong:text-muted-foreground/70 prose-strong:font-medium",
    "prose-a:text-blue-500/70 dark:prose-a:text-blue-400/70 prose-a:underline-offset-4",
    "prose-code:text-muted-foreground/70 prose-code:bg-muted/30 prose-code:px-1 prose-code:py-0.5 prose-code:rounded prose-code:font-normal prose-code:text-[0.6875rem]!",
    "prose-pre:bg-transparent prose-pre:p-0 prose-pre:m-0",
    "prose-li:marker:text-muted-foreground/50 prose-li:text-[0.6875rem] prose-li:text-muted-foreground/60 prose-li:py-px",
    "prose-ul:my-1 prose-ol:my-1 prose-li:my-0 prose-ul:pl-1 prose-ol:pl-1",
    "prose-table:my-2 prose-th:border-border prose-td:border-border",
    "prose-blockquote:border-l-border prose-blockquote:text-muted-foreground/60 prose-blockquote:text-[0.6875rem]",
    "prose-hr:my-4",
  ),
  user_message: cn(
    baseClasses,
    "prose prose-sm dark:prose-invert",
    "prose-p:leading-normal prose-p:text-card-foreground/75 prose-p:my-2 prose-p:text-[0.8125rem]",
    "prose-headings:text-card-foreground prose-headings:font-medium prose-headings:mt-2.5 prose-headings:mb-1",
    "prose-h1:text-[0.9375rem] prose-h2:text-[0.875rem] prose-h3:text-[0.8125rem] prose-h4:text-[0.75rem] prose-h5:text-[0.75rem] prose-h6:text-[0.6875rem]",
    "prose-strong:text-card-foreground prose-strong:font-medium",
    "prose-a:text-blue-500 dark:prose-a:text-blue-400 prose-a:underline-offset-4 prose-a:text-[0.8125rem]",
    "prose-code:text-card-foreground prose-code:bg-background/50 prose-code:px-1 prose-code:py-0.5 prose-code:rounded prose-code:font-normal prose-code:text-[0.75rem]!",
    "prose-pre:bg-transparent prose-pre:p-0 prose-pre:m-0",
    "prose-ol:pl-0.5 prose-ol:my-1 prose-ul:pl-0.5 prose-ul:my-1",
    "prose-li:pl-0 prose-li:text-[0.8125rem]",
    "prose-table:my-2 prose-th:border-border prose-td:border-border",
    "prose-hr:my-1",
  ),
  agent_message: cn(
    baseClasses,
    "prose prose-sm dark:prose-invert",
    "prose-p:leading-normal prose-p:text-foreground/80 prose-p:my-2 prose-p:text-[0.8125rem]",
    "prose-headings:text-foreground prose-headings:font-medium prose-headings:mt-2.5 prose-headings:mb-1",
    "prose-h1:text-[0.9375rem] prose-h2:text-[0.875rem] prose-h3:text-[0.8125rem] prose-h4:text-[0.75rem] prose-h5:text-[0.75rem] prose-h6:text-[0.6875rem]",
    "prose-strong:text-foreground prose-strong:font-medium",
    "prose-a:text-blue-500 dark:prose-a:text-blue-400 prose-a:no-underline prose-a:underline-offset-4 prose-a:text-[0.8125rem]",
    "prose-code:text-foreground/80 prose-code:bg-muted prose-code:px-1.5 prose-code:py-0.5 prose-code:rounded-md prose-code:font-normal prose-code:text-[0.75rem]!",
    "prose-pre:bg-transparent prose-pre:p-0 prose-pre:m-0",
    "prose-li:marker:text-muted-foreground/70 prose-li:text-[0.8125rem]",
    "prose-blockquote:border-l-primary/50 prose-blockquote:text-muted-foreground prose-blockquote:not-italic prose-blockquote:text-[0.8125rem]",
    "prose-table:my-2 prose-th:border-border prose-td:border-border",
  ),
  session_message: cn(
    baseClasses,
    "prose dark:prose-invert",
    "prose-p:text-[0.6875rem] prose-p:leading-normal prose-p:text-foreground/80 prose-p:m-0 prose-p:mb-1.5",
    "prose-headings:text-foreground/80 prose-headings:font-medium prose-headings:mt-1.5 prose-headings:mb-1",
    "prose-h1:text-[0.8125rem] prose-h2:text-[0.75rem] prose-h3:text-[0.6875rem] prose-h4:text-[0.6875rem] prose-h5:text-[0.6875rem] prose-h6:text-[0.6875rem]",
    "prose-strong:text-foreground/80 prose-strong:font-medium",
    "prose-a:text-blue-500/70 dark:prose-a:text-blue-400/70 prose-a:underline-offset-4",
    "prose-code:text-foreground/80 prose-code:bg-muted/30 prose-code:px-1 prose-code:py-0.5 prose-code:rounded prose-code:font-normal prose-code:text-[0.6875rem]!",
    "prose-pre:bg-transparent prose-pre:p-0 prose-pre:m-0",
    "prose-li:marker:text-muted-foreground/60 prose-li:text-[0.6875rem] prose-li:text-foreground/80 prose-li:py-px",
    "prose-ul:my-1 prose-ol:my-1 prose-li:my-0 prose-ul:pl-1 prose-ol:pl-1",
    "prose-table:my-2 prose-th:border-border prose-td:border-border",
    "prose-blockquote:border-l-border prose-blockquote:text-foreground/70 prose-blockquote:text-[0.6875rem]",
    "prose-hr:my-4",
  ),
  fallback: cn(
    baseClasses,
    "prose prose-sm dark:prose-invert",
    "prose-p:leading-snug prose-p:text-card-foreground/75 prose-p:m-0 prose-p:text-[0.8125rem]",
    "prose-headings:text-card-foreground prose-headings:font-medium prose-headings:mt-2.5 prose-headings:mb-1",
    "prose-h1:text-[0.9375rem] prose-h2:text-[0.875rem] prose-h3:text-[0.8125rem] prose-h4:text-[0.75rem] prose-h5:text-[0.75rem] prose-h6:text-[0.6875rem]",
    "prose-strong:text-card-foreground prose-strong:font-medium",
    "prose-a:text-blue-500 dark:prose-a:text-blue-400 prose-a:underline-offset-4 prose-a:text-[0.8125rem]",
    "prose-code:text-card-foreground/80 prose-code:bg-muted prose-code:px-1 prose-code:py-0.5 prose-code:rounded prose-code:font-normal prose-code:text-[0.75rem]!",
    "prose-pre:bg-transparent prose-pre:p-0 prose-pre:m-0",
    "prose-li:text-[0.8125rem]",
    "prose-table:my-2 prose-th:border-border prose-td:border-border",
  ),
};

export const TextBlock = memo(function TextBlock({
  block,
  role,
  session,
  isStreaming,
}: TextBlockProps) {
  // UserBubble 中原有的 text 解析和路径识别功能被移除了，现在所有的渲染都交由 TextBlock 负责
  const className =
    role in typographyClasses ? typographyClasses[role] : typographyClasses["fallback"];
  // 相对路径的图片（markdown 里的 `![](charts/a.png)`）按会话 cwd 解析成项目文件 URL
  const { imageSource, imageSourceKey } = useChatImageSource(session);

  return (
    <div className="my-2">
      <StreamMarkdown
        className={className}
        isStreaming={isStreaming}
        forceBreaks={role === "user_message"}
        imageSource={imageSource}
        imageSourceKey={imageSourceKey}
      >
        {block.text}
      </StreamMarkdown>
    </div>
  );
});
