import { DetailHeader } from "../../common/detail-frame";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Brain } from "lucide-react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { request } from "../../../backend";
import { StreamMarkdown } from "../../common/stream-markdown";
import { ErrorState, LoadingState } from "../../common/loading-state";

/** The assistant's long-term memory (memory.md), maintained by Dream. */
export function MemoryDetail({ assistantId }: { assistantId: string }) {
  const { t } = useTranslation();
  const [content, setContent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void request
      .readAssistantMemory({ assistantId })
      .then((result) => {
        if (active) setContent(result.content);
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : String(reason));
      });
    return () => {
      active = false;
    };
  }, [assistantId]);

  const hasContent = content !== null && content.trim().length > 0;

  return (
    <div className="flex flex-col w-full h-full min-w-0 relative overflow-hidden">
      <DetailHeader>
        <Brain className="size-4 shrink-0 text-violet-500/70 dark:text-violet-400/70" />
        <span className="min-w-0 truncate text-xs leading-tight text-foreground/60">
          {t("assistant.memory.title", "Memory")}
        </span>
      </DetailHeader>

      <div className="relative flex-1 min-h-0 overflow-hidden">
        {error ? (
          <ErrorState message={error} />
        ) : content === null ? (
          <LoadingState />
        ) : hasContent ? (
          <ScrollArea className="w-full h-full">
            <div className="prose prose-sm dark:prose-invert max-w-none p-6 min-h-full bg-background font-sans pb-20">
              <StreamMarkdown>{content}</StreamMarkdown>
            </div>
          </ScrollArea>
        ) : (
          <p className="mt-10 text-center text-sm text-muted-foreground">
            {t("assistant.memory.empty", "No memory yet")}
          </p>
        )}
      </div>
    </div>
  );
}
