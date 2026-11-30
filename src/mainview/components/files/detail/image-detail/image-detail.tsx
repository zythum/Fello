import { useMemo } from "react";
import { LoadingState, ErrorState } from "../../../common/loading-state";
import type { FileSource } from "../../../../../shared/file-source";
import { useFile } from "../common/use-file";
import { ImageView } from "@/components/common/image-view";

interface ImageDetailProps {
  source: FileSource;
  file: string;
}

function mimeTypeFromPath(filePath: string): string {
  const ext = filePath.split(".").pop()?.toLowerCase() || "";
  if (ext === "svg") return "image/svg+xml";
  if (ext === "jpg") return "image/jpeg";
  return `image/${ext || "png"}`;
}

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function ImageDetail({ source, file }: ImageDetailProps) {
  const { arrayBuffer, loading, errorMsg, filePath } = useFile(source, file, {
    encoding: "base64",
  });

  const src = useMemo(() => {
    if (arrayBuffer.byteLength === 0) return "";
    return `data:${mimeTypeFromPath(filePath)};base64,${toBase64(arrayBuffer)}`;
  }, [arrayBuffer, filePath]);

  if (loading) return <LoadingState />;
  if (errorMsg) return <ErrorState message={errorMsg} />;

  return <ImageView src={src} alt={filePath} />;
}
