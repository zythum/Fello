import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AssistantStatus } from "../../../../shared/schema";
import { request } from "../../../backend";
import { useAppStore } from "../../../store";
import { extractErrorMessage } from "@/lib/utils";
import { SessionConfigFields } from "../../common/session-config";
import { useMessage } from "../../providers/message";
import { ChatConnectionPanel, type ChatConnectionView } from "../../chat/chat-connection-panel";

/**
 * 个人助理的连接状态占位（占满 header 以下整列）。
 *
 * 失败卡片保留 MCP 配置（与 header 重启提交的内容一致），来源 Agent / Dream 仍在 header 设置里调整。
 * `restartAssistant` 只在 start() 内部捕获错误并写回 status，所以 IPC resolve 不代表连接成功：
 * 重启后再拉一次状态，只有 connected 才结束失败态。
 */
export function AssistantChatStatus({
  assistantId,
  status,
  state,
  loading = false,
  onStatusChange,
}: {
  assistantId: string;
  status: AssistantStatus | null;
  state: ChatConnectionView;
  /** 已连上、仅剩历史等初始化数据在加载。 */
  loading?: boolean;
  onStatusChange: (updater: (current: AssistantStatus | null) => AssistantStatus | null) => void;
}) {
  const { t } = useTranslation();
  const { toast } = useMessage();
  const assistantConfig = useAppStore((state) =>
    state.assistants.find((item) => item.id === assistantId),
  );
  const configuredMcpServers = assistantConfig?.mcpServers;
  const [mcpServers, setMcpServers] = useState(configuredMcpServers ?? []);

  // header 的「重启助理」也会改写 MCP 配置，保持卡片里的草稿同步。
  useEffect(() => {
    // eslint-disable-next-line react/set-state-in-effect
    setMcpServers(configuredMcpServers ?? []);
  }, [configuredMcpServers]);

  const handleReload = async () => {
    try {
      await request.restartAssistant({
        assistantId,
        config: {
          // 卡片里只编辑 MCP；来源 Agent / Dream 沿用当前配置（与 header 的重启语义一致）。
          sourceAgentId: assistantConfig?.sourceAgentId ?? null,
          mcpServers,
          dream: assistantConfig?.dream ?? { maxContextTokens: 96_000, preferredTime: "02:00" },
        },
      });
      const next = await request.getAssistantStatus({ assistantId });
      onStatusChange(() => next);
      if (next.connectionStatus === "connected") return;
      throw new Error(
        next.error || t("assistant.connectionFailed", "Failed to connect to assistant"),
      );
    } catch (error) {
      toast.error(
        extractErrorMessage(error) ||
          t("assistant.restartFailed", "Failed to restart the conversation."),
      );
      throw error;
    }
  };

  return (
    <ChatConnectionPanel
      state={state}
      connectingLabel={
        loading
          ? t("assistant.loading", "Loading assistant…")
          : t("assistant.connecting", "Connecting…")
      }
      failedTitle={t("assistant.connectionFailed", "Failed to connect to assistant")}
      failedHint={t(
        "assistant.connectionFailedHint",
        "If the MCP configuration is causing this, adjust it below; other settings are in the header, then restart.",
      )}
      error={status?.error ?? null}
      reloadLabel={t("assistant.restart", "Restart Conversation")}
      reloadingLabel={t("assistant.restarting", "Restarting…")}
      onReload={handleReload}
    >
      <div className="w-full rounded-lg border border-border bg-card/50 p-3">
        <SessionConfigFields
          variant="card"
          showFeatures={false}
          features={[]}
          onFeaturesChange={() => {}}
          mcpServers={mcpServers}
          onMcpServersChange={setMcpServers}
        />
      </div>
    </ChatConnectionPanel>
  );
}
