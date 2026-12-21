import type { McpOAuthAdapter } from "../../shared/node/mcp-oauth-adapter";
import { getMcpOAuthFetch } from "./fetch";
import {
  isMcpServerAuthorized,
  reportMcpServerConnected,
  resolveMcpOAuthServer,
  skipMcpServerForOAuth,
} from "./flow";
import { createMcpOAuthProvider } from "./provider";
import { createMcpOAuthRequiredTool } from "./required-tool";
import { executeWithMcpOAuth } from "./retry";

/** 注入给 agents / assistant 的 MCP OAuth 实现。 */
export const mcpOAuthAdapter: McpOAuthAdapter = {
  transportOptions(server) {
    const oauth = resolveMcpOAuthServer(server.name, server.url);
    if (!oauth) return null;
    return {
      // 会话启动不弹浏览器：需要授权的 server 会被跳过，授权入口在设置页。
      authProvider: createMcpOAuthProvider(oauth.serverId, oauth.serverUrl, { interactive: false }),
      fetch: getMcpOAuthFetch(oauth.serverId, oauth.serverUrl),
    };
  },
  skipOnFailure: skipMcpServerForOAuth,
  reportConnected: reportMcpServerConnected,
  isAuthorized: isMcpServerAuthorized,
  executeWithOAuth: executeWithMcpOAuth,
  createRequiredTool: createMcpOAuthRequiredTool,
};
