import { randomUUID } from "crypto";
import { streamText, isStepCount, type ToolSet } from "ai";
import { tool } from "ai";
import { z } from "zod";
import type { StateUpdate } from "@agentclientprotocol/sdk";
import type { AgentClientProxy } from "./agent-client-proxy";
import type { ApiLanguageModel } from "./api-language-model";
import { subagentStateFromStatus } from "../shared/subagent";
import { createACPClientTools, closeACPClientTools } from "./acp-client-tools";
import { createImageTools } from "./image-tools";
import type { ToolPermissionMemory } from "./permission";
import {
  buildStepLimitNotice,
  describeRequestFailure,
  emptyReplyError,
} from "../shared/node/agent-utils";

/** 子代理单次任务允许的最大模型步数。 */
const MAX_SUBAGENT_STEPS = 64;
/** 剩余步数不超过该值时，每一步都带剩余步数提醒；最后一步禁用工具。 */
const SUBAGENT_STEP_LIMIT_WARNING_STEPS = 8;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type SubagentToolParams = {
  /** Main session ID (used for subagent_update notifications targeting the parent) */
  sessionId: string;
  /** Session cwd */
  cwd: string;
  /** Get the current ACP connection */
  getConnection: () => AgentClientProxy | null;
  /** Get the AI model instance */
  getModel: () => ApiLanguageModel;
  /** System prompt for subagents */
  systemPrompt: string;
  /** Shared permission memory so subagents respect "always allow" choices */
  permissionMemory?: ToolPermissionMemory;
  /** AbortSignal from the parent session */
  parentSignal?: AbortSignal;
  /** 客户端是否在 initialize 声明了 clientCapabilities.subagents（决定能否发 subagent_update）。 */
  clientSupportsSubagents: boolean;
};

// ---------------------------------------------------------------------------
// Connection Proxy
// ---------------------------------------------------------------------------

/**
 * Creates a proxy around AgentClientProxy that rewrites sessionId
 * in sessionUpdate and requestPermission calls to the sub-session ID.
 *
 * This ensures all tool_call updates from subagent tools appear inside
 * the subagent bubble in the UI rather than in the parent session.
 */
function createSubsessionConnectionProxy(
  getConnection: () => AgentClientProxy | null,
  parentSessionId: string,
  subSessionId: string,
): () => AgentClientProxy | null {
  return () => {
    const real = getConnection();
    if (!real) return null;
    return new Proxy(real, {
      get(target, prop, receiver) {
        if (prop === "sessionUpdate") {
          return async (params: any) => {
            // Rewrite the sessionId from parent to sub-session
            const rewritten = { ...params };
            if (rewritten.sessionId === parentSessionId) {
              rewritten.sessionId = subSessionId;
            }
            return target.sessionUpdate(rewritten);
          };
        }
        if (prop === "requestPermission") {
          return async (params: any) => {
            const rewritten = { ...params };
            if (rewritten.sessionId === parentSessionId) {
              rewritten.sessionId = subSessionId;
            }
            return target.requestPermission(rewritten);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * 在父会话上发 ACP 标准的 `subagent_update`（通告子会话 / 更新它的 foreground state）。
 * `state` 省略表示未确认（首次通告的 pending）；协议要求先通告再发子会话的流量。
 */
function sendSubagentUpdate(
  params: SubagentToolParams,
  connection: AgentClientProxy,
  subSessionId: string,
  name: string,
  state?: StateUpdate,
): Promise<void> {
  // ACP：客户端没声明 clientCapabilities.subagents 时不得发送 subagent_update，
  // 此时子代理只通过父会话的 tool call 及结果呈现。
  if (!params.clientSupportsSubagents) return Promise.resolve();
  return connection.sessionUpdate({
    sessionId: params.sessionId,
    update: {
      sessionUpdate: "subagent_update",
      sessionId: subSessionId,
      title: name,
      ...(state ? { state } : {}),
    },
  });
}

/**
 * 把任务指令作为跨会话消息发给子会话（父 → 子）。
 * ACP 规定父会话给子代理的任务 prompt 走 `session_message`，且要在子会话响应之前发出。
 */
function sendSubagentTaskMessage(
  params: SubagentToolParams,
  connection: AgentClientProxy,
  subSessionId: string,
  taskPrompt: string,
): Promise<void> {
  if (!params.clientSupportsSubagents) return Promise.resolve();
  return connection.sessionUpdate({
    sessionId: subSessionId,
    update: {
      sessionUpdate: "session_message",
      messageId: randomUUID(),
      senderSessionId: params.sessionId,
      recipientSessionId: subSessionId,
      content: [{ type: "text", text: taskPrompt }],
    },
  });
}

// ---------------------------------------------------------------------------
// Subagent execution
// ---------------------------------------------------------------------------

async function executeSubagent(
  params: SubagentToolParams,
  subSessionId: string,
  taskName: string,
  taskPrompt: string,
  signal: AbortSignal,
): Promise<string> {
  const connection = params.getConnection();
  if (!connection) {
    throw new Error("ACP connection is not available.");
  }

  // Announce the child on the parent session, then hand it the task prompt as an
  // inter-session message before any of the child's own updates go out.
  await sendSubagentUpdate(
    params,
    connection,
    subSessionId,
    taskName,
    subagentStateFromStatus("in_progress"),
  );
  await sendSubagentTaskMessage(params, connection, subSessionId, taskPrompt);

  // Create sub-session scoped ACP tools via connection proxy
  const proxyGetConnection = createSubsessionConnectionProxy(
    params.getConnection,
    params.sessionId,
    subSessionId,
  );

  const subAcp = createACPClientTools({
    cwd: params.cwd,
    sessionId: subSessionId,
    getConnection: proxyGetConnection,
    permissionMemory: params.permissionMemory,
  });

  const subImageTools = createImageTools({
    sessionId: subSessionId,
    cwd: params.cwd,
    getConnection: proxyGetConnection,
    getModel: params.getModel,
    parentSignal: signal,
  });

  let accumulatedText = "";

  try {
    const result = streamText({
      model: params.getModel(),
      system: params.systemPrompt,
      prompt: taskPrompt,
      tools: {
        ...subAcp.tools,
        ...subImageTools.tools,
      },
      stopWhen: isStepCount(MAX_SUBAGENT_STEPS),
      prepareStep: async ({ stepNumber, messages }) => {
        const attached = await subImageTools.injectPendingImages(messages);
        // 子代理的结果由父代理读取：临近上限时提醒收尾，最后一步禁用工具，
        // 让父代理拿到「已完成/未完成」的说明，而不是停在工具调用之后的空结果。
        const limit = buildStepLimitNotice({
          stepNumber,
          maxSteps: MAX_SUBAGENT_STEPS,
          warningSteps: SUBAGENT_STEP_LIMIT_WARNING_STEPS,
          audience: "caller",
        });
        if (!limit) return attached ? { messages: attached } : undefined;
        return {
          messages: [...(attached ?? messages), { role: "user" as const, content: limit.notice }],
          ...(limit.lastStep ? { toolChoice: "none" as const } : {}),
        };
      },
      abortSignal: signal,
    });

    // streamText 不会让 for-await 抛错：请求失败只会以 error part 出现在流里。
    // 记下后在循环结束时抛出，交给下面的 catch 标记 failed 并把原因回传给父代理，
    // 否则子代理会以 completed + 空结果静默结束。
    let streamError: unknown;
    for await (const part of result.stream) {
      if (part.type === "error") {
        streamError = part.error;
        continue;
      }

      const conn = params.getConnection();
      if (!conn) continue;

      if (part.type === "text-delta") {
        if (!part.text) continue;
        accumulatedText += part.text;
        await conn.sessionUpdate({
          sessionId: subSessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: part.text },
          },
        });
        continue;
      }

      if (part.type === "reasoning-delta") {
        if (!part.text) continue;
        await conn.sessionUpdate({
          sessionId: subSessionId,
          update: {
            sessionUpdate: "agent_thought_chunk",
            content: { type: "text", text: part.text },
          },
        });
        continue;
      }
    }

    if (streamError !== undefined) throw streamError;
    // finish reason 为 length 且没有任何可见输出：上游不会报错，只是返回空内容。
    const emptyError = emptyReplyError((await result.finalStep).finishReason, accumulatedText);
    if (emptyError) throw emptyError;

    // Mark completed
    const conn2 = params.getConnection();
    if (conn2) {
      await sendSubagentUpdate(
        params,
        conn2,
        subSessionId,
        taskName,
        subagentStateFromStatus("completed"),
      );
    }

    return accumulatedText || "[No output produced]";
  } catch (error) {
    const errorMessage = describeRequestFailure(error);

    const conn3 = params.getConnection();
    if (conn3) {
      // 取消记为 idle + cancelled（UI 按完成展示），失败记为 idle + error。
      await sendSubagentUpdate(
        params,
        conn3,
        subSessionId,
        taskName,
        signal.aborted
          ? { state: "idle", stopReason: "cancelled" }
          : subagentStateFromStatus("failed", errorMessage),
      );

      if (!signal.aborted) {
        // Send error message to subagent bubble
        await conn3.sessionUpdate({
          sessionId: subSessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: `\n\n**Error:** ${errorMessage}` },
          },
        });
      }
    }

    if (signal.aborted) {
      return accumulatedText || "[Cancelled]";
    }
    // 失败时也要把原因放进返回给父代理的结果：父代理看到的 status 恒为 completed
    // （本函数自己吞掉了异常），已有部分文本时只返回文本会让它误以为任务成功。
    return accumulatedText
      ? `${accumulatedText}\n\n[Error: ${errorMessage}]`
      : `[Error: ${errorMessage}]`;
  } finally {
    // Cleanup sub-session terminals
    await closeACPClientTools(subAcp);
  }
}

// ---------------------------------------------------------------------------
// Tool Definition
// ---------------------------------------------------------------------------

export function createSubagentTool(params: SubagentToolParams): ToolSet {
  return {
    Subagent: tool({
      description: `Spawn one or more independent AI sub-agents to work on tasks in parallel.
Each sub-agent runs with its own context and has access to file read/write, edit, and shell tools.
Use this when you need to:
- Parallelize independent work (e.g., implement + test, research multiple topics)
- Delegate focused sub-tasks while you coordinate the overall approach
- Run longer operations without blocking other work

Each task gets a name (short identifier) and a prompt (detailed instructions).
Sub-agents do NOT have access to the parent conversation history — include all necessary context in the prompt.
Results from all sub-agents are returned when they all complete.`,
      inputSchema: z.object({
        purpose: z.string().describe("Brief description of the purpose for spawning sub-agents."),
        tasks: z
          .array(
            z.object({
              name: z.string().describe("Short name for this sub-task (shown in UI)."),
              prompt: z
                .string()
                .describe(
                  "Detailed instructions for the sub-agent. Include all context it needs since it has no access to the parent conversation history.",
                ),
            }),
          )
          .min(1)
          .max(8)
          .describe("List of tasks to execute in parallel. Min 1, max 8."),
      }),
      execute: async ({ purpose, tasks }, { toolCallId }) => {
        const connection = params.getConnection();
        if (!connection) {
          throw new Error("ACP connection is not available.");
        }

        // Broadcast tool_call start
        const title = `Subagent: ${purpose}`;
        await connection.sessionUpdate({
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "tool_call",
            toolCallId,
            title,
            kind: "other",
            status: "in_progress",
            rawInput: { purpose, tasks: tasks.map((t) => ({ name: t.name, prompt: t.prompt })) },
          },
        });

        // Create sub-session IDs and notify UI about pending subagents
        const subagents = tasks.map((task) => ({
          subSessionId: randomUUID(),
          name: task.name,
          prompt: task.prompt,
        }));

        // Announce every child up front without a state snapshot (unconfirmed → pending in UI).
        await Promise.all(
          subagents.map((sa) => sendSubagentUpdate(params, connection, sa.subSessionId, sa.name)),
        );

        // Execute all subagents in parallel
        const results = await Promise.allSettled(
          subagents.map((sa) =>
            executeSubagent(
              params,
              sa.subSessionId,
              sa.name,
              sa.prompt,
              params.parentSignal ?? new AbortController().signal,
            ),
          ),
        );

        // Collect results
        const output = subagents.map((sa, i) => {
          const result = results[i];
          if (result.status === "fulfilled") {
            return {
              name: sa.name,
              status: "completed" as const,
              result: result.value,
            };
          }
          return {
            name: sa.name,
            status: "failed" as const,
            result: result.reason instanceof Error ? result.reason.message : String(result.reason),
          };
        });

        // Broadcast tool_call completion
        const allSucceeded = output.every((o) => o.status === "completed");
        await connection.sessionUpdate({
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId,
            status: allSucceeded ? "completed" : "failed",
            rawOutput: output,
          },
        });

        return output;
      },
    }),
  };
}
