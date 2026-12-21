import type { OAuthClientProvider } from "@ai-sdk/mcp";
import type { Tool } from "ai";

/** 需要判断是否走 OAuth 的 MCP server（http / sse）；`name` 即设置里的 server id。 */
export interface McpOAuthServerRef {
  name?: string;
  url?: string;
}

/**
 * MCP 工具层（agents / assistant）使用的 OAuth 能力。
 *
 * 这里只声明接口，实现在 `backend/mcp-oauth`，由 backend 在组装 agent 时注入，
 * 这样 agents / assistant 不需要依赖 backend 的配置存储与全局授权状态。
 * 不注入时，所有 server 按普通（非 OAuth）方式连接。
 */
export interface McpOAuthAdapter {
  /**
   * server 配置了 OAuth 时返回 transport 需要的 authProvider 与 fetch，否则返回 null。
   * authProvider 是非交互的：需要用户授权时抛错，不会弹浏览器。
   */
  transportOptions(
    server: McpOAuthServerRef,
  ): { authProvider: OAuthClientProvider; fetch: typeof globalThis.fetch } | null;

  /**
   * 连接 / 列工具失败时调用：如果是 OAuth server 需要授权，记录状态并返回 true，
   * 调用方应跳过该 server；否则返回 false，由调用方按原错误处理。
   */
  skipOnFailure(server: McpOAuthServerRef, error: unknown): boolean;

  /** server 用现有凭证成功连上并列出了工具：清掉之前"需要授权"留下的错误状态。 */
  reportConnected(server: McpOAuthServerRef): void;

  /** server 当前是否已授权（有凭证，且没有进行中的授权或错误）。被跳过的 server 授权后可据此重连。 */
  isAuthorized(server: McpOAuthServerRef): boolean;

  /**
   * 执行一次工具调用；遇到认证挑战时完成授权并重试一次。非 OAuth server 直接执行。
   * `abortSignal` 取消时停止等待授权（授权流程本身继续，用户仍可在浏览器里完成）。
   */
  executeWithOAuth<T>(
    server: McpOAuthServerRef,
    execute: () => T,
    options?: { abortSignal?: AbortSignal },
  ): Promise<Awaited<T>>;

  /** 被跳过的 server 的占位工具，告诉模型为什么该 server 的工具不可用。 */
  createRequiredTool(serverName: string): Tool;
}
