import type { McpOAuthAdapter } from "../../shared/node/mcp-oauth-adapter";
import { getMcpOAuthFetch } from "./fetch";
import {
  authorizeMcpServerForChallenge,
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
  async authorize(server, options) {
    const oauth = resolveMcpOAuthServer(server.name, server.url);
    if (!oauth) return true;
    try {
      await authorizeMcpServerForChallenge({
        serverId: oauth.serverId,
        serverUrl: oauth.serverUrl,
        // 连接阶段没有 401 的 WWW-Authenticate 可参考；已有 token 既然连不上也一并作废重发授权。
        challenge: { raw: "Bearer" },
        forceReauth: true,
        presentUrl: options?.presentUrl,
        signal: options?.signal,
      });
      return true;
    } catch (error) {
      // 用户拒绝 / 取消 / 授权服务器报错：调用方按「需要授权」跳过该 server。
      console.warn("[mcp-oauth] Connect-time authorization did not complete:", error);
      return false;
    }
  },
  createRequiredTool: createMcpOAuthRequiredTool,
};
