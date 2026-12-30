import type { OAuthClientProvider } from "@ai-sdk/mcp";
import type { ElicitationAction } from "../schema";

/** 需要判断是否走 OAuth 的 MCP server（http / sse）；`name` 即设置里的 server id。 */
export interface McpOAuthServerRef {
  name?: string;
  url?: string;
}

/**
 * 经 ACP elicitation（url 模式）请用户确认后去浏览器打开授权页。
 *
 * 由 agent 侧（mcp-tools）提供：它知道自己的 ACP 连接与 sessionId，能把 elicitation/create
 * 发到 client 上；`message` 由授权流程（backend）生成。返回用户的选择：accept = 同意打开。
 */
export type McpOAuthUrlPresenter = (params: {
  url: string;
  message: string;
}) => Promise<ElicitationAction>;

/**
 * MCP 工具层（agents / assistant）使用的 OAuth 能力。
 *
 * 这里只声明接口，实现在 `backend/mcp-oauth`，由 backend 在组装 agent 时注入，
 * 这样 agents / assistant 不需要依赖 backend 的配置存储与全局授权状态。
 * 不注入时，所有 server 按普通（非 OAuth）方式连接。
 */
export interface McpOAuthAdapter {
  /**
   * server 适用 OAuth 时返回 transport 需要的 fetch（以及已有凭证时的 authProvider），否则返回 null。
   * authProvider 是非交互的：需要用户授权时抛错，不会弹浏览器。
   * 尚无凭证时不挂 authProvider——只靠 fetch 记录 `WWW-Authenticate` 挑战，
   * 避免任何 401 都被 SDK 直接送进 OAuth 发现流程。
   */
  transportOptions(
    server: McpOAuthServerRef,
  ): { authProvider?: OAuthClientProvider; fetch: typeof globalThis.fetch } | null;

  /**
   * 连接 / 列工具失败时调用：如果是 OAuth server 需要授权，记录状态（设置页可见）并返回 true，
   * 调用方可据此尝试 `authorize()` 交互授权；否则返回 false。
   * 调用方最终都会按失败处理（抛错），不再静默跳过 server。
   */
  reportFailure(server: McpOAuthServerRef, error: unknown): boolean;

  /** server 用现有凭证成功连上并列出了工具：清掉之前"需要授权"留下的错误状态。 */
  reportConnected(server: McpOAuthServerRef): void;

  /**
   * 执行一次工具调用；遇到认证挑战时完成授权并重试一次。非 OAuth server 直接执行。
   * `abortSignal` 取消时停止等待授权（授权流程本身继续，用户仍可在浏览器里完成）。
   * `presentUrl` 提供时，授权页的「打开授权页」确认走 ACP elicitation（url 模式）；
   * 不提供（无会话上下文的入口，如设置页手动授权）时走 Fello 私有事件 + 旧对话框。
   */
  executeWithOAuth<T>(
    server: McpOAuthServerRef,
    execute: () => T,
    options?: { abortSignal?: AbortSignal; presentUrl?: McpOAuthUrlPresenter },
  ): Promise<Awaited<T>>;

  /**
   * 连接阶段发现 server 需要（重新）授权时调用：完成一次交互式授权。
   * 有 `presentUrl` 时授权页确认走 ACP elicitation（url 模式），没有则走 Fello 私有事件 + 旧对话框。
   * 返回 true 表示现在已有可用凭证、可以重试连接；false 表示用户拒绝 / 取消 / 授权失败。
   */
  authorize(
    server: McpOAuthServerRef,
    options?: { presentUrl?: McpOAuthUrlPresenter; signal?: AbortSignal },
  ): Promise<boolean>;
}
