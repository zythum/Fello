import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SessionInfo } from "../../../../shared/schema";
import {
  restartSession,
  RestartSessionError,
  SessionLifecycleBusyError,
} from "../../../lib/session-lifecycle";
import { useSessionConnectionError } from "../../../lib/session-selectors";
import { extractErrorMessage } from "@/lib/utils";
import { SessionConfigFields } from "../../common/session-config";
import { useMessage } from "../../providers/message";
import { ChatConnectionPanel, type ChatConnectionView } from "../../chat/chat-connection-panel";

/**
 * 会话的整列连接占位：连接中 / 连接失败 + 平铺的配置与重试。
 *
 * 失败往往由某个 MCP server 起不来或 feature 互斥导致，所以失败卡片里保留完整的
 * 会话配置编辑区；重试走 `restartSession`，与 header 的重启、iLink 的 !f / !c 同一条链路。
 */
export function ChatStatus({
  session,
  state,
  loading = false,
}: {
  session: SessionInfo;
  state: ChatConnectionView;
  /** 已连上、仅剩历史等初始化数据在加载。 */
  loading?: boolean;
}) {
  const { t } = useTranslation();
  const { toast } = useMessage();
  const connectionError = useSessionConnectionError(session.id);

  const [mcpServers, setMcpServers] = useState(session.mcpServers);
  const [features, setFeatures] = useState(session.features);
  const [permissionMode, setPermissionMode] = useState(session.permissionMode);

  // header 的权限切换是即时的 `updateSession`，可能在本组件存活期间改写 session。
  // 同步到本地草稿，避免重载时把旧权限写回去。
  useEffect(() => {
    // eslint-disable-next-line react/set-state-in-effect
    setMcpServers(session.mcpServers);
  }, [session.mcpServers]);
  useEffect(() => {
    // eslint-disable-next-line react/set-state-in-effect
    setFeatures(session.features);
  }, [session.features]);
  useEffect(() => {
    // eslint-disable-next-line react/set-state-in-effect
    setPermissionMode(session.permissionMode);
  }, [session.permissionMode]);

  const handleReload = async () => {
    try {
      await restartSession({ session, mcpServers, features, permissionMode });
    } catch (error) {
      if (error instanceof SessionLifecycleBusyError) {
        toast.error(
          t("session.operationInProgress", "Another session operation is already in progress."),
        );
        throw error;
      }
      const cause = error instanceof RestartSessionError ? error.cause : error;
      const fallback =
        error instanceof RestartSessionError && error.stage === "update"
          ? t("session.failedToUpdateMcpServers", "Failed to update MCP servers")
          : t("session.failedToLoadSession", "Failed to load session.");
      toast.error(extractErrorMessage(cause) || fallback);
      throw error;
    }
  };

  return (
    <ChatConnectionPanel
      state={state}
      connectingLabel={
        loading
          ? t("session.loading", "Loading session...")
          : t("session.connecting", "Connecting to agent...")
      }
      failedTitle={t("session.connectionFailed", "Failed to connect to agent")}
      failedHint={t(
        "session.connectionFailedHint",
        "If a session setting (such as MCP or features) is causing this, adjust it below and reload.",
      )}
      error={connectionError}
      reloadLabel={t("session.reload", "Reload")}
      reloadingLabel={t("session.reloading", "Reloading…")}
      onReload={handleReload}
    >
      <div className="w-full rounded-lg border border-border bg-card/50 p-3">
        <SessionConfigFields
          variant="card"
          permissionMode={permissionMode}
          onPermissionModeChange={setPermissionMode}
          features={features}
          onFeaturesChange={setFeatures}
          mcpServers={mcpServers}
          onMcpServersChange={setMcpServers}
        />
      </div>
    </ChatConnectionPanel>
  );
}
