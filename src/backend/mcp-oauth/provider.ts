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

/**
 * 托管在 GitHub Pages 上的固定回调页（源码：website/public/mcp/oauth/callback.html）：
 * 页面只展示回调参数，由用户复制回 Fello 粘贴完成授权。
 * 不做本机端口监听，WebUI（浏览器不在后端机器上）也能完成授权；DCR 注册的
 * redirect_uri 依赖这个地址，所以保持固定。
 */
export const MCP_OAUTH_REDIRECT_URL = "https://zythum.github.io/Fello/mcp/oauth/callback.html";

export type McpOAuthRedirectHandler = (
  serverId: string,
  serverUrl: string,
  authorizationUrl: URL,
) => void;

let onRedirect: McpOAuthRedirectHandler | null = null;

/**
 * 由 flow 模块注册的**默认** redirect 处理：记录 pending 流程、发事件、让 UI 打开浏览器。
 * provider 创建时可以用 `McpOAuthProviderOptions.onRedirect` 覆盖它（例如这次授权要经
 * ACP elicitation 呈递）。
 */
export function setMcpOAuthRedirectHandler(handler: McpOAuthRedirectHandler | null): void {
  onRedirect = handler;
}

function readMatchingRecord(serverId: string, serverUrl: string): McpOAuthCredentials | null {
  const record = readMcpOAuthCredentials(serverId);
  if (!record) return null;
  if (normalizeMcpServerUrl(record.url) !== normalizeMcpServerUrl(serverUrl)) return null;
  return record;
}

/**
 * 已保存的 clientInformation 是否属于当前回调地址。
 * 回调地址从本机 loopback 换成固定回调页后，旧 DCR 注册的 redirect_uris 不再匹配，
 * 必须当作未注册让 SDK 重新走 DCR；预注册 client（未记录 redirect_uris）保持原样。
 */
function clientInformationForRedirect(
  record: McpOAuthCredentials | null,
): OAuthClientInformation | undefined {
  const info = record?.clientInformation;
  if (!info) return undefined;
  // DCR 返回的注册信息会带 redirect_uris，但 SDK 的 OAuthClientInformation 类型没声明它。
  const redirectUris = (info as OAuthClientInformation & { redirect_uris?: unknown }).redirect_uris;
  if (
    Array.isArray(redirectUris) &&
    redirectUris.length > 0 &&
    !redirectUris.includes(MCP_OAUTH_REDIRECT_URL)
  ) {
    return undefined;
  }
  return info;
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
  /**
   * 覆盖全局 redirect handler：这次授权要经 ACP elicitation 呈递时由 flow 传入。
   * 不传则退回 `setMcpOAuthRedirectHandler` 注册的默认实现（私有事件 + 旧对话框）。
   */
  onRedirect?: McpOAuthRedirectHandler;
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
      const now = Date.now();
      record.tokens = tokens;
      // 记下 access_token 的过期时间：stdio agent 的 header 注入要据此决定是否先 refresh。
      record.expiresAt =
        typeof tokens.expires_in === "number" && tokens.expires_in > 0
          ? now + tokens.expires_in * 1000
          : undefined;
      record.updatedAt = now;
      writeMcpOAuthCredentials(record);
    },
    clientInformation(): OAuthClientInformation | undefined {
      return clientInformationForRedirect(readMatchingRecord(serverId, normalizedServerUrl));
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
      (options.onRedirect ?? onRedirect)?.(serverId, normalizedServerUrl, authorizationUrl);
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
