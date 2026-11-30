import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { FolderOpen, Code } from "lucide-react";
import { useAppStore } from "../../../../store";
import { isWebUI } from "../../../../backend";
import { EDITOR_LABELS } from "../../../../../shared/constants";
import { electron } from "../../../../electron";
import type { FileSource } from "../../../../../shared/file-source";
import { getFileAbsolutePath } from "../../../../lib/file-actions";
import { parseFileReference } from "../../../common/file-reference";

interface FallbackDetailProps {
  source: FileSource;
  file: string;
}

export function FallbackDetail({ source, file }: FallbackDetailProps) {
  const { t } = useTranslation();
  const filePath = parseFileReference(file).path;

  const handleRevealInFinder = useCallback(async () => {
    const absPath = await getFileAbsolutePath(source, filePath);
    electron.revealInFinder(absPath);
  }, [source, filePath]);

  const handleOpenInEditor = useCallback(async () => {
    if (isWebUI) return;
    const absPath = await getFileAbsolutePath(source, filePath);
    const editorName = useAppStore.getState().editor.name;
    electron.openInEditor(absPath, editorName);
  }, [source, filePath]);

  return (
    <div className="flex flex-col items-center justify-center gap-3 mt-10">
      <span className="text-sm text-muted-foreground">
        {t("fileDetail.fileFormatNotSupported")}
      </span>
      {!isWebUI && (
        <button
          type="button"
          onClick={handleRevealInFinder}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-md border border-border hover:bg-muted transition-colors"
        >
          <FolderOpen className="size-3.5" />
          {t("filePanel.revealInFinder")}
        </button>
      )}
      {!isWebUI && (
        <button
          type="button"
          onClick={handleOpenInEditor}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-md border border-border hover:bg-muted transition-colors"
        >
          <Code className="size-3.5" />
          {t("filePanel.openInEditor", {
            editor: EDITOR_LABELS[useAppStore.getState().editor.name] ?? "Editor",
          })}
        </button>
      )}
    </div>
  );
}
