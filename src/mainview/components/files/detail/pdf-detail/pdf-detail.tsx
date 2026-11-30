import { PdfView } from "../../../common/pdf-view";
import { LoadingState, ErrorState } from "../../../common/loading-state";
import type { FileSource } from "../../../../../shared/file-source";
import { useFile } from "../common/use-file";

interface PdfDetailProps {
  source: FileSource;
  file: string;
}

export function PdfDetail({ source, file }: PdfDetailProps) {
  const { arrayBuffer, loading, errorMsg, filePath } = useFile(source, file, {
    encoding: "base64",
  });

  if (loading) return <LoadingState />;
  if (errorMsg) return <ErrorState message={errorMsg} />;

  return (
    <div className="h-full">
      <PdfView data={arrayBuffer} filename={filePath} />
    </div>
  );
}
