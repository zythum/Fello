import { MCPClientError, MCPClientOAuthError, UnauthorizedError } from "@ai-sdk/mcp";

export class McpOAuthRequiredError extends Error {
  readonly serverId: string;

  constructor(serverId: string) {
    super(`MCP server "${serverId}" requires OAuth authorization.`);
    this.name = "McpOAuthRequiredError";
    this.serverId = serverId;
  }
}

export function statusCodeOf(error: unknown): number | undefined {
  if (error instanceof MCPClientError) return error.statusCode;
  if (error && typeof error === "object" && "statusCode" in error) {
    const value = (error as { statusCode?: unknown }).statusCode;
    return typeof value === "number" ? value : undefined;
  }
  return undefined;
}

/**
 * 判断错误是否表示"需要（重新）授权"。
 * 只有 401 算：403 多数是账号权限不足，重新授权解决不了，应该按普通错误暴露出来。
 * 403 + insufficient_scope 的升级授权由 retry.ts 在工具调用阶段根据 challenge 单独处理。
 */
export function isMcpOAuthFailure(error: unknown): boolean {
  if (error instanceof McpOAuthRequiredError) return true;
  if (error instanceof UnauthorizedError) return true;
  if (error instanceof MCPClientOAuthError) return true;
  return statusCodeOf(error) === 401;
}
