import { MCPClientError, MCPClientOAuthError, UnauthorizedError } from "@ai-sdk/mcp";
import { t } from "../i18n";
import { extractErrorMessage } from "../utils";
import { takeLatestMcpOAuthErrorDetail } from "./fetch";

export class McpOAuthRequiredError extends Error {
  readonly serverId: string;

  constructor(serverId: string) {
    super(`MCP server "${serverId}" requires OAuth authorization.`);
    this.name = "McpOAuthRequiredError";
    this.serverId = serverId;
  }
}

/** 用户主动取消进行中的授权（对话框点取消）：不能当作授权失败写进状态。 */
export class McpOAuthCancelledError extends Error {
  constructor() {
    super(t("mcpOAuth.elicitCancelled"));
    this.name = "McpOAuthCancelledError";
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

/** OAuth 错误子类把 error code 放在静态字段上（如 InvalidClientError.errorCode = "invalid_client"）。 */
function oauthErrorCodeOf(error: MCPClientOAuthError): string | undefined {
  const ctor = (error as { constructor?: { errorCode?: unknown } }).constructor;
  return typeof ctor?.errorCode === "string" && ctor.errorCode !== "" ? ctor.errorCode : undefined;
}

function isBlankMessage(error: unknown): boolean {
  if (!(error instanceof Error)) return true;
  return error.message.trim() === "";
}

const MCP_OAUTH_FAILED = "OAuth authorization failed.";
const MAX_ERROR_MESSAGE_LENGTH = 300;

function truncateMessage(message: string): string {
  return message.length > MAX_ERROR_MESSAGE_LENGTH
    ? `${message.slice(0, MAX_ERROR_MESSAGE_LENGTH)}…`
    : message;
}

/**
 * 服务器返回的根本不是 OAuth 元数据（例如普通网关的 JSON 错误体、404 文本），
 * 导致 SDK 在 metadata 解析 / JSON 解析处抛错。这类原始错误（ZodError 会把整个
 * issue 列表拼成超长 JSON）不能直接透给用户，统一换成「可能不支持 OAuth」的可读文案。
 */
export function isUnsupportedOAuthMetadataError(error: unknown): boolean {
  if (error && typeof error === "object") {
    const candidate = error as { name?: unknown; issues?: unknown };
    if (candidate.name === "ZodError" || Array.isArray(candidate.issues)) return true;
  }
  const message = error instanceof Error ? error.message : "";
  if (!message) return false;
  return (
    /invalid oauth error response/i.test(message) ||
    /json parsing failed/i.test(message) ||
    /is not valid json/i.test(message)
  );
}

/**
 * 授权错误的可读文案。
 * @ai-sdk/mcp 的 parseErrorResponse 在授权服务器只返回 `error`、没有 `error_description`
 * 时会抛出 message 为空的 MCPClientOAuthError；这里用捕获到的响应详情、错误子类的
 * error code、最后用固定文案兜底，保证不会把空字符串透给渲染层。
 */
export async function describeMcpOAuthError(serverId: string, error: unknown): Promise<string> {
  if (error instanceof MCPClientOAuthError && isBlankMessage(error)) {
    const detail = await takeLatestMcpOAuthErrorDetail(serverId);
    const code = oauthErrorCodeOf(error);
    if (detail) return `OAuth authorization failed: ${detail}`;
    return code ? `OAuth authorization failed: ${code}` : MCP_OAUTH_FAILED;
  }
  return formatMcpOAuthError(error);
}

/** 不取响应详情的版本（同步入口用）：空 message 时退回 error code / name。 */
export function formatMcpOAuthError(error: unknown): string {
  if (error instanceof MCPClientOAuthError && isBlankMessage(error)) {
    const code = oauthErrorCodeOf(error);
    return code ? `OAuth authorization failed: ${code}` : MCP_OAUTH_FAILED;
  }
  if (isUnsupportedOAuthMetadataError(error)) return t("mcpOAuth.unsupported");
  const message = extractErrorMessage(error).trim();
  if (message) return truncateMessage(message);
  if (error instanceof Error) return error.name || MCP_OAUTH_FAILED;
  return MCP_OAUTH_FAILED;
}
