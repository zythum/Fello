import { useTranslation } from "react-i18next";
import { FileDetail } from "../../files/detail/file-detail";
import { TerminalDetail } from "./terminal/terminal-detail";
import { TokenUsageDetail } from "./token-usage/token-usage-detail";
import { DetailFrame } from "../../common/detail-frame";
import type { DetailHistoryNav } from "../../../lib/detail-history";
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
  history: DetailHistoryNav;
}

export function Detail({
  compact,
  detailType,
  projectId,
  fileTarget,
  terminalId,
  session,
  onClose,
  history,
}: DetailProps) {
  const { t } = useTranslation();

  if (!detailType) return null;

  return (
    <DetailFrame compact={compact} onClose={onClose} history={history}>
      <div className="flex flex-col h-full min-h-0 overflow-hidden bg-background">
        {detailType === "file" && fileTarget && (
          <FileDetail source={fileTarget} file={fileTarget.relativePath} />
        )}

        {detailType === "terminal" && projectId && terminalId && (
          <TerminalDetail key={terminalId} terminalId={terminalId} projectId={projectId} />
        )}

        {detailType === "token-usage" && session && <TokenUsageDetail session={session} />}

        {(!detailType ||
          (detailType === "file" && !fileTarget) ||
          (detailType === "terminal" && (!projectId || !terminalId)) ||
          (detailType === "token-usage" && !session)) && (
          <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
            <span>{t("detail.noContent", "No content")}</span>
          </div>
        )}
      </div>
    </DetailFrame>
  );
}
