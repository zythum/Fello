import { useCallback, useEffect, useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { FileText, FileX, LoaderCircle } from "lucide-react";
import { request, subscribe, type BackendEvents } from "../../../backend";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { FileDetail } from "../../files/detail/file-detail";
import { DetailFrame } from "../../common/detail-frame";
import { FilePanel } from "../../files/panel/file-panel";
import { useDetailHistory } from "../../../lib/detail-history";

const CONVERSATION_FILE = ".fello-conversation.json";
const README_FILE = "readme.md";
/** Task metadata is managed by the backend; hide it to avoid accidental edits. */
const TASK_HIDDEN_PATHS = ["task.json"];

interface TaskProject {
  projectId: string;
  cwd: string;
}

function pickDefaultFile(files: string[]): string | null {
  return (
    files.find((file) => file.toLowerCase() === CONVERSATION_FILE) ??
    files.find((file) => file.toLowerCase() === README_FILE) ??
    null
  );
}

/** Two previews of the same file in a row are one history entry. */
const isSameFile = (a: string, b: string) => a === b;

/** Empty state shown in the detail column before a file is selected. */
function EmptyPreview({ hasFiles }: { hasFiles: boolean }) {
  const { t } = useTranslation();
  return (
    <div className="flex h-full flex-col">
      {/* 与 FileDetail(secondary) / FilePanel 的 header 对齐 */}
      <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-border px-3">
        <FileText className="size-3.5 text-muted-foreground" />
        <span className="text-xs font-medium text-muted-foreground">
          {t("fileDetail.preview", "Preview")}
        </span>
      </div>
      <div className="flex flex-1 flex-col items-center justify-center text-muted-foreground">
        <div className="mb-4 -mt-10 flex size-12 items-center justify-center rounded-full bg-muted">
          {hasFiles ? (
            <FileText className="size-6 text-muted-foreground/60" />
          ) : (
            <FileX className="size-6 text-muted-foreground/60" />
          )}
        </div>
        <p className="text-xs">
          {hasFiles
            ? t("automation.selectFileToPreview", "Select a file to preview")
            : t("automation.noFiles", "No files")}
        </p>
      </div>
    </div>
  );
}

/**
 * Task detail: the task output directory is exposed as a virtual project, so the
 * shared file panel / file detail work exactly like they do for real projects.
 */
export function Task() {
  const { scheduleId, taskId } = useParams<{ scheduleId: string; taskId: string }>();
  const [project, setProject] = useState<TaskProject | null>(null);
  const [hasFiles, setHasFiles] = useState(false);
  // Back/forward history of previewed files. Reset on every load (task switch or refresh).
  const fileHistory = useDetailHistory<string>(isSameFile);
  const { push: pushFile, close: resetFileHistory } = fileHistory;
  const selectedFile = fileHistory.current;
  const [loading, setLoading] = useState(true);
  const [refreshToken, setRefreshToken] = useState(0);
  const projectId = project?.projectId ?? null;
  // Stable FileSource: FileDetail is memoized and should not re-render just
  // because the task page created a fresh object literal.
  const fileSource = useMemo(
    () => (projectId ? { source: "project" as const, projectId } : null),
    [projectId],
  );

  const load = useCallback(async () => {
    if (!scheduleId || !taskId) return;
    try {
      const nextProject = await request.getTaskProject({ scheduleId, taskId });
      const entries = await request.readDir({
        projectId: nextProject.projectId,
        relativePath: "",
      });
      setProject(nextProject);
      // task.json is metadata, not a generated artifact; keep it out of the
      // default selection and the "no files" decision (it still shows in the tree).
      const generated = entries.filter((entry) => entry.name !== "task.json");
      setHasFiles(generated.length > 0);
      resetFileHistory();
      const defaultFile = pickDefaultFile(
        generated.filter((entry) => !entry.isFolder).map((entry) => entry.id),
      );
      // The default file is the starting point of the history, not a navigation step.
      if (defaultFile) pushFile(defaultFile);
    } catch {
      setProject(null);
      setHasFiles(false);
      resetFileHistory();
    } finally {
      setLoading(false);
    }
  }, [scheduleId, taskId, resetFileHistory, pushFile]);

  useEffect(() => {
    // eslint-disable-next-line react/set-state-in-effect
    void load();
  }, [load]);

  // 打开详情即视为已读；批量已读/未读由任务列表统一处理
  useEffect(() => {
    if (!scheduleId || !taskId) return;
    request.setTaskRead({ scheduleId, taskId, read: true }).catch(() => {});
  }, [scheduleId, taskId]);

  // Refresh once the task finishes: files may have been created/changed while it ran.
  useEffect(() => {
    if (!scheduleId || !taskId) return;
    const handler = (payload: BackendEvents["task-update"]) => {
      if (payload.scheduleId !== scheduleId || payload.task?.id !== taskId) return;
      if (payload.task.status === "running") return;
      void load();
      setRefreshToken((token) => token + 1);
    };
    subscribe.on("task-update", handler);
    return () => subscribe.off("task-update", handler);
  }, [scheduleId, taskId, load]);

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center">
        <LoaderCircle className="size-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!project || !scheduleId || !taskId) {
    return <EmptyPreview hasFiles={false} />;
  }

  return (
    <ResizablePanelGroup className="h-full">
      <ResizablePanel id="fileDetail" defaultSize={500} minSize={250}>
        {selectedFile ? (
          <DetailFrame compact={false} history={fileHistory}>
            <FileDetail
              source={fileSource}
              file={selectedFile}
              showAddToChat={false}
              // 自动化里这是二级标题：与右侧 FilePanel 的 header 齐平，且不参与窗口拖拽
              headerLevel="secondary"
            />
          </DetailFrame>
        ) : (
          <EmptyPreview hasFiles={hasFiles} />
        )}
      </ResizablePanel>
      <ResizableHandle className="bg-border/70" />
      <ResizablePanel
        id="filePanel"
        groupResizeBehavior="preserve-pixel-size"
        defaultSize={250}
        minSize={250}
        maxSize={400}
      >
        <FilePanel
          projectId={project.projectId}
          cwd={project.cwd}
          previewFileId={selectedFile}
          onPreviewFile={pushFile}
          refreshToken={refreshToken}
          persistOpenFolders={false}
          showAddToChat={false}
          hiddenPaths={TASK_HIDDEN_PATHS}
        />
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}
