import { XlsxView } from "../../../common/xlsx-view";
import { LoadingState, ErrorState } from "../../../common/loading-state";
import type { FileSource } from "../../../../../shared/file-source";
import { useFile } from "../common/use-file";

interface XlsxDetailProps {
  source: FileSource;
  file: string;
}

export function XlsxDetail({ source, file }: XlsxDetailProps) {
  const { arrayBuffer, loading, errorMsg, filePath } = useFile(source, file, {
    encoding: "base64",
  });

  if (loading) return <LoadingState />;
  if (errorMsg) return <ErrorState message={errorMsg} />;

  return (
    <div className="h-full">
      <XlsxView data={arrayBuffer} filename={filePath} />
    </div>
  );
}
