import { DocxView } from "../../../common/docx-view";
import { LoadingState, ErrorState } from "../../../common/loading-state";
import type { FileSource } from "../../../../../shared/file-source";
import { useFile } from "../common/use-file";

interface DocxDetailProps {
  source: FileSource;
  file: string;
}

export function DocxDetail({ source, file }: DocxDetailProps) {
  const { arrayBuffer, loading, errorMsg, filePath } = useFile(source, file, {
    encoding: "base64",
  });

  if (loading) return <LoadingState />;
  if (errorMsg) return <ErrorState message={errorMsg} />;

  return (
    <div className="h-full">
      <DocxView data={arrayBuffer} filename={filePath} />
    </div>
  );
}
