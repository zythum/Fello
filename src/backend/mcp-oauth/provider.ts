import { randomBytes } from "crypto";
import type {
  OAuthAuthorizationServerInformation,
  OAuthClientInformation,
  OAuthClientMetadata,
  OAuthClientProvider,
  OAuthTokens,
} from "@ai-sdk/mcp";
import { McpOAuthRequiredError } from "./errors";
import {
  clearMcpOAuthTransientState,
  codeVerifiers,
  deleteMcpOAuthCredentials,
  normalizeMcpServerUrl,
  readMcpOAuthCredentials,
  stateToServer,
  storedStates,
  writeMcpOAuthCredentials,
  type McpOAuthCredentials,
} from "./credentials";

/** 本地回环回调端口；DCR 注册的 redirect_uri 依赖它，所以保持固定。 */
export const MCP_OAUTH_CALLBACK_PORT = 47821;
export const MCP_OAUTH_REDIRECT_URL = `http://127.0.0.1:${MCP_OAUTH_CALLBACK_PORT}/oauth/callback`;

export type McpOAuthRedirectHandler = (
  serverId: string,
  serverUrl: string,
  authorizationUrl: URL,
) => void;

let onRedirect: McpOAuthRedirectHandler | null = null;

/** 由 flow 模块注册：记录 pending 流程、发事件、让 UI 打开浏览器。 */
export function setMcpOAuthRedirectHandler(handler: McpOAuthRedirectHandler | null): void {
  onRedirect = handler;
}

function readMatchingRecord(serverId: string, serverUrl: string): McpOAuthCredentials | null {
  const record = readMcpOAuthCredentials(serverId);
  if (!record) return null;
  if (normalizeMcpServerUrl(record.url) !== normalizeMcpServerUrl(serverUrl)) return null;
  return record;
}

function ensureRecord(serverId: string, serverUrl: string): McpOAuthCredentials {
  const normalized = normalizeMcpServerUrl(serverUrl);
  const existing = readMcpOAuthCredentials(serverId);
  if (existing && normalizeMcpServerUrl(existing.url) === normalized) return existing;
  return { version: 1, serverId, url: normalized, updatedAt: Date.now() };
}

export interface McpOAuthProviderOptions {
  /**
   * 是否允许在需要用户授权时发起浏览器授权，默认 true。
   * 设为 false 时（会话启动、自动化等无人值守场景）只会读取 / 刷新已有凭证；
   * 需要授权就抛出 McpOAuthRequiredError，不弹浏览器，也不触碰进行中的授权流程状态。
   */
  interactive?: boolean;
}

export function createMcpOAuthProvider(
  serverId: string,
  serverUrl: string,
  options: McpOAuthProviderOptions = {},
): OAuthClientProvider {
  const interactive = options.interactive !== false;
  const normalizedServerUrl = normalizeMcpServerUrl(serverUrl);
  return {
    get redirectUrl(): string {
      return MCP_OAUTH_REDIRECT_URL;
    },
    get clientMetadata(): OAuthClientMetadata {
      return {
        client_name: "Fello",
        client_uri: "https://github.com/Zythum/fello",
        redirect_uris: [MCP_OAUTH_REDIRECT_URL],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      };
    },
    tokens(): OAuthTokens | undefined {
      return readMatchingRecord(serverId, normalizedServerUrl)?.tokens;
    },
    saveTokens(tokens: OAuthTokens): void {
      const record = ensureRecord(serverId, normalizedServerUrl);
      record.tokens = tokens;
      record.updatedAt = Date.now();
      writeMcpOAuthCredentials(record);
    },
    clientInformation(): OAuthClientInformation | undefined {
      return readMatchingRecord(serverId, normalizedServerUrl)?.clientInformation;
    },
    saveClientInformation(clientInformation: OAuthClientInformation): void {
      const record = ensureRecord(serverId, normalizedServerUrl);
      record.clientInformation = clientInformation;
      record.clientInformationSource = "dynamic";
      record.updatedAt = Date.now();
      writeMcpOAuthCredentials(record);
    },
    isClientInformationDynamicallyRegistered(): boolean {
      return (
        readMatchingRecord(serverId, normalizedServerUrl)?.clientInformationSource === "dynamic"
      );
    },
    authorizationServerInformation(): OAuthAuthorizationServerInformation | undefined {
      return readMatchingRecord(serverId, normalizedServerUrl)?.authorizationServerInformation;
    },
    saveAuthorizationServerInformation(info: OAuthAuthorizationServerInformation): void {
      const record = ensureRecord(serverId, normalizedServerUrl);
      record.authorizationServerInformation = info;
      record.updatedAt = Date.now();
      writeMcpOAuthCredentials(record);
    },
    state(): string {
      return randomBytes(24).toString("base64url");
    },
    saveState(state: string): void {
      // 非交互 provider 不会走完授权流程，不能覆盖同一 server 上正在进行的授权状态。
      if (!interactive) return;
      storedStates.set(serverId, state);
      stateToServer.set(state, serverId);
    },
    storedState(): string | undefined {
      return storedStates.get(serverId);
    },
    saveCodeVerifier(codeVerifier: string): void {
      if (!interactive) return;
      codeVerifiers.set(serverId, codeVerifier);
    },
    codeVerifier(): string {
      const verifier = codeVerifiers.get(serverId);
      if (!verifier) throw new Error("MCP OAuth code verifier is missing.");
      return verifier;
    },
    redirectToAuthorization(authorizationUrl: URL): void {
      if (!interactive) throw new McpOAuthRequiredError(serverId);
      onRedirect?.(serverId, normalizedServerUrl, authorizationUrl);
    },
    invalidateCredentials(
      scope: "all" | "client" | "tokens" | "verifier",
      context?: { tokens: OAuthTokens },
    ): void {
      if (scope === "all") {
        deleteMcpOAuthCredentials(serverId);
        clearMcpOAuthTransientState(serverId);
        return;
      }
      if (scope === "verifier") {
        codeVerifiers.delete(serverId);
        return;
      }
      const record = readMatchingRecord(serverId, normalizedServerUrl);
      if (!record) return;
      if (scope === "tokens") {
        if (context?.tokens && record.tokens) {
          const same =
            record.tokens.access_token === context.tokens.access_token &&
            record.tokens.refresh_token === context.tokens.refresh_token &&
            record.tokens.issuer === context.tokens.issuer;
          if (!same) return;
        }
        delete record.tokens;
        record.updatedAt = Date.now();
        writeMcpOAuthCredentials(record);
        return;
      }
      // client：清掉注册信息与授权服务器绑定，下次会重新 DCR
      delete record.clientInformation;
      delete record.clientInformationSource;
      delete record.authorizationServerInformation;
      record.updatedAt = Date.now();
      writeMcpOAuthCredentials(record);
    },
  };
}
