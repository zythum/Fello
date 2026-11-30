import { useTranslation } from "react-i18next";
import { FileDetail } from "../../files/detail/file-detail";
import { TerminalDetail } from "./terminal/terminal-detail";
import { TokenUsageDetail } from "./token-usage/token-usage-detail";
import type { SessionInfo } from "../../../../shared/schema";
import type { FilePreviewTarget } from "../../../../shared/file-source";

export type DetailType = "file" | "terminal" | "token-usage";

interface DetailProps {
  compact: boolean;
  detailType: DetailType | null;
  projectId: string | null;
  fileTarget: FilePreviewTarget | null;
  terminalId: string | null;
  session: SessionInfo | null;
  onClose: () => void;
}

export function Detail({
  compact,
  detailType,
  projectId,
  fileTarget,
  terminalId,
  session,
  onClose,
}: DetailProps) {
  const { t } = useTranslation();

  if (!detailType) return null;

  return (
    <div className="flex flex-col h-full min-h-0 overflow-hidden bg-background">
      {detailType === "file" && fileTarget && (
        <FileDetail
          compact={compact}
          source={fileTarget}
          file={fileTarget.relativePath}
          onClose={onClose}
        />
      )}

      {detailType === "terminal" && projectId && terminalId && (
        <TerminalDetail
          compact={compact}
          key={terminalId}
          terminalId={terminalId}
          projectId={projectId}
          onClose={onClose}
        />
      )}

      {detailType === "token-usage" && session && (
        <TokenUsageDetail compact={compact} session={session} onClose={onClose} />
      )}

      {(!detailType ||
        (detailType === "file" && !fileTarget) ||
        (detailType === "terminal" && (!projectId || !terminalId)) ||
        (detailType === "token-usage" && !session)) && (
        <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
          <span>{t("detail.noContent", "No content")}</span>
        </div>
      )}
    </div>
  );
}
