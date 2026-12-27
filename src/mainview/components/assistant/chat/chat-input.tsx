import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUp, Astroid, Gauge, Square } from "lucide-react";
import type { ContentBlock } from "@agentclientprotocol/sdk";
import type { AssistantStatus } from "../../../../shared/schema";
import { assistantProjectId } from "../../../../shared/assistant";
import { request } from "../../../backend";
import { useAppStore } from "../../../store";
import {
  useSessionAskUserRequests,
  useSessionDraftInput,
  useSessionIsLoading,
} from "../../../lib/session-selectors";
import { nodesToMentionText, resolveMentions } from "../../../lib/mention-utils";
import { extractErrorMessage, generateUUID } from "@/lib/utils";
import type { ChatMessage } from "../../../lib/chat-message";
import { ChatTextarea, type ChatTextareaSubmitValue } from "../../chat/chat-textarea";
import { PickerMenu } from "../../chat/picker-menu";
import { PendingSubmitBar } from "../../chat/pending-submit";
import { usePendingSubmit } from "../../../lib/use-pending-submit";
import { usePendingChatInputFocus } from "../../../lib/use-pending-chat-input-focus";
import type { VoiceInputButtonRef } from "../../common/voice-input-button";
import { Button } from "@/components/ui/button";
import { useMessage } from "../../providers/message";
import * as tiks from "@rexa-developer/tiks";

const EMPTY_MODELS: NonNullable<AssistantStatus["models"]>["availableModels"] = [];

/**
 * 个人助理输入区：草稿持久化、发送 / 停止、模型与思考等级下拉。
 *
 * 与 session 的 chat-input 一致：输入草稿挂在 store 上（挂载时恢复、失焦 / 卸载时写回），
 * 发送时先乐观插入用户消息，失败再回滚并提示。
 */
export function AssistantChatInput({
  assistantId,
  assistantName,
  status,
  onStatusChange,
}: {
  assistantId: string;
  assistantName: string;
  status: AssistantStatus | null;
  onStatusChange: (updater: (current: AssistantStatus | null) => AssistantStatus | null) => void;
}) {
  const { t } = useTranslation();
  const { toast } = useMessage();
  const projectId = assistantProjectId(assistantId);
  const projectCwd = status?.workspace ?? "";
  const isConnected = status?.connectionStatus === "connected";
  const isStreaming = status?.isStreaming ?? false;
  const isDreaming = status?.dreaming ?? false;
  const availableModels = status?.models?.availableModels ?? EMPTY_MODELS;
  const currentModelId = status?.models?.currentModelId ?? null;
  const availableThoughtLevels = status?.thoughtLevels?.availableThoughtLevels ?? [];
  const currentThoughtLevelId = status?.thoughtLevels?.currentThoughtLevelId ?? null;
  const isLoading = useSessionIsLoading(assistantId);
  const askUserRequests = useSessionAskUserRequests(assistantId);
  const hasActiveAskUser = askUserRequests ? askUserRequests.length > 0 : false;
  const disabled = !isConnected || isLoading || hasActiveAskUser;

  // 分组与二级渲染统一交给 PickerMenu（与会话侧共用一份实现）。
  // 依赖直接取 status 上的稳定引用，避免 `?? []` 产生的临时数组让 memo 每次都失效。
  const modelItems = useMemo(
    () =>
      (status?.models?.availableModels ?? []).map((model) => ({
        id: model.modelId,
        name: model.name,
        description: model.description,
      })),
    [status?.models?.availableModels],
  );
  const thoughtLevelItems = useMemo(
    () =>
      (status?.thoughtLevels?.availableThoughtLevels ?? []).map((level) => ({
        id: level.id,
        name: level.name,
        description: level.description,
      })),
    [status?.thoughtLevels?.availableThoughtLevels],
  );

  // 与 session 的 chat-input 一致：草稿挂在 store 上，挂载时恢复、失焦 / 卸载时写回。
  const draftInput = useSessionDraftInput(assistantId);
  const [input, setInput] = useState(draftInput);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const voiceInputRef = useRef<VoiceInputButtonRef>(null);
  /** 已发出但状态尚未回流（isStreaming 可能还是 false）的窗口内，仍按忙碌处理。 */
  const activeSendRef = useRef(false);

  const focusInput = useCallback(() => {
    const textarea = inputRef.current;
    if (!textarea || textarea.disabled) return false;
    textarea.focus({ preventScroll: true });
    return document.activeElement === textarea;
  }, []);
  // 新建个人助理后自动聚焦输入框（触屏设备不聚焦，详见 hook）。
  usePendingChatInputFocus(assistantId, focusInput);

  // 最新输入值：卸载时就地读取，避免 cleanup 闭包捕获旧值（同 session 的 chat-input）。
  const inputValueRef = useRef(input);
  // eslint-disable-next-line react/refs
  inputValueRef.current = input;

  const saveDraft = useCallback(() => {
    useAppStore
      .getState()
      .updateSessionState(assistantId, () => ({ draftInput: inputValueRef.current }));
  }, [assistantId]);

  // 离开页面（组件卸载）或输入框失焦时暂存草稿。
  useEffect(() => {
    return () => saveDraft();
  }, [saveDraft]);

  useEffect(() => {
    const handleAddToChat = (event: Event) => {
      const nodes = (event as CustomEvent<{ id: string; name: string; isFolder: boolean }[]>)
        .detail;
      if (!nodes || nodes.length === 0) return;
      const mentions = nodesToMentionText(nodes);
      setInput((prev) => (prev ? `${prev} ${mentions} ` : `${mentions} `));
      requestAnimationFrame(() => inputRef.current?.focus());
    };
    document.addEventListener("fello-add-to-chat", handleAddToChat);
    return () => document.removeEventListener("fello-add-to-chat", handleAddToChat);
  }, []);

  const {
    pendingSubmits,
    pendingAutoSend,
    enqueue: enqueuePending,
    cancel: cancelPending,
    sendImmediately,
  } = usePendingSubmit(assistantId);

  /** 撤掉乐观插入的用户气泡；失败与转入待发送队列时都要撤，避免留下幽灵消息。 */
  const dropOptimisticMessage = useCallback(
    (displayId: string) => {
      useAppStore.getState().updateSessionState(assistantId, (state) => ({
        messages: state.messages.filter((message) => message.displayId !== displayId),
      }));
    },
    [assistantId],
  );

  /** 立即发送（调用方需保证当前连接正常且没有正在进行的生成/Dream）。 */
  const sendNow = useCallback(
    async (value: ChatTextareaSubmitValue) => {
      const text = resolveMentions(value.text).trim();
      if (!text) return;
      tiks.click();
      setInput("");
      useAppStore.getState().updateSessionState(assistantId, () => ({ draftInput: "" }));
      activeSendRef.current = true;
      try {
        // Same as Session: show the message at once with optimistic ids. The backend's copy
        // carries the same optimistic_id and replaces this one when it arrives.
        const displayId = generateUUID();
        const contents: ContentBlock[] = [
          {
            type: "text",
            text,
            _meta: { display_id: displayId, optimistic_id: generateUUID() },
          },
        ];
        useAppStore.getState().addMessage(assistantId, {
          role: "user_message",
          contents,
          displayId,
          receivedAt: Date.now(),
        } satisfies ChatMessage);
        document.dispatchEvent(
          new CustomEvent("fello-scroll-to-bottom", { detail: { duration: 0 } }),
        );
        try {
          const result = await request.sendPrompt({ sessionId: assistantId, contents });
          if (result.queued) {
            // Dream 竞态：后端没有开始这一轮，已把消息放进待发送队列。
            // 撤掉乐观气泡，由待发送列表负责展示与手动发送。
            dropOptimisticMessage(displayId);
            return;
          }
          const finishedNormally =
            result.stopReason === "end_turn" || result.stopReason === "cancelled";
          if (result.error || !finishedNormally) {
            // 失败只做一次性提示，不再写进 assistant status：状态里留一份会让 header 长期挂着旧错误。
            const message =
              result.error || result.stopReason || t("assistant.failed", "Assistant failed");
            toast.error(message);
          }
        } catch (error) {
          // The message never reached the backend, so drop the optimistic copy (matched by its displayId).
          dropOptimisticMessage(displayId);
          const message = error instanceof Error ? error.message : String(error);
          onStatusChange((current) => ({
            ...(current ?? {
              models: null,
              thoughtLevels: null,
              sourceAgentId: null,
              workspace: "",
            }),
            connectionStatus: "error",
            error: message,
            sourceAgentId: null,
            enabled: true,
            isStreaming: false,
            dreaming: false,
          }));
        }
      } finally {
        activeSendRef.current = false;
      }
    },
    [assistantId, dropOptimisticMessage, t, toast, onStatusChange],
  );

  const send = useCallback(
    async (value: ChatTextareaSubmitValue) => {
      // 与会话一致：提交前先停止语音输入，避免识别结果插回已清空的输入框。
      await voiceInputRef.current?.stop();
      const text = resolveMentions(value.text).trim();
      if (!text) return;
      if (!isConnected) {
        toast.error(t("assistant.notConnected", "Personal Assistant is not connected."));
        return;
      }
      if (isDreaming || isStreaming || activeSendRef.current) {
        // 流式或 Dream 期间所有来源都进入 backend 待发送队列，空闲后自动发送，不再打断。
        const contents: ContentBlock[] = [
          { type: "text", text, _meta: { display_id: generateUUID() } },
        ];
        try {
          await enqueuePending(contents);
          setInput("");
          useAppStore.getState().updateSessionState(assistantId, () => ({ draftInput: "" }));
        } catch (error) {
          console.error("Failed to queue assistant prompt:", error);
          toast.error(t("chatInput.pendingEnqueueFailed", "Failed to queue message."));
        }
        return;
      }
      await sendNow(value);
    },
    [assistantId, isConnected, isStreaming, isDreaming, enqueuePending, sendNow, t, toast],
  );

  /**
   * 取消正在执行的记忆沉淀。Dream 采用事务写入，取消时不会留下半成品；
   * 进度通过 assistant-status-changed 回流，这里只负责把失败提示出来。
   */
  const cancelDream = useCallback(async () => {
    try {
      // 与输入区的停止按钮语义一致：暂停待发送队列，避免 Dream 结束后自动续发。
      await request.cancelAssistantDream({ assistantId, pausePendingPrompts: true });
    } catch (error) {
      toast.error(
        extractErrorMessage(error) || t("assistant.dreamCancelFailed", "Failed to cancel Dream."),
      );
    }
  }, [assistantId, t, toast]);

  const changeModel = useCallback(
    async (modelId: string) => {
      if (modelId === currentModelId) return;
      // 与会话一致：本地先切勾选（乐观），失败回滚。模型切换失败不等于助理掉线，
      // 所以只用 toast 提示，不再把整个 status 置成 error。
      const previousModels = status?.models ?? null;
      onStatusChange((current) =>
        current?.models
          ? { ...current, models: { ...current.models, currentModelId: modelId } }
          : current,
      );
      try {
        await request.setModel({ sessionId: assistantId, modelId });
      } catch (error) {
        onStatusChange((current) => (current ? { ...current, models: previousModels } : current));
        toast.error(
          extractErrorMessage(error) || t("assistant.modelUpdateFailed", "Failed to switch model."),
        );
      }
    },
    [assistantId, currentModelId, onStatusChange, status?.models, t, toast],
  );

  const changeThoughtLevel = useCallback(
    async (thoughtLevelId: string) => {
      if (thoughtLevelId === currentThoughtLevelId) return;
      const previousLevels = status?.thoughtLevels ?? null;
      onStatusChange((current) =>
        current?.thoughtLevels
          ? {
              ...current,
              thoughtLevels: { ...current.thoughtLevels, currentThoughtLevelId: thoughtLevelId },
            }
          : current,
      );
      try {
        await request.setThoughtLevel({ sessionId: assistantId, thoughtLevelId });
      } catch (error) {
        onStatusChange((current) =>
          current ? { ...current, thoughtLevels: previousLevels } : current,
        );
        toast.error(
          extractErrorMessage(error) ||
            t("assistant.thoughtLevelUpdateFailed", "Failed to switch thinking level."),
        );
      }
    },
    [assistantId, currentThoughtLevelId, onStatusChange, status?.thoughtLevels, t, toast],
  );

  return (
    <div
      className={`-mt-6 relative px-4 py-6 transition-opacity duration-300 md:px-6 [&:has([data-chat-selectors-below])]:pb-3 ${hasActiveAskUser ? "opacity-30 pointer-events-none" : ""}`}
    >
      <div className="mx-auto max-w-5xl">
        <ChatTextarea
          sessionId={assistantId}
          projectId={projectId}
          projectCwd={projectCwd}
          className="shadow-[0_0_20px] shadow-primary/10 dark:shadow-primary/20"
          textValue={input}
          onTextValueChange={setInput}
          inputRef={inputRef}
          onBlur={saveDraft}
          onSubmit={(value) => void send(value)}
          placeholder={t("assistant.placeholder", "Message {{name}} (Enter to send)", {
            name: assistantName,
          })}
          disabled={disabled}
          voiceInputRef={voiceInputRef}
          attachments={null}
          topSlot={
            pendingSubmits.length > 0 ? (
              <PendingSubmitBar
                items={pendingSubmits}
                onCancel={(item) => void cancelPending(item.id)}
                paused={!pendingAutoSend}
                canSendNow={!isStreaming && !isDreaming && !disabled}
                onSendNow={(item) => void sendImmediately(item.id)}
              />
            ) : null
          }
          rightSlot={(textVariant) => (
            <>
              {availableModels.length > 0 && (
                <PickerMenu
                  items={modelItems}
                  currentId={currentModelId}
                  onSelect={(modelId) => void changeModel(modelId)}
                  icon={Astroid}
                  fallbackLabel={t("assistant.selectModel", "Model")}
                  align="end"
                  variant={textVariant ? "text" : "button"}
                />
              )}
              {availableThoughtLevels.length > 0 && (
                <PickerMenu
                  items={thoughtLevelItems}
                  currentId={currentThoughtLevelId}
                  onSelect={(levelId) => void changeThoughtLevel(levelId)}
                  icon={Gauge}
                  fallbackLabel={t("assistant.selectThinking", "Thinking")}
                  align="end"
                  buttonClassName="max-w-32"
                  variant={textVariant ? "text" : "button"}
                />
              )}
            </>
          )}
          primaryAction={
            isDreaming ? (
              <Button
                variant="destructive"
                size="icon"
                className="size-7 cursor-default rounded-lg"
                title={t("assistant.cancelDream", "Cancel Dream")}
                aria-label={t("assistant.cancelDream", "Cancel Dream")}
                onClick={() => void cancelDream()}
              >
                <Square className="size-3.5" />
              </Button>
            ) : isStreaming ? (
              <Button
                variant="destructive"
                size="icon"
                className="size-7 cursor-default rounded-lg"
                onClick={() => void request.cancelPrompt({ sessionId: assistantId })}
              >
                <Square className="size-3.5" />
              </Button>
            ) : (
              <Button
                size="icon"
                className="size-7 rounded-lg"
                disabled={!input.trim() || disabled}
                onClick={() => void send({ text: input, attachments: [], source: "input" })}
              >
                <ArrowUp className="size-3.5" />
              </Button>
            )
          }
        />
      </div>
    </div>
  );
}
