import { memo } from "react";
import { ChatHeader } from "./chat-header";
import { ChatArea } from "../../chat/chat-area";
import { ChatInput } from "./chat-input";
import { ChatStatus } from "./chat-status";
import { AskUserDialog } from "../../chat/chat-ask-user-dialog";
import { useTtsAutoRead } from "../../../lib/tts/use-tts-auto-read";
import { useSessionConnectionError } from "../../../lib/session-selectors";
import { useAppStore } from "../../../store";
import type { ChatConnectionView } from "../../chat/chat-connection-panel";
import type { SessionInfo } from "../../../../shared/schema";

/**
 * 连接成功才挂载 chat-area / chat-input / ask-user；
 * 其余情况用状态面板整列替换它们（header 与右侧 panel 始终可用）。
 */
function resolveConnectionView(
  connectionStatus: SessionInfo["connectionStatus"],
  connectionError: string | null,
  isLoading: boolean,
): ChatConnectionView | "connected" {
  if (connectionError !== null) return "failed";
  // connected 但历史仍在读盘时也保持加载态，避免先露出空聊天区。
  if (connectionStatus === "connected" && !isLoading) return "connected";
  // 未连接且没有失败记录：仍在准备 / 连接中。不要在这里猜「失败」，
  // 否则挂载首帧（effect 还没开始重试）会闪一下失败页。
  return "connecting";
}

function ChatImpl({ session }: { session: SessionInfo }) {
  // 流式自动朗读跟着 session 视图走：切走即结束，且同时只有一个视图挂载 → 天然唯一
  useTtsAutoRead(session.id);

  const connectionError = useSessionConnectionError(session.id);
  // 桶不存在时：未连接按加载中处理；已连接则是别的视图已连上、本页暂无历史状态，按已加载处理。
  const isLoading = useAppStore(
    (s) => s.sessionStates.get(session.id)?.isLoading ?? session.connectionStatus !== "connected",
  );
  const connectionView = resolveConnectionView(
    session.connectionStatus,
    connectionError,
    isLoading,
  );

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-background">
      <ChatHeader session={session} />
      {connectionView === "connected" ? (
        <div className="relative flex flex-1 min-h-0 flex-col">
          <ChatArea session={session} />
          <ChatInput session={session} />
          {/*
            裁切层：仅用于裁掉 ask-user 弹层"下降"后溢出 Chat 底部的部分。
            pointer-events-none 让点击穿透，弹层自身 pointer-events-auto 不受影响。
            注意不能把 overflow-hidden 直接加在弹层卡片上（会裁掉 react-mentions 的 suggestions）。
          */}
          <div className="pointer-events-none absolute inset-0 overflow-hidden">
            <AskUserDialog sessionId={session.id} />
          </div>
        </div>
      ) : (
        // 连接中 / 失败时整列替换 chat 内容；panel 与 header 不受影响。
        <ChatStatus
          session={session}
          state={connectionView}
          // 已连上但历史仍在读盘：文案从「连接」改成「加载」。
          loading={session.connectionStatus === "connected" && isLoading}
        />
      )}
    </div>
  );
}

export const Chat = memo(ChatImpl);
