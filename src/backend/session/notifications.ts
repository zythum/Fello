import { readFile } from "fs/promises";
import { omit } from "es-toolkit";
import { randomUUID } from "crypto";
import type { SessionNotification, ContentBlock, ToolCallUpdate } from "@agentclientprotocol/sdk";
import type { BackendContext } from "../types";
import type { SessionNotificationFelloExt } from "../../shared/schema";
import type { IlinkState } from "../ilink";
import { createFinalTextTracker } from "../../shared/turn-summary";

// ── Helpers ──────────────────────────────────────────────────────────

const CONTENT_BLOCK_TYPES = new Set(["text", "image", "audio", "resource_link", "resource"]);

/**
 * Lightweight check for whether an object is a valid ContentBlock.
 * Replaces the previous zContentBlock.safeParse() from the SDK's internal zod schema.
 */
function isContentBlock(obj: unknown): obj is ContentBlock {
  if (typeof obj !== "object" || obj === null) return false;
  const typed = obj as Record<string, unknown>;
  if (typeof typed.type !== "string" || !CONTENT_BLOCK_TYPES.has(typed.type)) return false;
  // Minimal field check per type
  switch (typed.type) {
    case "text":
      return typeof typed.text === "string";
    case "image":
      return typeof typed.data === "string" || typeof typed.url === "string";
    case "audio":
      return typeof typed.data === "string" || typeof typed.url === "string";
    case "resource_link":
      return typeof typed.uri === "string";
    case "resource":
      return typeof typed.resource === "object" && typed.resource !== null;
    default:
      return false;
  }
}

function findContentBlock(object: any): ContentBlock | null {
  if (isContentBlock(object)) return object;
  if (object && typeof object === "object") {
    for (const name in object) {
      if (object.hasOwnProperty(name)) {
        const content = findContentBlock(object[name]);
        if (content) return content;
      }
    }
  }
  return null;
}

function mergeToolCallUpdate<T extends ToolCallUpdate>(base: ToolCallUpdate, update: T): T {
  const merged: ToolCallUpdate = { ...base };
  if (Object.prototype.hasOwnProperty.call(update, "title")) merged.title = update.title;
  if (Object.prototype.hasOwnProperty.call(update, "status") && update.status != null)
    merged.status = update.status;
  if (
    Object.prototype.hasOwnProperty.call(update, "content") &&
    update.content &&
    update.content.length > 0
  ) {
    const prevContent = merged.content ?? [];
    const nextContent = update.content;
    // 同类型覆盖：update 中出现的类型用 update 项覆盖，prev 中独有类型（如 terminal）原样保留
    const nextTypes = new Set(nextContent.map((item) => item.type));
    const kept = prevContent.filter((item) => !nextTypes.has(item.type));
    merged.content = [...kept, ...nextContent];
  }
  if (Object.prototype.hasOwnProperty.call(update, "kind") && update.kind != null)
    merged.kind = update.kind;
  if (Object.prototype.hasOwnProperty.call(update, "rawInput")) merged.rawInput = update.rawInput;
  if (Object.prototype.hasOwnProperty.call(update, "locations"))
    merged.locations = update.locations;
  if (Object.prototype.hasOwnProperty.call(update, "rawOutput"))
    merged.rawOutput = update.rawOutput;
  if (Object.prototype.hasOwnProperty.call(update, "_meta")) merged._meta = update._meta;
  return merged as T;
}

// ── iLink forwarding helpers ─────────────────────────────────────────
//
// Shared by regular sessions (broadcastAndSaveSessionUpdate) and the personal assistant
// (its own notification pipeline). Keeping one implementation means the assistant's replies
// are buffered/flushed exactly like a session's.

/**
 * Buffer one agent text chunk for WeChat.
 *
 * Only the active iLink session is forwarded; other sessions never touch the reply buffer.
 */
export function bufferAgentChunkForIlink(
  ilinkState: IlinkState,
  sessionId: string,
  notification: SessionNotification,
): void {
  const bridge = ilinkState.getBridge();
  const userId = bridge?.userId;
  if (!bridge?.isConnected || !userId || sessionId !== ilinkState.getActiveSessionId()) return;
  const update = notification.update;
  if (update?.sessionUpdate !== "agent_message_chunk") return;
  const content = update.content;
  if (content?.type === "text" && content.text) ilinkState.appendReplyBuffer(content.text);
}

/** Toggle the WeChat typing indicator for the currently active iLink session. */
export function startIlinkTyping(ilinkState: IlinkState, sessionId: string, typing: boolean): void {
  const bridge = ilinkState.getBridge();
  const userId = bridge?.userId;
  if (!bridge?.isConnected || !userId || sessionId !== ilinkState.getActiveSessionId()) return;
  bridge.sendTyping(userId, typing).catch(() => {});
}

/** Flush buffered agent text to WeChat. Safe to call when nothing is buffered. */
export function flushIlinkReply(ilinkState: IlinkState): Promise<void> {
  const bridge = ilinkState.getBridge();
  const userId = bridge?.userId;
  const bufferedText = ilinkState.getReplyBuffer();
  ilinkState.setReplyBuffer("");
  if (!bridge?.isConnected || !userId || !bufferedText) return Promise.resolve();
  return bridge.sendTextReply(userId, bufferedText).catch((err) => {
    console.warn("[iLink] Failed to forward reply to WeChat:", err);
  });
}

/** Send files/images queued by share_to_user / image_generation to WeChat. */
export function flushIlinkMedia(ilinkState: IlinkState): void {
  const bridge = ilinkState.getBridge();
  if (!bridge?.isConnected) return;
  const items = ilinkState.getMediaBuffer();
  if (items.length === 0) return;
  ilinkState.clearMediaBuffer();
  for (const img of items) {
    (async () => {
      try {
        const buffer = await readFile(img.filePath);
        if (ilinkState.isImageMimeType(img.mimeType)) {
          await bridge.sendImageReply(img.toUserId, buffer, img.name);
        } else {
          await bridge.sendFileReply(img.toUserId, buffer, img.name);
        }
      } catch (err) {
        console.warn("[iLink] Failed to forward file to WeChat:", err);
      }
    })();
  }
}

// ── Factory ──────────────────────────────────────────────────────────

export function createNotificationHandler(ctx: BackendContext, deps: { ilink: IlinkState }) {
  const { sendEvent, storage } = ctx;
  const restoringSessions = new Set<string>();
  const pendingToolCalls = new Map<string, ToolCallUpdate>();
  const replyTrackers = new Map<string, ReturnType<typeof createFinalTextTracker>>();

  function getPendingToolCallKey(sessionId: string, toolCallId: string) {
    return `${sessionId}:${toolCallId}`;
  }

  function addRestoring(sessionId: string) {
    restoringSessions.add(sessionId);
  }

  function removeRestoring(sessionId: string) {
    restoringSessions.delete(sessionId);
  }

  /** 开始新一轮 prompt 前清空该会话已记录的回复文本。 */
  function resetReplySummary(sessionId: string) {
    replyTrackers.set(sessionId, createFinalTextTracker());
  }

  /** 取出并清除该会话本轮最后一段回复的摘要。 */
  function takeReplySummary(sessionId: string, maxLength: number): string | undefined {
    const summary = replyTrackers.get(sessionId)?.summary(maxLength);
    replyTrackers.delete(sessionId);
    return summary;
  }

  function broadcastAndSaveSessionUpdate(sessionId: string, notification: SessionNotification) {
    const sessionUpdate = notification.update?.sessionUpdate;

    if (
      restoringSessions.has(sessionId) &&
      sessionUpdate !== "available_commands_update" &&
      sessionUpdate !== "usage_update"
    ) {
      return;
    }

    const enrichedNotification: SessionNotificationFelloExt = {
      ...notification,
      update: {
        ...notification.update,
        _meta: {
          ...notification.update?._meta,
          fello: {
            ...(notification.update?._meta?.fello as {}),
            receivedAt: Date.now(),
            displayId: randomUUID(),
          },
        },
      },
    };

    replyTrackers.get(sessionId)?.push(notification);

    const ilinkBridge = deps.ilink.getBridge();
    const ilinkActive = !!ilinkBridge?.isConnected && sessionId === deps.ilink.getActiveSessionId();

    // iLink forwarding: agent response → WeChat
    bufferAgentChunkForIlink(deps.ilink, sessionId, enrichedNotification);

    // Flush buffered text before tool call
    if (sessionUpdate === "tool_call" && ilinkActive) {
      void flushIlinkReply(deps.ilink);
      flushIlinkMedia(deps.ilink);
    }

    if (sessionUpdate === "tool_call_update") {
      const update = enrichedNotification.update as unknown as ToolCallUpdate;
      const toolCallId = update.toolCallId;
      const key = getPendingToolCallKey(sessionId, toolCallId);
      const base = pendingToolCalls.get(key);

      if (!update.content && update.rawOutput) {
        const content = findContentBlock(update.rawOutput);
        if (content) {
          update.content = [{ type: "content", content }];
        }
      }

      if (update.status !== "completed" && update.status !== "failed") {
        if (base) {
          pendingToolCalls.set(key, mergeToolCallUpdate(base, update));
        } else {
          pendingToolCalls.set(key, { ...update });
        }
      } else {
        if (base) {
          enrichedNotification.update = mergeToolCallUpdate(
            base,
            update,
          ) as SessionNotificationFelloExt["update"];
          pendingToolCalls.delete(key);
        }
        storage.appendSessionMessage(sessionId, {
          ...enrichedNotification,
          update: omit(enrichedNotification.update as any, ["rawInput", "rawOutput"]),
        } as SessionNotificationFelloExt);

        if (ilinkActive) {
          flushIlinkMedia(deps.ilink);
        }
      }
    } else {
      if (sessionUpdate !== "available_commands_update" && sessionUpdate !== "usage_update") {
        storage.appendSessionMessage(sessionId, enrichedNotification);
      }
    }

    sendEvent("session-update", { sessionId, notification: enrichedNotification });
  }

  /**
   * 历史回放用的通知压缩：
   * - 合并相邻的同类纯文本流式 chunk（`agent_message_chunk` / `agent_thought_chunk`）：
   *   文本按顺序拼接，保留首个 chunk 的 `_meta.fello`（`displayId` / `receivedAt`）；
   * - 合并同一 `toolCallId` 的 `tool_call_update`。
   *
   * `skipLatestUserGroup`：最后一个 user group 原样返回、不合并。渲染层加载历史期间收到的
   * 实时通知（pending）都落在这一组，它们与历史快照的重叠要靠 `displayId` 去重；中间 chunk
   * 的 `displayId` 一旦被合并掉，去重就会失效（会重复显示一小段文本）。
   */
  function mergeNotifications(
    notifications: SessionNotificationFelloExt[],
    { skipLatestUserGroup = false }: { skipLatestUserGroup?: boolean } = {},
  ): SessionNotificationFelloExt[] {
    const result: SessionNotificationFelloExt[] = [];

    let coalesceBefore = notifications.length;
    if (skipLatestUserGroup) {
      let lastUserMessageIndex = -1;
      for (let index = 0; index < notifications.length; index++) {
        if (notifications[index].update.sessionUpdate === "user_message_chunk") {
          lastUserMessageIndex = index;
        }
      }
      // 没有 user_message_chunk 时整段都按「最新组」处理，不合并。
      coalesceBefore = lastUserMessageIndex === -1 ? 0 : lastUserMessageIndex + 1;
    }

    for (let index = 0; index < notifications.length; index++) {
      const notification = notifications[index];
      const sessionId = notification.sessionId;
      const update = notification.update;
      const type = update.sessionUpdate;
      const coalescable = index < coalesceBefore;

      if (
        coalescable &&
        (type === "agent_message_chunk" || type === "agent_thought_chunk") &&
        update.content.type === "text"
      ) {
        const prev = result[result.length - 1];
        if (
          prev &&
          prev.sessionId === sessionId &&
          prev.update.sessionUpdate === type &&
          prev.update.content.type === "text"
        ) {
          prev.update.content.text += update.content.text;
          continue;
        }
      }

      if (coalescable && type === "tool_call_update") {
        const toolCallId = update.toolCallId;
        const prev = result.find((n) => {
          return (
            n.sessionId === sessionId &&
            n.update.sessionUpdate === type &&
            n.update.toolCallId === toolCallId
          );
        });
        if (prev && prev.update.sessionUpdate === type) {
          prev.update = { ...prev.update, ...update };
          continue;
        }
      }

      result.push(notification);
    }
    return result;
  }

  function clear() {
    restoringSessions.clear();
    replyTrackers.clear();
    pendingToolCalls.clear();
  }

  return {
    broadcastAndSaveSessionUpdate,
    mergeNotifications,
    addRestoring,
    removeRestoring,
    resetReplySummary,
    takeReplySummary,
    clear,
  };
}
