import { useEffect } from "react";
import { hasPendingChatInputFocus, takePendingChatInputFocus } from "./session-lifecycle";
import { isCoarsePointer } from "./viewport";

/**
 * 新建会话 / 个人助理后，目标输入框挂载（或切到该页面）时自动聚焦一次。
 *
 * - 只消费 `markPendingChatInputFocus` 记下的那一个 id：打开已有会话、刷新页面不会抢焦点。
 * - 触屏设备不聚焦：聚焦会立刻弹出软键盘（与 chat-textarea 里语音面板的处理一致）。
 * - 标记放到 rAF 里才消费：StrictMode 下 effect 会 setup → cleanup → setup，
 *   若在 setup 里就消费，第一轮 cleanup 取消 rAF 后第二轮就聚焦不到了。
 */
export function usePendingChatInputFocus(targetId: string, focus: () => void): void {
  useEffect(() => {
    if (!hasPendingChatInputFocus(targetId)) return;
    if (isCoarsePointer()) {
      takePendingChatInputFocus(targetId);
      return;
    }
    const frame = requestAnimationFrame(() => {
      if (takePendingChatInputFocus(targetId)) focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [targetId, focus]);
}
