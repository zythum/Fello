import { mkdir, writeFile } from "fs/promises";
import { basename, join } from "path";
import * as mimeTypes from "mime-types";

type McpContentPart = {
  type?: unknown;
  data?: unknown;
  mimeType?: unknown;
  resource?: { uri?: unknown; mimeType?: unknown; blob?: unknown };
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** The extension the registered mime type maps to, `bin` when it has none. */
function fileExtension(mimeType: unknown): string {
  const extension = typeof mimeType === "string" ? mimeTypes.extension(mimeType) : false;
  return extension || "bin";
}

type BinaryPayload = {
  kind: "image" | "audio" | "resource";
  base64: string;
  mimeType: unknown;
  /** What the note calls the part: the kind, plus the uri for a resource. */
  label: string;
};

/** The part's base64 payload, by the MCP content types that carry one. */
function binaryPayload(part: McpContentPart): BinaryPayload | null {
  if ((part.type === "image" || part.type === "audio") && typeof part.data === "string") {
    return { kind: part.type, base64: part.data, mimeType: part.mimeType, label: part.type };
  }
  if (part.type === "resource" && typeof part.resource?.blob === "string") {
    return {
      kind: "resource",
      base64: part.resource.blob,
      mimeType: part.resource.mimeType,
      label: `resource ${String(part.resource.uri ?? "")}`.trim(),
    };
  }
  return null;
}

/**
 * Writes a file that does not exist yet. If the name is taken it tries `-1`, `-2`, ... before
 * the extension, so an existing file is never overwritten. The `wx` flag makes the check and
 * the creation one step. Returns the path, or null when the file could not be written.
 */
async function writeNewFile(
  directory: string,
  baseName: string,
  extension: string,
  data: Buffer,
): Promise<string | null> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const path = join(directory, `${baseName}${attempt === 0 ? "" : `-${attempt}`}.${extension}`);
    try {
      await writeFile(path, data, { flag: "wx" });
      return path;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") return null;
    }
  }
  return null;
}

/**
 * Saves every image, audio and binary resource of an MCP tool result as a file in `directory`
 * (`mcp-<type>-<toolCallId>-<index>.<ext>`), and replaces it in the result with a text note that
 * gives the path. An existing file is never overwritten. The directory is a temp one that is
 * cleaned by age, so the model copies a file it wants to keep.
 *
 * The chat model API takes a tool result as text, so inline base64 is paid for as text: one
 * screenshot is over a million tokens, and it stays in the history and in every later request.
 * Each saved image is reported to `onImage` in content order, and the agents attach it to the
 * next model step, so the model usually sees it without asking. The saved file stays for a later
 * look: the model reads it again with an image tool.
 *
 * The parts are identified by the MCP content types, which carry base64 by definition, not by
 * looking at strings.
 */
export async function saveMcpMedia(
  output: unknown,
  options: {
    /** Where the files go. It is created when it does not exist. */
    directory: string;
    toolCallId: string;
    /** Called for each saved image, so the caller can show it to the model. */
    onImage?: (image: { name: string; path: string }) => void;
  },
): Promise<unknown> {
  const content = (output as { content?: unknown } | null)?.content;
  if (!Array.isArray(content)) return output;

  const callId = options.toolCallId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 40) || "call";
  let changed = false;
  let directoryReady: Promise<unknown> | null = null;
  // Slot per part, so the images are reported in content order, not in the order the writes end.
  const savedImages: Array<{ name: string; path: string } | undefined> = [];
  const next = await Promise.all(
    content.map(async (part: unknown, index) => {
      const payload = binaryPayload((part ?? {}) as McpContentPart);
      if (!payload || payload.base64.length === 0) return part;
      changed = true;
      // A failure here shows up as "could not be saved" when the write fails.
      directoryReady ??= mkdir(options.directory, { recursive: true }).catch(() => {});
      await directoryReady;
      const path = await writeNewFile(
        options.directory,
        `mcp-${payload.kind}-${callId}-${index}`,
        fileExtension(payload.mimeType),
        Buffer.from(payload.base64, "base64"),
      );
      if (path && payload.kind === "image") savedImages[index] = { name: basename(path), path };
      const size = formatBytes(Math.floor((payload.base64.length * 3) / 4));
      const type = typeof payload.mimeType === "string" ? ` ${payload.mimeType}` : "";
      return {
        type: "text",
        text: `[${payload.label}${type}, ${size}, ${path ? `saved to ${path}` : "could not be saved"}]`,
      };
    }),
  );
  for (const image of savedImages) {
    if (image) options.onImage?.(image);
  }
  return changed ? { ...(output as object), content: next } : output;
}
