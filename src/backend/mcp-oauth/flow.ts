import { auth, createMCPClient, UnauthorizedError, type OAuthClientProvider } from "@ai-sdk/mcp";
import type {
  ElicitationAction,
  HttpMcpServerInfo,
  McpOAuthPendingFlowInfo,
  McpOAuthStatusInfo,
  McpServerInfo,
  SseMcpServerInfo,
} from "../../shared/schema";
import type { McpOAuthUrlPresenter } from "../../shared/node/mcp-oauth-adapter";
import { hasStaticAuthorizationHeader } from "../../shared/mcp-auth";
import { getSettings } from "../storage/settings";
import { t } from "../i18n";
import type { McpAuthChallenge } from "./challenge";
import {
  clearMcpOAuthTransientState,
  deleteMcpOAuthCredentials,
  hasMcpOAuthCredentials,
  normalizeMcpServerUrl,
  readMcpOAuthTokens,
  storedStates,
} from "./credentials";
import { emitMcpOAuthEvent } from "./events";
import {
  describeMcpOAuthError,
  formatMcpOAuthError,
  isMcpOAuthFailure,
  isUnsupportedOAuthMetadataError,
  McpOAuthCancelledError,
} from "./errors";
import {
  clearLatestMcpHttpChallenge,
  clearLatestMcpOAuthErrorDetail,
  getMcpOAuthFetch,
  getMcpOAuthRoutedFetch,
  hasLatestMcpHttpChallenge,
  takeLatestMcpHttpChallenge,
} from "./fetch";
import {
  createMcpOAuthProvider,
  setMcpOAuthRedirectHandler,
  type McpOAuthRedirectHandler,
} from "./provider";

const MCP_OAUTH_AUTHORIZATION_TIMEOUT_MS = 10 * 60 * 1000;

interface FlowIntent {
  serverId: string;
  serverUrl: string;
  resourceMetadataUrl?: string;
  scope?: string;
}

interface AuthorizationWaiter {
  resolve: () => void;
  reject: (error: unknown) => void;
  timer: NodeJS.Timeout;
}

const flowIntents = new Map<string, FlowIntent>();
const pendingServers = new Set<string>();
type PendingAuthorization = {
  /** 授权页地址：渲染层重载后据此恢复「粘贴回调」对话框。 */
  url: string;
  /** 已经通过 ACP elicitation（url 模式）拿到用户同意：重新弹出对话框时直接进入粘贴回调步骤。 */
  viaElicitation: boolean;
};
/** 进行中的授权流程：serverId → 授权页地址与呈递方式。 */
const pendingAuthorizations = new Map<string, PendingAuthorization>();
const statusErrors = new Map<string, string>();
const waiters = new Map<string, Set<AuthorizationWaiter>>();
const activeAuth = new Map<string, Promise<"AUTHORIZED" | "REDIRECT">>();
const probes = new Map<string, Promise<McpOAuthStatusInfo>>();

function findMcpServerConfig(serverId: string): HttpMcpServerInfo | SseMcpServerInfo | null {
  const config: McpServerInfo | undefined = getSettings().mcpServers.find(
    (server) => server.id === serverId,
  );
  if (!config || config.type === "stdio") return null;
  return config;
}

/**
 * http / sse server 是否适用 MCP OAuth：
 * 配置了静态 `Authorization` 时视作用户已指定凭证，不再走 OAuth。
 */
function isOAuthCapableServer(config: HttpMcpServerInfo | SseMcpServerInfo): boolean {
  return !hasStaticAuthorizationHeader(config.headers);
}

function mergeScopes(...values: Array<string | undefined>): string | undefined {
  const scopes: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (!value) continue;
    for (const scope of value.split(/\s+/)) {
      if (!scope || seen.has(scope)) continue;
      seen.add(scope);
      scopes.push(scope);
    }
  }
  return scopes.length > 0 ? scopes.join(" ") : undefined;
}

function computeStatus(serverId: string): McpOAuthStatusInfo {
  const updatedAt = Date.now();
  const config = findMcpServerConfig(serverId);
  const hasCredentials = config ? hasMcpOAuthCredentials(serverId, config.url) : false;
  if (pendingServers.has(serverId)) {
    return { serverId, status: "authorizing", hasCredentials, updatedAt };
  }
  const error = statusErrors.get(serverId);
  if (error) {
    return { serverId, status: "error", hasCredentials, error, updatedAt };
  }
  if (hasCredentials) {
    return { serverId, status: "authorized", hasCredentials, updatedAt };
  }
  return { serverId, status: "unauthorized", hasCredentials, updatedAt };
}

export function getMcpOAuthStatus(serverId: string): McpOAuthStatusInfo {
  return computeStatus(serverId);
}

export function listMcpOAuthStatuses(): Record<string, McpOAuthStatusInfo> {
  const statuses: Record<string, McpOAuthStatusInfo> = {};
  for (const server of getSettings().mcpServers) {
    if (server.type === "stdio") continue;
    if (!isOAuthCapableServer(server)) continue;
    statuses[server.id] = computeStatus(server.id);
  }
  return statuses;
}

export function notifyMcpOAuthStatus(serverId: string): void {
  emitMcpOAuthEvent("mcp-oauth-status-changed", computeStatus(serverId));
}

/** 内部 MCP 工具层用：判断某个 server 是否适用 OAuth，并确认配置里的 URL 与当前一致。 */
export function resolveMcpOAuthServer(
  serverName: string | undefined,
  serverUrl: string | undefined,
): { serverId: string; serverUrl: string } | null {
  if (!serverName || !serverUrl) return null;
  const config = findMcpServerConfig(serverName);
  if (!config) return null;
  if (!isOAuthCapableServer(config)) return null;
  if (normalizeMcpServerUrl(config.url) !== normalizeMcpServerUrl(serverUrl)) return null;
  return { serverId: serverName, serverUrl: config.url };
}

/** 供 stdio agent header 准备用：取 server 配置（http/sse 且适用 OAuth，否则 null）。 */
export function getOAuthCapableMcpServerConfig(
  serverId: string,
): HttpMcpServerInfo | SseMcpServerInfo | null {
  const config = findMcpServerConfig(serverId);
  if (!config || !isOAuthCapableServer(config)) return null;
  return config;
}

/** 是否已有 OAuth 走通的迹象：本地已有凭证，或正在授权中（用于区分「首次需要授权」和普通 401）。 */
export function hasEstablishedMcpOAuth(serverId: string): boolean {
  if (pendingServers.has(serverId)) return true;
  const config = findMcpServerConfig(serverId);
  return !!config && hasMcpOAuthCredentials(serverId, config.url);
}

/**
 * 会话连接时某个 OAuth server 连接失败：记为 error 状态让设置页能看到
 * （即使本地还留着已失效的凭证），并返回 true 表示这是 OAuth 授权失败（调用方可据此尝试交互授权）。
 * 不是 OAuth 失败、该 server 不走 OAuth，或没有任何 OAuth 迹象时返回 false。
 * 注意：调用方无论返回值如何都要按失败处理（抛错），不再静默跳过 server。
 */
export function reportMcpServerOAuthFailure(
  server: { name?: string; url?: string },
  error: unknown,
): boolean {
  const oauth = resolveMcpOAuthServer(server.name, server.url);
  if (!oauth || !isMcpOAuthFailure(error)) return false;
  // 已有凭证 / 正在授权，或服务器给了 Bearer 挑战，才认为这次 401 属于 OAuth；
  // 否则（例如 API key 失效的无挑战 401）按普通错误处理。
  if (!hasEstablishedMcpOAuth(oauth.serverId) && !hasLatestMcpHttpChallenge(oauth.serverId)) {
    return false;
  }
  const message = formatMcpOAuthError(error);
  // 授权流程进行中不覆盖状态；错误没变化时也不重复通知，避免每轮对话都刷事件。
  if (!pendingServers.has(oauth.serverId) && statusErrors.get(oauth.serverId) !== message) {
    statusErrors.set(oauth.serverId, message);
    notifyMcpOAuthStatus(oauth.serverId);
  }
  console.warn(`[MCP] "${server.name}": OAuth authorization required.`);
  return true;
}

/** server 已用现有凭证连上：清掉之前"需要授权"留下的错误状态与陈旧的 401 挑战。 */
export function reportMcpServerConnected(server: { name?: string; url?: string }): void {
  const oauth = resolveMcpOAuthServer(server.name, server.url);
  if (!oauth) return;
  // 连接成功后 challenge 已无意义：不清掉的话，之后一次无挑战的 401 可能被误当成 OAuth 证据。
  clearLatestMcpHttpChallenge(oauth.serverId);
  if (pendingServers.has(oauth.serverId) || !statusErrors.has(oauth.serverId)) return;
  statusErrors.delete(oauth.serverId);
  notifyMcpOAuthStatus(oauth.serverId);
}

function clearPendingFlow(serverId: string): void {
  pendingServers.delete(serverId);
  flowIntents.delete(serverId);
  pendingAuthorizations.delete(serverId);
}

/** 授权流程失败（授权服务器报错 / 没有窗口能打开授权页）时的统一清理。 */
function failPendingAuthorization(serverId: string, error: unknown): void {
  clearPendingFlow(serverId);
  clearMcpOAuthTransientState(serverId);
  statusErrors.set(serverId, formatMcpOAuthError(error));
  notifyMcpOAuthStatus(serverId);
  notifyWaiters(serverId, error);
}

function notifyWaiters(serverId: string, error?: unknown): void {
  const group = waiters.get(serverId);
  if (!group) return;
  waiters.delete(serverId);
  for (const waiter of group) {
    clearTimeout(waiter.timer);
    if (error) waiter.reject(error);
    else waiter.resolve();
  }
}

function waitForCallbackCompletion(serverId: string, signal?: AbortSignal): Promise<void> {
  if (!pendingServers.has(serverId)) {
    const error = statusErrors.get(serverId);
    return error ? Promise.reject(new Error(error)) : Promise.resolve();
  }
  if (signal?.aborted) return Promise.reject(abortReason(signal));
  return new Promise<void>((resolveWait, rejectWait) => {
    let group = waiters.get(serverId);
    if (!group) {
      group = new Set();
      waiters.set(serverId, group);
    }
    const onAbort = () => {
      clearTimeout(timer);
      group?.delete(waiter);
      if (group && group.size === 0) {
        waiters.delete(serverId);
        // 调用方不再等了，但用户可能仍在浏览器里授权：挂一个不带信号的 waiter，
        // 让超时清理照常生效，授权完成后凭证也照常保存。
        if (pendingServers.has(serverId)) void waitForCallbackCompletion(serverId).catch(() => {});
      }
      rejectWait(abortReason(signal));
    };
    const resolve = () => {
      signal?.removeEventListener("abort", onAbort);
      resolveWait();
    };
    const reject = (error: unknown) => {
      signal?.removeEventListener("abort", onAbort);
      rejectWait(error);
    };
    const timer = setTimeout(() => {
      group?.delete(waiter);
      if (group && group.size === 0) {
        waiters.delete(serverId);
        clearPendingFlow(serverId);
        clearMcpOAuthTransientState(serverId);
        statusErrors.set(serverId, "OAuth authorization timed out.");
        notifyMcpOAuthStatus(serverId);
      }
      reject(new Error("MCP OAuth authorization timed out. Please try again."));
    }, MCP_OAUTH_AUTHORIZATION_TIMEOUT_MS);
    timer.unref?.();
    const waiter: AuthorizationWaiter = { resolve, reject, timer };
    group.add(waiter);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function abortReason(signal: AbortSignal | undefined): Error {
  return signal?.reason instanceof Error
    ? signal.reason
    : new Error("MCP OAuth authorization wait was aborted.");
}

export function hasPendingMcpOAuthRedirect(serverId: string): boolean {
  return pendingServers.has(serverId);
}

export async function waitForPendingMcpOAuthCompletion(
  serverId: string,
  signal?: AbortSignal,
): Promise<void> {
  if (!pendingServers.has(serverId)) return;
  await waitForCallbackCompletion(serverId, signal);
}

/** 当前仍在等待用户完成的授权流程（含授权页地址）：渲染层重载后据此恢复「粘贴回调」对话框。 */
export function listPendingMcpOAuthFlows(): McpOAuthPendingFlowInfo[] {
  const flows: McpOAuthPendingFlowInfo[] = [];
  for (const serverId of pendingServers) {
    const pending = pendingAuthorizations.get(serverId);
    if (pending) flows.push({ serverId, url: pending.url });
  }
  return flows;
}

async function beginAuthorization(params: {
  serverId: string;
  serverUrl: string;
  resourceMetadataUrl?: string;
  scope?: string;
  waitForCallback: boolean;
  signal?: AbortSignal;
  /** 会话内工具调用提供：这次授权的授权页确认走 ACP elicitation（url 模式）。 */
  presentUrl?: McpOAuthUrlPresenter;
}): Promise<"AUTHORIZED" | "REDIRECT"> {
  const { serverId, serverUrl, resourceMetadataUrl, scope, waitForCallback, signal, presentUrl } =
    params;
  const existing = activeAuth.get(serverId);
  if (existing) {
    const result = await existing;
    if (result === "REDIRECT" && waitForCallback) {
      await waitForCallbackCompletion(serverId, signal);
    }
    return result;
  }
  flowIntents.set(serverId, { serverId, serverUrl, resourceMetadataUrl, scope });
  statusErrors.delete(serverId);
  // 这次授权带 presenter → provider 用局部的 redirect 处理（走 ACP elicitation）；
  // 不带则回落到全局默认处理（私有事件 + 旧对话框）。
  const provider = createMcpOAuthProvider(
    serverId,
    serverUrl,
    presentUrl ? { onRedirect: createRedirectHandler(presentUrl) } : undefined,
  );
  const run = auth(provider, {
    serverUrl,
    resourceMetadataUrl: resourceMetadataUrl ? new URL(resourceMetadataUrl) : undefined,
    scope,
    fetchFn: getMcpOAuthRoutedFetch(serverId, serverUrl),
  }).finally(() => {
    activeAuth.delete(serverId);
  });
  activeAuth.set(serverId, run);

  let result: "AUTHORIZED" | "REDIRECT";
  try {
    result = await run;
  } catch (error) {
    clearPendingFlow(serverId);
    const message = await describeMcpOAuthError(serverId, error);
    // 服务器根本不支持 OAuth（metadata 校验失败）只把原因抛给这次操作（toast），
    // 不写进授权状态——否则一个用 API Key 的普通 server 会一直挂着「授权失败」徽章。
    if (!isUnsupportedOAuthMetadataError(error)) {
      statusErrors.set(serverId, message);
      notifyMcpOAuthStatus(serverId);
    }
    // 统一抛出补全后的可读文案：SDK 抛出的空 message 错误经 IPC 只剩一句 "Error"，
    // 而 Zod / JSON 解析等原始错误又太长、对用户不可读（例如服务器不支持 OAuth）。
    throw new Error(message, { cause: error });
  }

  if (result === "AUTHORIZED") {
    clearPendingFlow(serverId);
    statusErrors.delete(serverId);
    clearMcpOAuthTransientState(serverId);
    notifyMcpOAuthStatus(serverId);
    return result;
  }

  if (waitForCallback) {
    await waitForCallbackCompletion(serverId, signal);
  }
  return result;
}

export async function startMcpOAuth(serverId: string): Promise<McpOAuthStatusInfo> {
  const config = findMcpServerConfig(serverId);
  if (!config) throw new Error(`MCP server not found: ${serverId}`);
  if (!isOAuthCapableServer(config)) {
    throw new Error(
      `MCP server "${serverId}" cannot use OAuth because an Authorization header is configured.`,
    );
  }
  // 授权已在进行（含设置保存后的自动探测）时不重复发起：第二次 auth() 会覆盖 state / verifier，
  // 让先打开的授权页回调时 state 不匹配。改为重发一次 mcp-oauth-open-url，让渲染层重新弹出
  // 对话框（对话框取消只是本地关闭，授权流程本身仍然有效）。
  if (pendingServers.has(serverId)) {
    const pending = pendingAuthorizations.get(serverId);
    if (pending) {
      // 已经通过 elicitation 拿到同意的流程，再次点击「授权登录」直接回到粘贴回调步骤。
      emitOpenUrlEvent(serverId, pending.url, pending.viaElicitation);
    }
    return computeStatus(serverId);
  }
  if (probes.has(serverId)) return computeStatus(serverId);
  statusErrors.delete(serverId);
  clearLatestMcpHttpChallenge(serverId);
  clearLatestMcpOAuthErrorDetail(serverId);
  await beginAuthorization({
    serverId,
    serverUrl: config.url,
    waitForCallback: false,
  });
  if (pendingServers.has(serverId)) {
    // 手动授权没有调用方等待；挂一个 waiter 让统一的超时清理生效，结果不消费。
    void waitForCallbackCompletion(serverId).catch(() => {});
  }
  return computeStatus(serverId);
}

export function clearMcpOAuth(serverId: string): void {
  deleteMcpOAuthCredentials(serverId);
  clearMcpOAuthTransientState(serverId);
  clearPendingFlow(serverId);
  statusErrors.delete(serverId);
  clearLatestMcpHttpChallenge(serverId);
  clearLatestMcpOAuthErrorDetail(serverId);
  notifyWaiters(serverId, new Error("MCP OAuth authorization was cancelled."));
  notifyMcpOAuthStatus(serverId);
}

/**
 * 取消进行中的授权流程（授权对话框点取消）：立刻结束等待中的调用方
 * （会话创建 / 加载随之失败或跳过），清掉 pending 状态；不删除已有凭证，也不写 error 状态。
 */
export function cancelPendingMcpOAuth(serverId: string): void {
  if (!pendingServers.has(serverId)) return;
  clearPendingFlow(serverId);
  clearMcpOAuthTransientState(serverId);
  clearLatestMcpHttpChallenge(serverId);
  clearLatestMcpOAuthErrorDetail(serverId);
  notifyWaiters(serverId, new McpOAuthCancelledError());
  notifyMcpOAuthStatus(serverId);
}

interface ParsedMcpOAuthCallback {
  code?: string;
  state?: string;
  issuer?: string;
  error?: string;
  errorDescription?: string;
}

/**
 * 解析用户在回调页复制的授权结果：完整回调地址（query 或 fragment）、
 * `?code=...&state=...` 以及 `code=...&state=...` 查询串都接受。
 */
function parseMcpOAuthCallbackInput(raw: string): ParsedMcpOAuthCallback {
  const input = raw.trim();
  if (!input) throw new Error("OAuth callback input is empty.");
  let params: URLSearchParams | null = null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) {
    try {
      const url = new URL(input);
      params = url.searchParams;
      if (!params.has("code") && !params.has("error") && url.hash.length > 1) {
        const fragment = new URLSearchParams(url.hash.slice(1));
        if (fragment.has("code") || fragment.has("error")) params = fragment;
      }
    } catch {
      params = null;
    }
  }
  if (!params) {
    const query = input.replace(/^[?#]/, "");
    if (!query.includes("=")) {
      throw new Error(
        "OAuth callback input must be the callback URL copied from the authorization page.",
      );
    }
    params = new URLSearchParams(query);
  }
  const valueOf = (name: string): string | undefined => {
    const value = params.get(name);
    if (value === null) return undefined;
    const trimmed = value.trim();
    return trimmed === "" ? undefined : trimmed;
  };
  return {
    code: valueOf("code"),
    state: valueOf("state"),
    issuer: valueOf("iss"),
    error: valueOf("error"),
    errorDescription: valueOf("error_description"),
  };
}

/**
 * 提交用户在 OAuth 回调页复制的授权结果，完成换 token。
 * 桌面端与 WebUI 共用：浏览器侧拿不到本机回调，靠用户把回调地址粘回来。
 */
export async function submitMcpOAuthCallback(
  serverId: string,
  callbackInput: string,
): Promise<McpOAuthStatusInfo> {
  const config = findMcpServerConfig(serverId);
  if (!config) throw new Error(`MCP server not found: ${serverId}`);
  if (!isOAuthCapableServer(config)) {
    throw new Error(
      `MCP server "${serverId}" cannot use OAuth because an Authorization header is configured.`,
    );
  }
  if (!pendingServers.has(serverId)) {
    throw new Error("No MCP OAuth authorization is in progress for this server.");
  }
  const parsed = parseMcpOAuthCallbackInput(callbackInput);
  // state 必须属于当前 server：既防贴错对话框，也防 CSRF。
  const expectedState = storedStates.get(serverId);
  if (!parsed.state || !expectedState || parsed.state !== expectedState) {
    throw new Error(
      "OAuth state parameter mismatch. Please start the authorization again from Fello.",
    );
  }

  if (parsed.error) {
    const message = parsed.errorDescription
      ? `${parsed.error}: ${parsed.errorDescription}`
      : parsed.error;
    clearPendingFlow(serverId);
    clearMcpOAuthTransientState(serverId);
    statusErrors.set(serverId, message);
    notifyMcpOAuthStatus(serverId);
    notifyWaiters(serverId, new Error(`MCP OAuth authorization failed: ${message}`));
    throw new Error(`MCP OAuth authorization failed: ${message}`);
  }

  if (!parsed.code) {
    throw new Error("OAuth callback is missing the authorization code.");
  }

  const intent = flowIntents.get(serverId);
  const serverUrl = intent?.serverUrl ?? config.url;
  try {
    const provider: OAuthClientProvider = createMcpOAuthProvider(serverId, serverUrl);
    // 换 token 前清掉发起授权阶段残留的错误响应捕获，失败文案只会用这次换 token 的结果。
    clearLatestMcpOAuthErrorDetail(serverId);
    await auth(provider, {
      serverUrl,
      authorizationCode: parsed.code,
      callbackState: parsed.state,
      callbackIssuer: parsed.issuer,
      resourceMetadataUrl: intent?.resourceMetadataUrl
        ? new URL(intent.resourceMetadataUrl)
        : undefined,
      scope: intent?.scope,
      fetchFn: getMcpOAuthRoutedFetch(serverId, serverUrl),
    });
    clearPendingFlow(serverId);
    statusErrors.delete(serverId);
    clearMcpOAuthTransientState(serverId);
    clearLatestMcpHttpChallenge(serverId);
    notifyMcpOAuthStatus(serverId);
    notifyWaiters(serverId);
    return computeStatus(serverId);
  } catch (callbackError) {
    const message = await describeMcpOAuthError(serverId, callbackError);
    clearPendingFlow(serverId);
    clearMcpOAuthTransientState(serverId);
    statusErrors.set(serverId, message);
    notifyMcpOAuthStatus(serverId);
    notifyWaiters(serverId, callbackError);
    throw new Error(message, { cause: callbackError });
  }
}

async function connectMcpServerOnce(
  serverId: string,
  config: HttpMcpServerInfo | SseMcpServerInfo,
): Promise<void> {
  // 没有凭证也不在授权中时先不挂 authProvider：只有已有凭证（或拿到 Bearer 挑战）才进入 OAuth，
  // 否则普通 401 也会被 SDK 直接送进 OAuth 发现流程。
  const authProvider = hasEstablishedMcpOAuth(serverId)
    ? createMcpOAuthProvider(serverId, config.url)
    : undefined;
  const client = await createMCPClient({
    transport: {
      type: config.type,
      url: config.url,
      headers: { ...config.headers },
      ...(authProvider ? { authProvider } : {}),
      fetch: getMcpOAuthFetch(serverId, config.url),
    },
    clientName: "fello-mcp-probe",
    version: "0.1.0",
  });
  try {
    await client.listTools();
    // 连上了：清掉过程中抓到的挑战（例如 SDK 自己 401→refresh→重试成功留下的）。
    clearLatestMcpHttpChallenge(serverId);
  } finally {
    await client.close().catch(() => {});
  }
}

async function runMcpServerProbe(
  serverId: string,
  config: HttpMcpServerInfo | SseMcpServerInfo,
): Promise<McpOAuthStatusInfo> {
  const markError = (error: unknown): McpOAuthStatusInfo => {
    statusErrors.set(serverId, formatMcpOAuthError(error));
    notifyMcpOAuthStatus(serverId);
    return computeStatus(serverId);
  };
  // 用户主动取消授权：清掉错误态、回到未授权，不算「授权失败」。
  const handleProbeFailure = (error: unknown): McpOAuthStatusInfo => {
    if (error instanceof McpOAuthCancelledError) {
      statusErrors.delete(serverId);
      notifyMcpOAuthStatus(serverId);
      return computeStatus(serverId);
    }
    return markError(error);
  };

  // 用户已经在授权时（例如刚点了"授权登录"又保存了设置），先等它结束，
  // 不能再发起一次 auth() 去覆盖进行中的 state / verifier。
  if (pendingServers.has(serverId)) {
    try {
      await waitForCallbackCompletion(serverId);
    } catch (error) {
      return handleProbeFailure(error);
    }
  }

  const reconnect = async (): Promise<McpOAuthStatusInfo> => {
    await connectMcpServerOnce(serverId, config);
    statusErrors.delete(serverId);
    notifyMcpOAuthStatus(serverId);
    return computeStatus(serverId);
  };

  try {
    return await reconnect();
  } catch (error) {
    // 已有凭证 / 授权流程进行中：等用户完成授权（或刷新）后重连一次。
    if (hasPendingMcpOAuthRedirect(serverId) || error instanceof UnauthorizedError) {
      try {
        await waitForPendingMcpOAuthCompletion(serverId);
        return await reconnect();
      } catch (retryError) {
        return handleProbeFailure(retryError);
      }
    }
    // 首次需要授权：只有 401 带 Bearer 挑战（或已有 OAuth 凭证）才发起授权；
    // 其它连接失败按普通错误处理，不写进 OAuth 状态（避免设置页显示「授权失败」）。
    const challenge = takeLatestMcpHttpChallenge(serverId);
    const oauthInPlay =
      isMcpOAuthFailure(error) && (!!challenge || hasEstablishedMcpOAuth(serverId));
    if (!oauthInPlay) {
      // 非 OAuth 失败（连不上 / 5xx 等）也要记录错误状态，设置页才能看到原因，不静默放过。
      console.warn(`[mcp-oauth] Probe for "${serverId}" failed without OAuth:`, error);
      return markError(error);
    }
    try {
      await authorizeMcpServerForChallenge({
        serverId,
        serverUrl: config.url,
        challenge: challenge ?? { raw: "Bearer" },
      });
      return await reconnect();
    } catch (retryError) {
      return handleProbeFailure(retryError);
    }
  }
}

/** 试连探测的超时：上游挂起时不能拖住会话创建 / 加载。 */
const MCP_OAUTH_PROBE_TIMEOUT_MS = 5_000;

/** 试连一次的结果：能连上 / 需要 OAuth（401 + Bearer 挑战）/ 超时 / 其它失败。 */
export type McpServerProbeOutcome =
  | { status: "ok" }
  | { status: "needs-oauth"; challenge: McpAuthChallenge }
  | { status: "timeout" }
  | { status: "error"; error: unknown };

/**
 * 用当前配置的 headers 试连一次（不带 authProvider），判断 server 的 OAuth 情况：
 * - `ok`：能连上（如用 `x-api-key` 等自定义 header 鉴权，或服务器本来就公开）→ 不需要 OAuth；
 * - `needs-oauth`：只有 401 且带 `WWW-Authenticate: Bearer` 挑战时才成立；
 * - `timeout` / `error`：连不上 / 超时——调用方应显式报错，不能当作“不需要 OAuth”静默跳过，
 *   否则会话建出来却没有这个 server 的工具。
 */
export async function probeMcpServerNeedsOAuth(
  serverId: string,
  config: HttpMcpServerInfo | SseMcpServerInfo,
  timeoutMs = MCP_OAUTH_PROBE_TIMEOUT_MS,
): Promise<McpServerProbeOutcome> {
  clearLatestMcpHttpChallenge(serverId);
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
    timer.unref?.();
  });
  // 超时后这次连接仍会在后台自行 settle（已挂 then，不会变成 unhandled rejection）。
  const attempt = connectMcpServerOnce(serverId, config).then(
    () => ({ kind: "connected" }) as const,
    (error: unknown) => ({ kind: "error" as const, error }),
  );
  try {
    const outcome = await Promise.race([attempt, timeout]);
    if (outcome === "timeout") {
      console.warn(`[mcp-oauth] Probe for "${serverId}" timed out.`);
      return { status: "timeout" };
    }
    if (outcome.kind === "connected") return { status: "ok" };
    const challenge = takeLatestMcpHttpChallenge(serverId);
    if (isMcpOAuthFailure(outcome.error) && challenge) {
      return { status: "needs-oauth", challenge };
    }
    return { status: "error", error: outcome.error };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** 保存 MCP Server 配置后立即尝试连接；需要授权时会自动走 OAuth 流程。 */
export async function verifyMcpOAuthServer(serverId: string): Promise<McpOAuthStatusInfo> {
  const config = findMcpServerConfig(serverId);
  if (!config || !isOAuthCapableServer(config)) return computeStatus(serverId);
  const existing = probes.get(serverId);
  if (existing) return existing;
  const probe = runMcpServerProbe(serverId, config).finally(() => {
    if (probes.get(serverId) === probe) probes.delete(serverId);
  });
  probes.set(serverId, probe);
  return probe;
}

/**
 * 工具结果 / HTTP 失败带来认证挑战时调用：
 * - 有 refresh_token 且无需升级 scope → SDK 自动 refresh；
 * - 需要用户授权 → 打开浏览器并等用户粘贴回调完成（最多 10 分钟，
 *   见 MCP_OAUTH_AUTHORIZATION_TIMEOUT_MS）。
 */
export async function authorizeMcpServerForChallenge(params: {
  serverId: string;
  serverUrl: string;
  challenge: McpAuthChallenge;
  forceReauth?: boolean;
  /** 调用方（工具调用）被取消时中止等待；授权流程本身不受影响。 */
  signal?: AbortSignal;
  /** 会话内工具调用提供：授权页确认走 ACP elicitation（url 模式），不传则走私有事件。 */
  presentUrl?: McpOAuthUrlPresenter;
}): Promise<void> {
  const { serverId, serverUrl, challenge, forceReauth, signal, presentUrl } = params;
  const config = findMcpServerConfig(serverId);
  if (!config) throw new Error(`MCP server not found: ${serverId}`);
  if (!isOAuthCapableServer(config)) {
    throw new Error(
      `MCP server "${serverId}" cannot use OAuth because an Authorization header is configured.`,
    );
  }
  if (pendingServers.has(serverId)) {
    await waitForCallbackCompletion(serverId, signal);
    return;
  }

  const provider = createMcpOAuthProvider(serverId, serverUrl);
  const storedTokens = readMcpOAuthTokens(serverId, serverUrl);
  const existingScopes = new Set(
    (storedTokens?.scope ?? "").split(/\s+/).filter((scope) => scope.length > 0),
  );
  const challengeScopes = (challenge.scope ?? "").split(/\s+/).filter((scope) => scope.length > 0);
  const needsScopeUpgrade = challengeScopes.some((scope) => !existingScopes.has(scope));
  const mergedScope = mergeScopes(storedTokens?.scope, challenge.scope);

  if (forceReauth || challenge.error === "insufficient_scope" || needsScopeUpgrade) {
    if (storedTokens) provider.invalidateCredentials?.("tokens");
  }

  clearLatestMcpHttpChallenge(serverId);
  clearLatestMcpOAuthErrorDetail(serverId);
  await beginAuthorization({
    serverId,
    serverUrl,
    resourceMetadataUrl: challenge.resourceMetadataUrl,
    scope: mergedScope,
    waitForCallback: true,
    signal,
    presentUrl,
  });
}

function emitOpenUrlEvent(serverId: string, url: string, resumeAtPaste: boolean): boolean {
  return emitMcpOAuthEvent("mcp-oauth-open-url", {
    serverId,
    url,
    ...(resumeAtPaste ? { resumeAtPaste: true } : {}),
  });
}

/**
 * 经 ACP elicitation（url 模式）让用户确认打开授权页。
 * 注意 elicitation 只管「同意打开」，回调里带 code 不能进 form（协议禁止凭据进表单），
 * 所以用户同意后仍要弹出粘贴回调的对话框（直接进入粘贴步骤）。
 */
async function presentAuthorizationViaElicitation(
  serverId: string,
  presenter: McpOAuthUrlPresenter,
  url: string,
): Promise<void> {
  let action: ElicitationAction;
  try {
    action = await presenter({ url, message: t("mcpOAuth.elicitMessage", { serverId }) });
  } catch (error) {
    // client 没实现 elicitation（或 agent 连接不可用）：退回 Fello 私有事件 + 旧对话框。
    console.warn("[mcp-oauth] Elicitation presenter failed, falling back to dialog:", error);
    if (!pendingServers.has(serverId)) return;
    const pending = pendingAuthorizations.get(serverId);
    if (pending) pending.viaElicitation = false;
    if (!emitOpenUrlEvent(serverId, url, false)) {
      failPendingAuthorization(
        serverId,
        new Error("No Fello window is available to open the authorization page."),
      );
    }
    return;
  }
  // 等用户选择期间流程可能已被取消 / 超时 / 在别处完成。
  if (!pendingServers.has(serverId)) return;
  if (action === "accept") {
    // 用户同意后才算「经 elicitation 同意过」：之后重新弹对话框（如设置页点「授权登录」）直接进粘贴步骤。
    const pending = pendingAuthorizations.get(serverId);
    if (pending) pending.viaElicitation = true;
    // 用户已同意，但窗口可能刚好都关了：送不到渲染层就立刻失败，别让流程干等到 10 分钟超时。
    if (!emitOpenUrlEvent(serverId, url, true)) {
      failPendingAuthorization(
        serverId,
        new Error("No Fello window is available to open the authorization page."),
      );
    }
    return;
  }
  failPendingAuthorization(
    serverId,
    new Error(t(action === "decline" ? "mcpOAuth.elicitDeclined" : "mcpOAuth.elicitCancelled")),
  );
}

/**
 * 由 provider 在 redirectToAuthorization 时回调：标记 pending，并请用户确认打开授权页。
 * `presentUrl` 有值时这次授权走 ACP elicitation（会话内工具调用经 provider 的 onRedirect 传入），
 * 否则走 Fello 私有事件 + 旧对话框（设置页授权、探测等无会话上下文的入口）。
 */
function createRedirectHandler(presentUrl?: McpOAuthUrlPresenter): McpOAuthRedirectHandler {
  return (serverId, serverUrl, authorizationUrl) => {
    const alreadyPending = pendingServers.has(serverId);
    const intent = flowIntents.get(serverId) ?? { serverId, serverUrl };
    flowIntents.set(serverId, intent);
    pendingServers.add(serverId);
    const url = authorizationUrl.toString();
    const existing = pendingAuthorizations.get(serverId);
    pendingAuthorizations.set(serverId, {
      url,
      // 还没拿到用户同意；走 elicitation 的话在 accept 时才置 true。
      viaElicitation: existing?.viaElicitation ?? false,
    });
    statusErrors.delete(serverId);
    notifyMcpOAuthStatus(serverId);
    if (alreadyPending) return;
    if (presentUrl) {
      void presentAuthorizationViaElicitation(serverId, presentUrl, url);
      return;
    }
    const delivered = emitOpenUrlEvent(serverId, url, false);
    // 没有任何窗口 / 客户端收到事件，授权页不会被打开：立刻失败，别让调用方干等到超时。
    if (!delivered) {
      failPendingAuthorization(
        serverId,
        new Error("No Fello window is available to open the authorization page."),
      );
    }
  };
}

// 默认处理：没显式传 onRedirect 的 provider（设置页授权、探测）走这里。
setMcpOAuthRedirectHandler(createRedirectHandler());
