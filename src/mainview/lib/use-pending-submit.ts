import { useCallback, useEffect } from "react";
import type { ContentBlock } from "@agentclientprotocol/sdk";
import { request } from "../backend";
import { useAppStore } from "../store";
import { useWebUIConnectionEpoch } from "./webui-connection";
import { useSessionPendingAutoSend, useSessionPendingSubmits } from "./session-selectors";
import type { PendingPromptsState } from "../../shared/schema";

/**
 * 流式生成期间的「待发送」队列。
 *
 * Prompt 正文与附件保存在 **backend 内存**（关闭 / 重开窗口不丢，backend 退出才清空），
 * 当前回合结束后，只有正常 end_turn 且 autoSend 为 true 才按 FIFO 续发。
 *
 * 渲染层只做三件事：
 * - 挂载 / 重开窗口时从 backend 同步列表与 autoSend；
 * - 入队 / 取消；
 * - 手动发送某一条。
 */
export function usePendingSubmit(sessionId: string | null) {
  const pendingSubmits = useSessionPendingSubmits(sessionId);
  const pendingAutoSend = useSessionPendingAutoSend(sessionId);

  const apply = useCallback((id: string, state: PendingPromptsState) => {
    useAppStore.getState().updateSessionState(id, () => ({
      pendingSubmits: state.prompts,
      pendingAutoSend: state.autoSend,
    }));
  }, []);

  // 窗口重开 / 切换到会话 / WebUI 断线重连后，从 backend 重新拉一份（事件只在变更时广播）。
  const connectionEpoch = useWebUIConnectionEpoch();
  useEffect(() => {
    if (!sessionId) return;
    let active = true;
    void request
      .listPendingPrompts({ sessionId })
      .then((state) => {
        if (active) apply(sessionId, state);
      })
      .catch((error: unknown) => {
        console.error("Failed to load pending prompts:", error);
      });
    return () => {
      active = false;
    };
  }, [sessionId, apply, connectionEpoch]);

  const enqueue = useCallback(
    async (contents: ContentBlock[]) => {
      if (!sessionId) return;
      const state = await request.enqueuePendingPrompt({ sessionId, contents });
      apply(sessionId, state);
    },
    [sessionId, apply],
  );

  const cancel = useCallback(
    async (id: string) => {
      if (!sessionId) return;
      const state = await request.cancelPendingPrompt({ sessionId, id });
      apply(sessionId, state);
    },
    [sessionId, apply],
  );

  /** 立即发送指定待发送项（由 backend 移到队首、恢复自动发送并触发 flush）。 */
  const sendImmediately = useCallback(
    async (id: string) => {
      if (!sessionId) return;
      await request.sendPendingPromptNow({ sessionId, id });
    },
    [sessionId],
  );

  return { pendingSubmits, pendingAutoSend, enqueue, cancel, sendImmediately };
}
