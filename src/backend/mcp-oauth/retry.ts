import { UnauthorizedError } from "@ai-sdk/mcp";
import type { McpOAuthUrlPresenter } from "../../shared/node/mcp-oauth-adapter";
import { readMcpAuthChallenges, type McpAuthChallenge } from "./challenge";
import { McpOAuthRequiredError, statusCodeOf } from "./errors";
import { takeLatestMcpHttpChallenge } from "./fetch";
import {
  authorizeMcpServerForChallenge,
  hasEstablishedMcpOAuth,
  hasPendingMcpOAuthRedirect,
  resolveMcpOAuthServer,
  waitForPendingMcpOAuthCompletion,
} from "./flow";

function challengeForError(serverId: string, error: unknown): McpAuthChallenge | null {
  const statusCode = statusCodeOf(error);
  if (
    error instanceof UnauthorizedError ||
    error instanceof McpOAuthRequiredError ||
    statusCode === 401
  ) {
    const latest = takeLatestMcpHttpChallenge(serverId);
    if (latest) return latest;
    // 没有 Bearer 挑战时，只有已经走过 OAuth（有凭证 / 在授权中）才当作 OAuth 401；
    // 否则按普通工具错误抛回给模型，避免把 API key 之类的 401 引到授权流程。
    return hasEstablishedMcpOAuth(serverId) ? { raw: "Bearer" } : null;
  }
  if (statusCode === 403) {
    const latest = takeLatestMcpHttpChallenge(serverId);
    if (latest && (latest.error === "insufficient_scope" || latest.scope)) return latest;
  }
  return null;
}

/**
 * 执行一次 MCP 工具调用；如果 OAuth server 返回认证挑战（工具结果 _meta 或 HTTP 401/403），
 * 自动完成授权并重试一次。
 */
export async function executeWithMcpOAuth<T>(
  server: { name?: string; url?: string },
  execute: () => T,
  options: { abortSignal?: AbortSignal; presentUrl?: McpOAuthUrlPresenter } = {},
): Promise<Awaited<T>> {
  const signal = options.abortSignal;
  const presentUrl = options.presentUrl;
  const oauth = resolveMcpOAuthServer(server.name, server.url);
  if (!oauth) return (await execute()) as Awaited<T>;

  let lastError: unknown = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const output = await execute();
      const challenge = readMcpAuthChallenges(output)[0];
      if (!challenge) return output as Awaited<T>;
      if (attempt === 1) return output as Awaited<T>;
      await authorizeMcpServerForChallenge({
        serverId: oauth.serverId,
        serverUrl: oauth.serverUrl,
        challenge,
        signal,
        presentUrl,
      });
      continue;
    } catch (error) {
      lastError = error;
      if (attempt === 1) throw error;
      if (error instanceof UnauthorizedError && hasPendingMcpOAuthRedirect(oauth.serverId)) {
        await waitForPendingMcpOAuthCompletion(oauth.serverId, signal);
        continue;
      }
      const challenge = challengeForError(oauth.serverId, error);
      if (!challenge) throw error;
      await authorizeMcpServerForChallenge({
        serverId: oauth.serverId,
        serverUrl: oauth.serverUrl,
        challenge,
        signal,
        presentUrl,
      });
      continue;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("MCP OAuth retry failed.");
}
