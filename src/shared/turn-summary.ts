import type { SessionNotification } from "@agentclientprotocol/sdk";
import removeMd from "remove-markdown";

const MAX_SUMMARY_LENGTH = 240;

/** 摘要不展示代码：先把围栏代码块整段丢弃 */
const FENCED_CODE_RE = /```[\s\S]*?```|~~~[\s\S]*?~~~/g;
/** 表格分隔行（|---|---|）去掉标记后会剩下 `--- ---`，整行丢弃 */
const TABLE_SEPARATOR_RE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/gm;
/** remove-markdown 可能残留的标记字符（未成对强调符、行内代码、表格竖线） */
const RESIDUE_RE = /[`*_~|]/g;

/** Markdown → 单行纯文本 */
function toPlainText(text: string): string {
  return removeMd(text.replace(FENCED_CODE_RE, " ").replace(TABLE_SEPARATOR_RE, " "))
    .replace(RESIDUE_RE, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** 把正文压成单行纯文本并按长度截断；没有可展示文本时返回 undefined。 */
function toSummary(text: string, maxLength: number): string | undefined {
  const summary = toPlainText(text);
  if (!summary) return undefined;
  return summary.length > maxLength ? `${summary.slice(0, maxLength).trimEnd()}…` : summary;
}

/**
 * 逐条接收通知流，记录 Agent 最后一段文本（最后一次工具调用之后的输出）。
 *
 * 工具调用之前的说明性消息会被丢弃，Agent 通常在最后一段给出最终结论/结果。
 * 没有文本输出时 `summary()` 返回 undefined，由调用方决定回退展示。
 */
export function createFinalTextTracker() {
  let current = "";
  let finalText = "";
  return {
    push(notification: SessionNotification): void {
      const update = notification.update;
      if (!update) return;
      if (update.sessionUpdate === "agent_message_chunk" && update.content?.type === "text") {
        current += update.content.text;
        return;
      }
      if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
        if (current.trim()) finalText = current;
        current = "";
      }
    },
    summary(maxLength = MAX_SUMMARY_LENGTH): string | undefined {
      return toSummary(current.trim() ? current : finalText, maxLength);
    },
  };
}

/** 从一次自动化运行的通知流里提取 Agent 最后一段文本，压成单行摘要。 */
export function summarizeTaskOutput(
  notifications: SessionNotification[],
  maxLength?: number,
): string | undefined {
  const tracker = createFinalTextTracker();
  for (const notification of notifications) tracker.push(notification);
  return tracker.summary(maxLength);
}
