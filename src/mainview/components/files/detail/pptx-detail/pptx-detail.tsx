import { PptxView } from "../../../common/pptx-view";
import { LoadingState, ErrorState } from "../../../common/loading-state";
import type { FileSource } from "../../../../../shared/file-source";
import { useFile } from "../common/use-file";

interface PptxDetailProps {
  source: FileSource;
  file: string;
}

export function PptxDetail({ source, file }: PptxDetailProps) {
  const { arrayBuffer, loading, errorMsg, filePath } = useFile(source, file, {
    encoding: "base64",
  });

  if (loading) return <LoadingState />;
  if (errorMsg) return <ErrorState message={errorMsg} />;

  return (
    <div className="h-full">
      <PptxView data={arrayBuffer} filename={filePath} />
    </div>
  );
}
