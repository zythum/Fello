import { stat } from "fs/promises";
import { fileURLToPath } from "url";
import { tool } from "ai";
import {
  FILE_OUTLINE_TOOL_DESCRIPTION,
  GLOB_TOOL_DESCRIPTION,
  GREP_TOOL_DESCRIPTION,
  formatGlobResult,
  formatGrepResult,
  fileOutlineRequestSchema,
  globRequestSchema,
  grepRequestSchema,
  type FileOutlineRequest,
  type FileOutlineRespond,
  type GlobRequest,
  type GlobRespond,
  type GrepRequest,
  type GrepRespond,
} from "../shared/zod/mcp-search-schema";
import { resolveUserPath } from "../shared/node/path-utils";
import { formatPurposeTitle } from "../shared/node/tool-title";
import { truncateToByteBudget } from "./output-limits";
import { runWithToolUpdates, type ToolUpdateSender } from "./tool-updates";

type WithProjectDir<T> = T & { projectDir: string };

export type GrepFn = (options: WithProjectDir<GrepRequest>) => Promise<GrepRespond>;
export type GlobFn = (options: WithProjectDir<GlobRequest>) => Promise<GlobRespond>;
export type FileOutlineFn = (
  options: WithProjectDir<FileOutlineRequest>,
) => Promise<FileOutlineRespond>;

/** The search functions the host injects. Same implementation the session's search MCP uses. */
export type SearchFns = {
  grep: GrepFn;
  glob: GlobFn;
  fileOutline: FileOutlineFn;
};

export type SearchToolDeps = SearchFns & {
  workspace: string;
  sendUpdate: ToolUpdateSender;
};

/** The shared schemas also accept file:// URIs, which the workspace resolver does not know. */
function resolveSearchPath(input: string, workspace: string): string {
  return input.startsWith("file://") ? fileURLToPath(input) : resolveUserPath(input, workspace);
}

/** Keeps one call from flooding the context when the model leaves the limits unset. */
const DEFAULT_GREP_MAX_RESULTS = 100;
const DEFAULT_GLOB_LIMIT = 200;
const MAX_RESULTS_CAP = 500;

/**
 * grep, glob and file_outline, with the same schemas, descriptions and result text as the
 * session's search MCP server (`src/shared/zod/mcp-search-schema.ts`). Only the host-specific
 * parts differ: paths resolve against the assistant workspace, and the limits above apply.
 */
export function createSearchTools({
  workspace,
  sendUpdate,
  grep,
  glob,
  fileOutline,
}: SearchToolDeps) {
  return {
    grep: tool({
      description: GREP_TOOL_DESCRIPTION,
      inputSchema: grepRequestSchema,
      execute: async (input, { toolCallId }) => {
        return runWithToolUpdates(
          sendUpdate,
          {
            toolCallId,
            title: formatPurposeTitle("Search", input.purpose, `Search ${input.pattern}`),
            kind: "read",
            rawInput: input,
          },
          async () => {
            const target = resolveSearchPath(input.path, workspace);
            const exists = await stat(target).then(
              () => true,
              () => false,
            );
            if (!exists) throw new Error(`No such file or directory: ${target}`);
            const result = await grep({
              ...input,
              projectDir: workspace,
              path: target,
              maxResults: Math.min(input.maxResults ?? DEFAULT_GREP_MAX_RESULTS, MAX_RESULTS_CAP),
            });
            // ripgrep's -m limits matches per file, not the total, so bound the whole output.
            return truncateToByteBudget(
              formatGrepResult(result),
              "Narrow the search with path, glob or a more specific pattern.",
            );
          },
        );
      },
    }),

    glob: tool({
      description: GLOB_TOOL_DESCRIPTION,
      inputSchema: globRequestSchema,
      execute: async (input, { toolCallId }) => {
        return runWithToolUpdates(
          sendUpdate,
          {
            toolCallId,
            title: formatPurposeTitle("Find", input.purpose, `Find ${input.pattern}`),
            kind: "read",
            rawInput: input,
          },
          async () => {
            const root = resolveSearchPath(input.path ?? ".", workspace);
            const result = await glob({
              ...input,
              projectDir: workspace,
              path: root,
              limit: Math.min(input.limit ?? DEFAULT_GLOB_LIMIT, MAX_RESULTS_CAP),
            });
            return truncateToByteBudget(formatGlobResult(result));
          },
        );
      },
    }),

    file_outline: tool({
      description: FILE_OUTLINE_TOOL_DESCRIPTION,
      inputSchema: fileOutlineRequestSchema,
      execute: async (input, { toolCallId }) =>
        runWithToolUpdates(
          sendUpdate,
          { toolCallId, title: `Outline ${input.path}`, kind: "read", rawInput: input },
          async () => {
            const target = resolveSearchPath(input.path, workspace);
            const info = await stat(target);
            if (!info.isFile()) throw new Error(`Not a file: ${target}`);
            const { outline } = await fileOutline({ projectDir: workspace, path: target });
            return truncateToByteBudget(outline);
          },
        ),
    }),
  };
}
