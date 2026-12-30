import type { McpOAuthAdapter } from "../../shared/node/mcp-oauth-adapter";
import { getMcpOAuthFetch, takeLatestMcpHttpChallenge } from "./fetch";
import {
  authorizeMcpServerForChallenge,
  hasEstablishedMcpOAuth,
  reportMcpServerConnected,
  reportMcpServerOAuthFailure,
  resolveMcpOAuthServer,
} from "./flow";
import { createMcpOAuthProvider } from "./provider";
import { executeWithMcpOAuth } from "./retry";

/** 注入给 agents / assistant 的 MCP OAuth 实现。 */
export const mcpOAuthAdapter: McpOAuthAdapter = {
  transportOptions(server) {
    const oauth = resolveMcpOAuthServer(server.name, server.url);
    if (!oauth) return null;
    const fetch = getMcpOAuthFetch(oauth.serverId, oauth.serverUrl);
    // 尚无凭证（也不在授权中）时只挂 fetch：靠 401 响应的 WWW-Authenticate 挑战判断是不是 OAuth，
    // 避免普通 401 被 SDK 直接送进 OAuth 发现流程。
    if (!hasEstablishedMcpOAuth(oauth.serverId)) return { fetch };
    return {
      // 会话启动不弹浏览器：需要用户授权时 authProvider 抛错，由调用方走 authorize() / 报错。
      authProvider: createMcpOAuthProvider(oauth.serverId, oauth.serverUrl, { interactive: false }),
      fetch,
    };
  },
  reportFailure: reportMcpServerOAuthFailure,
  reportConnected: reportMcpServerConnected,
  executeWithOAuth: executeWithMcpOAuth,
  async authorize(server, options) {
    const oauth = resolveMcpOAuthServer(server.name, server.url);
    if (!oauth) return true;
    try {
      // 连接阶段收到的 401 挑战（fetch 包装记录的 WWW-Authenticate）；没有挑战时退回裸 Bearer，
      // 由 SDK 从 server URL 做发现。已有 token 既然连不上，一并作废重发授权。
      const challenge = takeLatestMcpHttpChallenge(oauth.serverId) ?? { raw: "Bearer" };
      await authorizeMcpServerForChallenge({
        serverId: oauth.serverId,
        serverUrl: oauth.serverUrl,
        challenge,
        forceReauth: true,
        presentUrl: options?.presentUrl,
        signal: options?.signal,
      });
      return true;
    } catch (error) {
      // 用户拒绝 / 取消 / 授权服务器报错：调用方按连接失败处理（抛错）。
      console.warn("[mcp-oauth] Connect-time authorization did not complete:", error);
      return false;
    }
  },
};
