import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "fs";
import { join } from "path";
import type {
  OAuthAuthorizationServerInformation,
  OAuthClientInformation,
  OAuthTokens,
} from "@ai-sdk/mcp";
import { FELLO_DIR } from "../storage/constant";

/** OAuth 凭证目录：`<数据根>/mcp-oauth/<mcpId>.json`。 */
export const MCP_OAUTH_DIR = join(FELLO_DIR, "mcp-oauth");

export interface McpOAuthCredentials {
  version: 1;
  serverId: string;
  /** 保存凭证时对应的 MCP server URL；URL 变化后旧凭证视为失效。 */
  url: string;
  clientInformation?: OAuthClientInformation;
  /** clientInformation 的来源：dynamic=通过 DCR 注册得到，static=手工配置。 */
  clientInformationSource?: "dynamic" | "static";
  tokens?: OAuthTokens;
  /** access_token 的过期时间（毫秒时间戳）：保存 token 时由 expires_in 换算，缺省表示未知。 */
  expiresAt?: number;
  authorizationServerInformation?: OAuthAuthorizationServerInformation;
  updatedAt: number;
}

/** 授权流程中的临时状态（仅内存；进程重启后重新发起流程即可）。 */
export const codeVerifiers = new Map<string, string>();
export const storedStates = new Map<string, string>();
export const stateToServer = new Map<string, string>();

export function normalizeMcpServerUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    return parsed.href;
  } catch {
    return url.trim();
  }
}

function credentialFileName(serverId: string): string {
  const safe = serverId.replace(/[^a-zA-Z0-9_-]/g, "_");
  return `${safe || "_"}.json`;
}

export function mcpOAuthCredentialsPath(serverId: string): string {
  return join(MCP_OAUTH_DIR, credentialFileName(serverId));
}

export function readMcpOAuthCredentials(serverId: string): McpOAuthCredentials | null {
  const path = mcpOAuthCredentialsPath(serverId);
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<McpOAuthCredentials> | null;
    if (!parsed || typeof parsed !== "object") return null;
    return {
      version: 1,
      serverId,
      url: typeof parsed.url === "string" ? parsed.url : "",
      clientInformation: parsed.clientInformation,
      clientInformationSource: parsed.clientInformationSource,
      tokens: parsed.tokens,
      expiresAt: typeof parsed.expiresAt === "number" ? parsed.expiresAt : undefined,
      authorizationServerInformation: parsed.authorizationServerInformation,
      updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : 0,
    };
  } catch (error) {
    console.warn(`[mcp-oauth] Failed to read credentials for ${serverId}:`, error);
    return null;
  }
}

export function writeMcpOAuthCredentials(credentials: McpOAuthCredentials): void {
  mkdirSync(MCP_OAUTH_DIR, { recursive: true });
  const path = mcpOAuthCredentialsPath(credentials.serverId);
  const tempPath = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tempPath, JSON.stringify(credentials, null, 2), { mode: 0o600 });
  renameSync(tempPath, path);
  try {
    chmodSync(path, 0o600);
  } catch {
    // Windows 上 chmod 能力有限，忽略即可；Unix 下文件本身已经是 0600。
  }
}

export function deleteMcpOAuthCredentials(serverId: string): void {
  const path = mcpOAuthCredentialsPath(serverId);
  try {
    if (existsSync(path)) unlinkSync(path);
  } catch (error) {
    console.warn(`[mcp-oauth] Failed to delete credentials for ${serverId}:`, error);
  }
}

export function clearMcpOAuthTransientState(serverId: string): void {
  codeVerifiers.delete(serverId);
  const state = storedStates.get(serverId);
  storedStates.delete(serverId);
  if (state) stateToServer.delete(state);
}

export function readMcpOAuthTokens(serverId: string, serverUrl: string): OAuthTokens | undefined {
  const credentials = readMcpOAuthCredentials(serverId);
  if (!credentials) return undefined;
  if (normalizeMcpServerUrl(credentials.url) !== normalizeMcpServerUrl(serverUrl)) {
    return undefined;
  }
  return credentials.tokens;
}

export function hasMcpOAuthCredentials(serverId: string, serverUrl: string): boolean {
  const tokens = readMcpOAuthTokens(serverId, serverUrl);
  return !!(tokens?.access_token || tokens?.refresh_token);
}

/** access_token 的过期时间（毫秒时间戳）；没有记录或 URL 不匹配时返回 undefined。 */
export function readMcpOAuthTokenExpiry(serverId: string, serverUrl: string): number | undefined {
  const credentials = readMcpOAuthCredentials(serverId);
  if (!credentials) return undefined;
  if (normalizeMcpServerUrl(credentials.url) !== normalizeMcpServerUrl(serverUrl)) {
    return undefined;
  }
  return credentials.expiresAt;
}
