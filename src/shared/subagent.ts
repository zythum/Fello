import type { SessionNotification, StateUpdate, SubagentUpdate } from "@agentclientprotocol/sdk";
import type { SubagentStatus } from "./schema";

/**
 * ACP subagents 协议（`subagent_update` / `session_message`）与 Fello 内部展示
 * 状态之间的转换。
 *
 * ACP 用子会话的前台工作状态（running / idle / requires_action / unknown）描述
 * 子代理，停止原因放在 idle 的 `stopReason` 里，失败是 `idle + stopReason: "error"`。
 * Fello 的 UI 仍然沿用 pending / in_progress / completed / failed 这套状态图标，
 * 双向转换只在这里做一次。
 */

/**
 * ACP state 快照 → Fello 的 UI 状态。
 *
 * - `running` / `requires_action`：子代理正在工作（等待用户操作时仍显示进行中）。
 * - `idle`：工作停止；`stopReason: "error"` 记为失败，其余（end_turn / cancelled /
 *   未报告）记为完成——ACP 明确没有独立的生命周期，idle 不代表关联结束。
 * - `unknown` 或未识别的自定义状态：无法确认是否在工作，按未确认（pending）展示，
 *   不沿用之前的 running 快照（ACP 要求客户端不得把旧状态当确认中的活动）。
 * - 未提供 state（undefined / null）：同样按未确认处理。
 */
export function subagentStatusFromState(state: StateUpdate | null | undefined): SubagentStatus {
  if (!state) return "pending";
  switch (state.state) {
    case "running":
    case "requires_action":
      return "in_progress";
    case "idle": {
      const stopReason = (state as { stopReason?: string | null }).stopReason;
      return stopReason === "error" ? "failed" : "completed";
    }
    default:
      return "pending";
  }
}

/**
 * Fello 状态 → 要发出去的 ACP state 快照。
 *
 * `pending` 在 ACP 里没有对应状态（未确认 = 不带 state），返回 undefined 表示这次
 * `subagent_update` 省略 `state` 字段（patch 语义：省略即保持不变）。
 * `failed` 可带上失败原因（JSON-RPC error），客户端据此展示错误。
 */
export function subagentStateFromStatus(
  status: SubagentStatus,
  errorMessage?: string,
): StateUpdate | undefined {
  switch (status) {
    case "pending":
      return undefined;
    case "in_progress":
      return { state: "running" };
    case "completed":
      return { state: "idle", stopReason: "end_turn" };
    case "failed":
      return {
        state: "idle",
        stopReason: "error",
        ...(errorMessage ? { error: { code: -32603, message: errorMessage } } : {}),
      };
  }
}

/**
 * 构造父会话上的 ACP `subagent_update` 通知（patch）。
 *
 * 省略的字段不发送（保持原值）；`sessionId` 在 `SubagentUpdate` 里是子会话 id，
 * 外层 `sessionId` 才是父会话。适配器把厂商事件翻译成这个形状。
 */
export function subagentUpdateNotification(
  parentSessionId: string,
  child: {
    sessionId: string;
    title?: string;
    description?: string;
    state?: StateUpdate;
  },
): SessionNotification {
  const update: SubagentUpdate = {
    sessionId: child.sessionId,
    ...(child.title !== undefined ? { title: child.title } : {}),
    ...(child.description !== undefined ? { description: child.description } : {}),
    ...(child.state !== undefined ? { state: child.state } : {}),
  };
  return {
    sessionId: parentSessionId,
    update: { sessionUpdate: "subagent_update", ...update },
  };
}
