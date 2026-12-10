import { isAbsolute, resolve } from "path";
import { tool, type ToolSet } from "ai";
import { z } from "zod";
import type { ToolCall, ToolCallUpdate } from "@agentclientprotocol/sdk";
import { AgentClientProxy, TerminalHandle } from "./agent-client-proxy";
import { ensureToolPermission, type ToolPermissionMemory } from "./permission";
import { toEnvVariables } from "./utils";
import {
  POWERSHELL_OUTPUT_TRUNCATED_NOTICE,
  POWERSHELL_SCRIPT_MAX_CHARS,
  POWERSHELL_SYNTAX_NOTE,
  buildPowerShellArgs,
  isPowerShellToolAvailable,
} from "../shared/node/powershell-script";
import {
  SHELL_TIMEOUT_MAX_SECONDS,
  cwdProblem,
  shellCommandSchema,
  shellLaunchDescription,
  shellTimeoutMs,
} from "../shared/node/shell-launch";
import {
  formatPowerShellScriptTitle,
  formatPowerShellTitle,
  formatShellCommandTitle,
  formatShellTitle,
} from "../shared/node/shell-title";
import { formatPurposeTitle } from "../shared/node/tool-title";
import { filePurposeSchema, shellPurposeSchema } from "../shared/zod/tool-purpose-schema";
import { PLAN_TOOL_DESCRIPTION, planToolInputSchema, toPlanUpdate } from "../shared/node/plan-tool";

export type ACPAgentTerminalMap = Map<string, TerminalHandle>;
export type ACPSessionTools = {
  terminals: ACPAgentTerminalMap;
  tools: ToolSet;
};

export type CreateACPClientToolsParams = {
  cwd: string;
  sessionId: string;
  getConnection: () => AgentClientProxy | null;
  permissionMemory?: ToolPermissionMemory;
};

/**
 * Shell 输出预算（字节）：既是 ACP 终端缓冲区 outputByteLimit 的默认值，也是返回给模型的
 * 文本上限。两侧都按同一条规则裁剪——超出预算只保留尾部、丢弃头部，因此模型侧只有一套
 * 截断逻辑，不再有「保留首尾」这种第二套实现。
 */
const SHELL_OUTPUT_BYTE_LIMIT = 30 * 1024;

const SHELL_OUTPUT_TRUNCATED_NOTICE =
  "[Shell output: earlier output exceeded the output limit and was dropped, only the tail is shown. Narrow the command (e.g. add flags like -n or --no-pager, or filter its output) to see the part you need.]\n";

/**
 * 按字节预算保留尾部（与终端缓冲区裁剪方式一致，仅作用于返回给模型的文本）。
 * 切点若落在多字节字符中间，则跳到下一个字符边界，避免结果以替换字符开头。
 */
function keepTailWithinByteLimit(
  text: string,
  byteLimit: number,
): { text: string; trimmed: boolean } {
  const encoded = new TextEncoder().encode(text);
  if (encoded.length <= byteLimit) return { text, trimmed: false };

  let start = encoded.length - byteLimit;
  // 0b10xxxxxx 是 UTF-8 续字节，说明切点在字符中间，继续后移直到字符边界
  while (start < encoded.length && (encoded[start] & 0xc0) === 0x80) start += 1;

  return {
    text: new TextDecoder().decode(encoded.subarray(start)),
    trimmed: true,
  };
}

/**
 * Shell 工具返回给模型的最小形态：只有输出文本，非零退出/被信号杀死/超时等
 * 状态以一行短标记追加在末尾。
 *
 * 不返回结构化对象（terminalId / exitStatus / truncated 等）：这些字段对模型
 * 没有价值，但会随每次工具调用写进 responseMessages 历史，并在后续每一轮请求里
 * 反复计入输入 token。终端面板所需的 terminalId 由 tool_call_update 的
 * terminal content block 单独传递，不依赖这里的返回值。
 */
function formatShellResultForModel(params: {
  output: string;
  exitStatus: { exitCode?: number | null; signal?: string | null } | null;
  timedOut: boolean;
}): string {
  const notes: string[] = [];
  if (params.timedOut) notes.push("timed out and was killed");
  const exitCode = params.exitStatus?.exitCode ?? null;
  if (exitCode != null && exitCode !== 0) notes.push(`exited with code ${exitCode}`);
  const signal = params.exitStatus?.signal ?? null;
  if (signal) notes.push(`killed by signal ${signal}`);

  // NUL bytes come from binary output and would end up in the chat and in the saved text.
  const output = params.output.replaceAll("\0", "");
  if (notes.length === 0) return output;
  const status = `[command ${notes.join("; ")}]`;
  return output === "" ? status : `${output}\n${status}`;
}

/** One command started in an ACP terminal, shared by the Shell and PowerShell tools. */
type TerminalCommandRun = {
  toolCallId: string;
  /** Title of the tool call in the chat. */
  title: string;
  /** Title of the approval request. It names the real command, never model-written text. */
  permissionTitle: string;
  rawInput: unknown;
  command: string;
  /** A function builds the arguments inside the tool call, so an error shows up as a failure. */
  args?: string[] | (() => string[]);
  cwd?: string;
  env?: Record<string, string>;
  outputByteLimit?: number;
  timeoutSeconds?: number;
  /** Prepended to the output returned to the model when its head was dropped. */
  truncatedNotice: string;
};

/**
 * What the model reads about the Shell tool: how the command is started, when to use other tools,
 * and the limits, so the model does not have to find them out by failing.
 */
export function shellToolDescription(platform: NodeJS.Platform = process.platform): string {
  return `Run a terminal command and return its output and exit status. ${shellLaunchDescription(platform)}
Prefer the dedicated tools: ReadFile / EditFile / WriteFile for files, and the Search MCP's grep / glob / file_outline to search and inspect code. Use Shell for what they cannot do, such as listing directories, git, build tools, package managers and test runners.
Avoid destructive commands and prefer deterministic, non-interactive ones: stdin is closed, so a prompt gets no answer.
Every call is a new process, so cd and environment changes do not carry over: pass \`cwd\` instead of cd. Shell profiles and aliases are not loaded.
Each command may need the user's approval. If it is rejected, do not run it again unchanged: change the approach or ask the user.
You can send several independent Shell calls in the same step; run dependent commands one after another, or chain them in one command.
Without \`timeoutSeconds\` the call waits until the command exits, so set it for anything that might hang, and do not start servers or watchers.
Stdout and stderr are merged in the order they arrive, which can differ from the order they were written. A non-zero exit, a timeout or a signal is added as a \`[command ...]\` line. Output returned to you is limited to 30720 bytes, plus a short notice or status line: beyond that only the tail is kept (the terminal buffer uses the same rule). The user still sees the full output in the terminal panel. Narrow large output with flags such as -n or --no-pager, or by filtering it.`;
}

export function createACPClientTools(params: CreateACPClientToolsParams): ACPSessionTools {
  const terminals: ACPAgentTerminalMap = new Map();
  const runTerminalCommand = async ({
    toolCallId,
    title,
    permissionTitle,
    rawInput,
    command,
    args,
    cwd,
    env,
    outputByteLimit,
    timeoutSeconds,
    truncatedNotice,
  }: TerminalCommandRun): Promise<string> => {
    const connection = params.getConnection();
    if (!connection) {
      throw new Error("ACP connection is not available.");
    }
    const toolCall: ToolCall = {
      toolCallId,
      title,
      kind: "execute",
      status: "in_progress",
      rawInput,
    };
    await connection.sessionUpdate({
      sessionId: params.sessionId,
      update: {
        sessionUpdate: "tool_call",
        ...toolCall,
      },
    });

    try {
      // Built here so a script that is rejected shows up as a failed tool call.
      const resolvedArgs = typeof args === "function" ? args() : args;
      // Checked before asking the user to approve a command that could not run. A relative path
      // would be resolved against the app's directory, not the session's.
      if (cwd !== undefined) {
        if (!isAbsolute(cwd)) throw new Error(`cwd must be an absolute path: ${cwd}`);
        const problem = cwdProblem(cwd);
        if (problem) throw new Error(problem);
      }
      await ensureToolPermission(
        connection,
        params.sessionId,
        { ...toolCall, title: permissionTitle },
        params.permissionMemory,
      );

      const timeoutMs = timeoutSeconds ? shellTimeoutMs(timeoutSeconds) : null;
      const terminal = await connection.createTerminal({
        sessionId: params.sessionId,
        command,
        args: resolvedArgs,
        cwd: cwd ?? null,
        env: toEnvVariables(env),
        // 未指定时用统一预算，避免 ACP 侧落回 agent-bridge 的 1MB 默认值
        outputByteLimit: outputByteLimit ?? SHELL_OUTPUT_BYTE_LIMIT,
      });
      terminals.set(terminal.id, terminal);

      const toolCallStartUpdate: ToolCallUpdate = {
        toolCallId,
        status: "in_progress",
        content: [...(toolCall.content ?? []), { type: "terminal", terminalId: terminal.id }],
      };
      await connection.sessionUpdate({
        sessionId: params.sessionId,
        update: {
          sessionUpdate: "tool_call_update",
          ...toolCallStartUpdate,
        },
      });

      let timedOut = false;
      let output: {
        output: string;
        truncated: boolean;
        exitStatus?: { exitCode?: number | null; signal?: string | null } | null;
      } | null = null;
      try {
        const waitPromise = terminal.waitForExit();
        if (timeoutMs) {
          const timeoutPromise = new Promise<null>((resolve) => {
            setTimeout(() => resolve(null), timeoutMs);
          });
          const waitResult = await Promise.race([waitPromise, timeoutPromise]);
          if (waitResult === null) {
            timedOut = true;
            await terminal.kill();
          }
        } else {
          await waitPromise;
        }
      } finally {
        output = await terminal.currentOutput();
        await terminal.release();
        terminals.delete(terminal.id);
      }

      const finalOutput = output ?? { output: "", truncated: false, exitStatus: null };
      const exitStatus = finalOutput.exitStatus ?? null;
      // rawOutput 保持终端原始输出（协议/UI/调试用），截断与状态提示只作用于返回给模型的文本。
      const sessionOutput = {
        terminalId: terminal.id,
        output: finalOutput.output,
        truncated: finalOutput.truncated,
        exitStatus,
        timedOut,
      };
      await connection.sessionUpdate({
        sessionId: params.sessionId,
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId,
          status: "completed",
          rawOutput: sessionOutput,
          content: toolCallStartUpdate.content,
        },
      });
      // ACP 侧已按 outputByteLimit 丢弃开头；调用方给了更大预算时，用同一条规则兜底。
      const keptOutput = keepTailWithinByteLimit(finalOutput.output, SHELL_OUTPUT_BYTE_LIMIT);
      const headDropped = finalOutput.truncated || keptOutput.trimmed;
      return formatShellResultForModel({
        output: headDropped ? truncatedNotice + keptOutput.text : keptOutput.text,
        exitStatus,
        timedOut,
      });
    } catch (error) {
      const errorText = error instanceof Error ? error.message : String(error);
      await connection.sessionUpdate({
        sessionId: params.sessionId,
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId,
          status: "failed",
          rawOutput: { error: errorText },
          content: [
            {
              type: "content",
              content: {
                type: "text",
                text: errorText,
              },
            },
          ],
        },
      });
      throw error;
    }
  };
  const tools: ToolSet = {
    ReadFile: tool({
      description: `Read a text file from the local filesystem.
NOTE: Files larger than 100KB cannot be read fully without setting force=true.
Always prefer using line/limit to read specific sections, or use the Search MCP's file_outline tool first.`,
      inputSchema: z.object({
        path: z.string().describe("File path to read."),
        line: z.number().int().positive().optional().describe("1-based start line."),
        limit: z.number().int().positive().optional().describe("Max number of lines to read."),
        cwd: z.string().optional().describe("Absolute working directory."),
        force: z
          .boolean()
          .optional()
          .describe(
            "Bypass the 100KB size limit. Only use when you absolutely need the full file content.",
          ),
        purpose: filePurposeSchema,
      }),
      execute: async ({ path, line, limit, cwd, force, purpose }, { toolCallId }) => {
        const connection = params.getConnection();
        if (!connection) {
          throw new Error("ACP connection is not available.");
        }

        const filename = resolve(cwd ?? params.cwd, path);
        let title = `ReadFile ${filename}`;
        if (line || limit) {
          title += `:${line ?? 0}`;
          if (limit) {
            title += `:${(line ?? 0) + limit}`;
          }
        }
        const toolCall: ToolCall = {
          toolCallId,
          title: formatPurposeTitle("ReadFile", purpose, title),
          kind: "read",
          status: "in_progress",
          locations: [
            {
              path: filename,
              line: line,
            },
          ],
          rawInput: { filename, line, limit, force, purpose },
        };
        await connection.sessionUpdate({
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "tool_call",
            ...toolCall,
          },
        });

        try {
          const MAX_SIZE_BYTES = 100 * 1024; // 100KB
          const LIMIT_SIZE_BYTES = 300 * 1024; // 300KB

          // For targeted reads (line/limit specified), always allow
          const isFullFileRead = !line && !limit;

          let output = await connection.readTextFile({
            sessionId: params.sessionId,
            path: filename,
            line,
            limit,
          });

          if (output.content) {
            const byteSize = new TextEncoder().encode(output.content).length;
            if (byteSize > LIMIT_SIZE_BYTES) {
              const sizeKB = (byteSize / 1024).toFixed(2);
              throw new Error(
                `This file is ${sizeKB}kB, over 300 kB limit. Please do not read it directly.`,
              );
            }

            // Check size limit on full-file reads
            if (isFullFileRead && !force) {
              // Use TextEncoder for accurate byte count (handles UTF-8 multi-byte chars)
              if (byteSize > MAX_SIZE_BYTES) {
                const sizeKB = (byteSize / 1024).toFixed(2);
                throw new Error(
                  `File is ${sizeKB}KB (limit: 100KB). Use file_outline (Search MCP) first to see file structure, then ReadFile with line/limit to read specific sections. ` +
                    `If you genuinely need the full content, set force=true.`,
                );
              }
            }
          }

          const toolCallCompleteUpdate: ToolCallUpdate = {
            toolCallId,
            status: "completed",
            rawOutput: output,
          };
          await connection.sessionUpdate({
            sessionId: params.sessionId,
            update: {
              sessionUpdate: "tool_call_update",
              ...toolCallCompleteUpdate,
            },
          });
          // A range past the end of the file comes back empty; say so instead of returning "".
          if (output.content === "" && (line || limit)) return "(no lines in the requested range)";
          return output.content;
        } catch (error) {
          const errorText = error instanceof Error ? error.message : String(error);
          const toolCallErrorUpdate: ToolCallUpdate = {
            toolCallId,
            status: "failed",
            rawOutput: { error: errorText },
            content: [
              {
                type: "content",
                content: {
                  type: "text",
                  text: errorText,
                },
              },
            ],
          };
          await connection.sessionUpdate({
            sessionId: params.sessionId,
            update: {
              sessionUpdate: "tool_call_update",
              ...toolCallErrorUpdate,
            },
          });
          throw error;
        }
      },
    }),
    WriteFile: tool({
      description: `Write text content to a file on the local filesystem.`,
      inputSchema: z.object({
        path: z.string().describe("File path to write."),
        content: z.string().describe("UTF-8 text content."),
        cwd: z.string().optional().describe("Absolute working directory."),
        purpose: filePurposeSchema,
      }),
      execute: async ({ cwd, path, content, purpose }, { toolCallId }) => {
        const connection = params.getConnection();
        if (!connection) {
          throw new Error("ACP connection is not available.");
        }

        const filename = resolve(cwd ?? params.cwd, path);
        const title = `WriteFile ${filename}`;
        const toolCall: ToolCall = {
          toolCallId,
          title: formatPurposeTitle("WriteFile", purpose, title),
          kind: "edit",
          status: "in_progress",
          locations: [{ path: filename }],
          rawInput: { ok: true },
        };
        await connection.sessionUpdate({
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "tool_call",
            ...toolCall,
          },
        });

        try {
          await ensureToolPermission(
            connection,
            params.sessionId,
            { ...toolCall, title },
            params.permissionMemory,
          );
          await connection.writeTextFile({
            sessionId: params.sessionId,
            path: filename,
            content,
          });
          const output = { ok: true };
          const toolCallCompleteUpdate: ToolCallUpdate = {
            toolCallId,
            status: "completed",
            rawOutput: output,
          };
          await connection.sessionUpdate({
            sessionId: params.sessionId,
            update: {
              sessionUpdate: "tool_call_update",
              ...toolCallCompleteUpdate,
            },
          });
          return output;
        } catch (error) {
          const errorText = error instanceof Error ? error.message : String(error);
          const toolCallUpdate: ToolCallUpdate = {
            toolCallId,
            status: "failed",
            rawOutput: { error: errorText },
            content: [
              {
                type: "content",
                content: {
                  type: "text",
                  text: errorText,
                },
              },
            ],
          };
          await connection.sessionUpdate({
            sessionId: params.sessionId,
            update: {
              sessionUpdate: "tool_call_update",
              ...toolCallUpdate,
            },
          });
          throw error;
        }
      },
    }),
    EditFile: tool({
      description: `Edit a text file by replacing existing text with new text (StrReplace style).
Use exact string matching for oldText and set replaceAll=true when needed.`,
      inputSchema: z.object({
        path: z.string().describe("File path to edit."),
        oldText: z.string().describe("Exact text to find in file."),
        newText: z.string().describe("Replacement text."),
        replaceAll: z.boolean().optional().describe("Replace all matches. Defaults to false."),
        cwd: z.string().optional().describe("Absolute working directory."),
        purpose: filePurposeSchema,
      }),
      execute: async ({ cwd, path, oldText, newText, replaceAll, purpose }, { toolCallId }) => {
        const connection = params.getConnection();
        if (!connection) {
          throw new Error("ACP connection is not available.");
        }

        const filename = resolve(cwd ?? params.cwd, path);
        const title = `EditFile ${filename}`;
        const toolCall: ToolCall = {
          toolCallId,
          title: formatPurposeTitle("EditFile", purpose, title),
          kind: "edit",
          status: "in_progress",
          locations: [{ path: filename }],
          rawInput: { filename, oldText, newText, replaceAll: replaceAll ?? false, purpose },
        };
        await connection.sessionUpdate({
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "tool_call",
            ...toolCall,
          },
        });

        try {
          await ensureToolPermission(
            connection,
            params.sessionId,
            { ...toolCall, title },
            params.permissionMemory,
          );

          if (oldText.length === 0) {
            throw new Error("oldText must not be empty.");
          }

          // The client edits the file in one step (shared with fs_edit), instead of this tool
          // reading, matching and writing it back through two separate requests.
          const edit = await connection.editTextFile({
            path: filename,
            oldText,
            newText,
            replaceAll,
          });
          if (!edit.ok) {
            if (edit.reason === "not_found") throw new Error("oldText was not found in the file.");
            throw new Error(
              "oldText matched multiple locations. Provide a more specific oldText or set replaceAll=true.",
            );
          }

          const output = { ok: true, matches: edit.matches, replacedAll: edit.replacedAll };
          const toolCallCompleteUpdate: ToolCallUpdate = {
            toolCallId,
            status: "completed",
            rawOutput: output,
            content: [
              {
                type: "diff",
                path: filename,
                oldText: edit.previous,
                newText: edit.updated,
              },
            ],
          };
          await connection.sessionUpdate({
            sessionId: params.sessionId,
            update: {
              sessionUpdate: "tool_call_update",
              ...toolCallCompleteUpdate,
            },
          });
          return output;
        } catch (error) {
          const errorText = error instanceof Error ? error.message : String(error);
          const toolCallUpdate: ToolCallUpdate = {
            toolCallId,
            status: "failed",
            rawOutput: { error: errorText },
            content: [
              {
                type: "content",
                content: {
                  type: "text",
                  text: errorText,
                },
              },
            ],
          };
          await connection.sessionUpdate({
            sessionId: params.sessionId,
            update: {
              sessionUpdate: "tool_call_update",
              ...toolCallUpdate,
            },
          });
          throw error;
        }
      },
    }),
    Shell: tool({
      description: shellToolDescription(),
      inputSchema: z.strictObject({
        command: shellCommandSchema,
        cwd: z
          .string()
          .optional()
          .describe("Absolute working directory. Defaults to the session's working directory."),
        env: z.record(z.string(), z.string()).optional().describe("Environment variables map."),
        outputByteLimit: z
          .number()
          .int()
          .positive()
          .optional()
          .describe(
            "Terminal buffer retention limit in bytes. Defaults to 30720, which is also the limit on the output returned to you.",
          ),
        timeoutSeconds: z
          .number()
          .min(1)
          .max(SHELL_TIMEOUT_MAX_SECONDS)
          .optional()
          .describe(
            "Timeout in seconds, 1 to 86400, before killing the command. Omit it to wait until the command exits.",
          ),
        purpose: shellPurposeSchema,
      }),
      execute: ({ command, cwd, env, outputByteLimit, timeoutSeconds, purpose }, { toolCallId }) =>
        runTerminalCommand({
          toolCallId,
          title: formatShellTitle({ command, purpose }),
          // The purpose is written by the model, so the approval request names the real command.
          permissionTitle: formatShellCommandTitle(command),
          rawInput: { command, cwd, env, outputByteLimit, timeoutSeconds, purpose },
          command,
          cwd,
          env,
          outputByteLimit,
          timeoutSeconds,
          truncatedNotice: SHELL_OUTPUT_TRUNCATED_NOTICE,
        }),
    }),
    ...(isPowerShellToolAvailable()
      ? {
          PowerShell: tool({
            description: `Run a PowerShell script (Windows PowerShell 5.1) and return output/exit status. On Windows, use it instead of Shell for PowerShell syntax: scripts, pipelines and variables.
Prefer dedicated tools first: ReadFile / EditFile / WriteFile for files, and the Search MCP's grep / glob / file_outline to search. Use PowerShell as fallback when those tools cannot complete the task.
${POWERSHELL_SYNTAX_NOTE} Every call is a fresh process, so cd, variables and environment changes do not carry over to the next call.
Stdout and stderr are merged in the order they arrive, which can differ from the order they were written, and decoded with the system code page, so characters outside it can show as '?'. Output returned to you is limited to 30720 bytes, plus a short notice or status line: beyond that only the tail is kept. The user still sees the full output in the terminal panel. When output may be large, narrow it in the script itself.
The exit status is that of the last native command that ran, or 1 if the last statement failed.
Avoid destructive commands and prefer deterministic, non-interactive ones: stdin is closed, so a prompt gets no answer. Do not start servers or watchers, and set timeoutSeconds when a command may not exit.
The script can be at most ${POWERSHELL_SCRIPT_MAX_CHARS} characters.`,
            inputSchema: z.strictObject({
              script: z.string().describe("PowerShell script to run."),
              cwd: z.string().optional().describe("Absolute working directory."),
              timeoutSeconds: z
                .number()
                .min(1)
                .max(SHELL_TIMEOUT_MAX_SECONDS)
                .optional()
                .describe("Timeout in seconds, 1 to 86400, before killing the script."),
              purpose: shellPurposeSchema,
            }),
            execute: ({ script, cwd, timeoutSeconds, purpose }, { toolCallId }) =>
              runTerminalCommand({
                toolCallId,
                title: formatPowerShellTitle({ script, purpose }),
                // The purpose is written by the model, so the approval request names the script.
                permissionTitle: formatPowerShellScriptTitle(script),
                rawInput: { script, cwd, timeoutSeconds, purpose },
                command: "powershell.exe",
                args: () => buildPowerShellArgs(script),
                cwd,
                timeoutSeconds,
                truncatedNotice: POWERSHELL_OUTPUT_TRUNCATED_NOTICE,
              }),
          }),
        }
      : {}),
    Plan: tool({
      description: PLAN_TOOL_DESCRIPTION,
      inputSchema: planToolInputSchema,
      execute: async ({ entries }) => {
        const connection = params.getConnection();
        if (!connection) {
          throw new Error("ACP connection is not available.");
        }

        // Send the plan update directly
        await connection.sessionUpdate({
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "plan",
            ...toPlanUpdate(entries),
          },
        });

        return { success: true, entriesCount: entries.length };
      },
    }),
  };
  return {
    terminals,
    tools,
  };
}

export async function closeACPClientTools(session: ACPSessionTools): Promise<void> {
  const releases: Promise<void>[] = [];
  for (const [terminalId, terminal] of session.terminals.entries()) {
    releases.push(
      terminal
        .release()
        .then(() => {})
        .catch(() => {}),
    );
    session.terminals.delete(terminalId);
  }
  await Promise.all(releases);
}
