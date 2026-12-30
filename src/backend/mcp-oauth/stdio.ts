import { auth } from "@ai-sdk/mcp";
import type { HttpMcpServerInfo, SseMcpServerInfo } from "../../shared/schema";
import type { McpAuthChallenge } from "./challenge";
import { readMcpOAuthTokenExpiry, readMcpOAuthTokens } from "./credentials";
import { formatMcpOAuthError } from "./errors";
import { getMcpOAuthRoutedFetch } from "./fetch";
import {
  authorizeMcpServerForChallenge,
  getOAuthCapableMcpServerConfig,
  hasEstablishedMcpOAuth,
  probeMcpServerNeedsOAuth,
} from "./flow";
import { createMcpOAuthProvider } from "./provider";
import { t } from "../i18n";

/**
 * 为 stdio agent（CodeBuddy / Kiro / Claude Code 等）准备 MCP 的 OAuth 请求头。
 *
 * Fello 的 OAuth 凭证只在本进程内使用，外部 ACP agent 拿不到；但它们的 MCP 配置
 * （`session/new` 的 mcpServers）由 Fello 组装。这里在组装前把凭证换成一个静态
 * `Authorization: Bearer <access_token>` 注入进去，让 stdio agent 也能用 Fello 的授权：
 * - 有可用 access_token（未过期）直接用，不发网络请求；
 * - access_token 已过期（有 refresh_token）先走无交互 refresh（带超时）；
 * - 没有凭证 / 刷新失败：先确认该 server 真的需要 OAuth（试连一次，只有 401 + Bearer
 *   挑战才算，带超时），再走 Fello 的 OAuth 授权流程（打开授权页 + 粘贴回调）。
 * 试连 / 刷新超时、授权失败都会抛错，让 newSession / loadSession 失败（用户可调整 MCP
 * 配置或停用该 server 后重试），避免会话建出来却拿不到这个 server 的工具。
 * 静态 `Authorization` 的用户配置不在这里处理（`getOAuthCapableMcpServerConfig` 已排除）。
 */

const TOKEN_EXPIRY_SKEW_MS = 60_000;
/** 无交互刷新的超时：token 端点挂起时不能让会话创建 / 加载一直卡着。 */
const REFRESH_TIMEOUT_MS = 10_000;
/** 「不需要 OAuth」的探测结果缓存时长：避免每次会话被同一批非 OAuth server 拖慢。 */
const PROBE_CACHE_TTL_MS = 10 * 60_000;

interface RefreshOutcome {
  token: string | null;
  timedOut: boolean;
}

/** 同一 server 的刷新过程去重：并发会话同时准备时只发一次 refresh 请求。 */
const refreshTasks = new Map<string, Promise<RefreshOutcome>>();
/** 试连判定为「不需要 OAuth」的缓存：key = serverId + url + headers。 */
const noOAuthProbeCache = new Map<string, number>();

function authorizationTimeoutError(serverId: string): Error {
  return new Error(t("mcpOAuth.timeout", { serverId }));
}

function authorizationFailedError(serverId: string, error: unknown): Error {
  const reason = formatMcpOAuthError(error);
  return new Error(t("mcpOAuth.authorizationFailed", { serverId, reason }), { cause: error });
}

function connectionFailedError(serverId: string, error: unknown): Error {
  const reason = formatMcpOAuthError(error);
  return new Error(t("mcpOAuth.connectionFailed", { serverId, reason }), { cause: error });
}

async function refreshAccessToken(serverId: string, serverUrl: string): Promise<RefreshOutcome> {
  const provider = createMcpOAuthProvider(serverId, serverUrl, { interactive: false });
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), REFRESH_TIMEOUT_MS);
    timer.unref?.();
  });
  // 超时后 auth() 仍会在后台自行 settle（已挂 then，不会变成 unhandled rejection）。
  const attempt = auth(provider, {
    serverUrl,
    fetchFn: getMcpOAuthRoutedFetch(serverId, serverUrl),
  }).then(
    (result) => ({ kind: "result" as const, result }),
    (error: unknown) => ({ kind: "error" as const, error }),
  );
  try {
    const outcome = await Promise.race([attempt, timeout]);
    if (outcome === "timeout") {
      console.warn(`[mcp-oauth] Token refresh for "${serverId}" timed out.`);
      return { token: null, timedOut: true };
    }
    if (outcome.kind === "error") {
      console.warn(`[mcp-oauth] Token refresh for "${serverId}" failed:`, outcome.error);
      return { token: null, timedOut: false };
    }
    if (outcome.result !== "AUTHORIZED") return { token: null, timedOut: false };
    return {
      token: readMcpOAuthTokens(serverId, serverUrl)?.access_token ?? null,
      timedOut: false,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** 无交互刷新 token；并发准备同一 server 时只发一次请求。 */
async function refreshTokenOnce(serverId: string, serverUrl: string): Promise<RefreshOutcome> {
  const existing = refreshTasks.get(serverId);
  if (existing) return existing;
  const task = refreshAccessToken(serverId, serverUrl).finally(() => {
    if (refreshTasks.get(serverId) === task) refreshTasks.delete(serverId);
  });
  refreshTasks.set(serverId, task);
  return task;
}

/**
 * 不需要用户交互的部分：有可用 access_token 直接用；过期了就用 refresh_token 刷新。
 * 返回 null 表示需要交互授权；刷新超时直接抛错。
 */
async function tryGetOrRefreshAccessToken(
  serverId: string,
  config: HttpMcpServerInfo | SseMcpServerInfo,
): Promise<string | null> {
  const serverUrl = config.url;
  const tokens = readMcpOAuthTokens(serverId, serverUrl);
  const expiryRaw = readMcpOAuthTokenExpiry(serverId, serverUrl);
  const expiresAt = typeof expiryRaw === "number" ? expiryRaw : null;
  const accessToken = tokens?.access_token;
  const refreshToken = tokens?.refresh_token;

  // 过期时间未知（老记录，或授权服务器没返回 expires_in）：有 refresh_token 就先刷新一次；
  // 刷新失败转交互授权（不注入可能已过期的 token），没有 refresh_token 才直接用现有 token。
  if (accessToken && expiresAt === null) {
    if (!refreshToken) return accessToken;
    const refreshed = await refreshTokenOnce(serverId, serverUrl);
    if (refreshed.timedOut) throw authorizationTimeoutError(serverId);
    return refreshed.token;
  }
  if (accessToken && expiresAt !== null && expiresAt > Date.now() + TOKEN_EXPIRY_SKEW_MS) {
    return accessToken;
  }
  if (!refreshToken) return null;
  const refreshed = await refreshTokenOnce(serverId, serverUrl);
  if (refreshed.timedOut) throw authorizationTimeoutError(serverId);
  return refreshed.token;
}

async function authorizeInteractively(
  serverId: string,
  serverUrl: string,
  challenge?: McpAuthChallenge,
): Promise<string> {
  try {
    // 没有 challenge 上下文时从 server URL 做发现后走「打开授权页 + 粘贴回调」流程
    // （默认 redirect handler 发 mcp-oauth-open-url 事件，由渲染层弹出授权对话框）。
    await authorizeMcpServerForChallenge({
      serverId,
      serverUrl,
      challenge: challenge ?? { raw: "Bearer" },
    });
  } catch (error) {
    console.warn(`[mcp-oauth] Authorization for "${serverId}" did not complete:`, error);
    throw authorizationFailedError(serverId, error);
  }
  const token = readMcpOAuthTokens(serverId, serverUrl)?.access_token;
  if (!token) throw authorizationFailedError(serverId, new Error("OAuth authorization failed."));
  return token;
}

/**
 * 把设置的 headers 转成 ACP 的 header 列表，并在 Fello 持有 OAuth token 时注入
 * `Authorization: Bearer <token>`。用户自己在 headers 里配的 `Authorization` 优先级更高
 * （这类 server 本来也不会走 OAuth，这里只是兜底）。
 */
export function buildMcpHeadersWithOAuthToken(
  configured: Record<string, string>,
  oauthToken: string | undefined,
): Array<{ name: string; value: string }> {
  const entries = Object.entries(configured);
  const hasAuthorization = entries.some(([name]) => name.toLowerCase() === "authorization");
  if (oauthToken && !hasAuthorization) {
    entries.push(["Authorization", `Bearer ${oauthToken}`]);
  }
  return entries.map(([name, value]) => ({ name, value }));
}

interface InteractiveAuthCandidate {
  serverId: string;
  serverUrl: string;
  challenge?: McpAuthChallenge;
}

function probeCacheKey(serverId: string, config: HttpMcpServerInfo | SseMcpServerInfo): string {
  return `${serverId}\u0000${config.url}\u0000${JSON.stringify(config.headers)}`;
}

/**
 * 从没走过 OAuth 的 server：先用当前 headers 试连一次，判断它的 OAuth 情况。
 * - 能连上（如用 `x-api-key` 等自定义 header 鉴权的 Exa）→ 不需要 OAuth，直接用配置的 headers；
 * - 401 + Bearer 挑战 → 需要 OAuth，进入交互授权；
 * - 超时 / 其它连接失败 → 显式抛错（不能静默跳过，否则会话建出来却没有它的工具）。
 */
async function checkServerOAuth(
  serverId: string,
  config: HttpMcpServerInfo | SseMcpServerInfo,
): Promise<{ needsOAuth: boolean; challenge?: McpAuthChallenge }> {
  const key = probeCacheKey(serverId, config);
  const cached = noOAuthProbeCache.get(key);
  if (cached !== undefined) {
    if (cached > Date.now()) return { needsOAuth: false };
    noOAuthProbeCache.delete(key);
  }
  const result = await probeMcpServerNeedsOAuth(serverId, config);
  switch (result.status) {
    case "ok":
      noOAuthProbeCache.set(key, Date.now() + PROBE_CACHE_TTL_MS);
      return { needsOAuth: false };
    case "needs-oauth":
      return { needsOAuth: true, challenge: result.challenge };
    case "timeout":
      throw authorizationTimeoutError(serverId);
    case "error":
      throw connectionFailedError(serverId, result.error);
  }
}

/**
 * 为一批 MCP server 准备要注入的 `Authorization` 头（serverId → Bearer token）。
 *
 * 分两阶段：
 * 1. 不需要用户交互的 server（有可用 token / 走 refresh / 不需要 OAuth）并行处理；
 * 2. 需要重新授权的 server 按 session 的 server 顺序**逐个串行**弹授权对话框并等待用户
 *    粘贴回调（一次只有一个对话框），完成后再处理下一个。
 * 试连 / 刷新超时或授权失败会抛错（带上 serverId），让 newSession / loadSession 失败，
 * 用户可以调整配置或停用该 server 后重试，避免会话建出来却缺这个 server 的工具。
 */
export async function prepareMcpOAuthHeadersForStdioAgents(
  serverIds: string[],
): Promise<Map<string, string>> {
  const headers = new Map<string, string>();
  const uniqueIds = [...new Set(serverIds)];
  const interactive: InteractiveAuthCandidate[] = [];

  await Promise.all(
    uniqueIds.map(async (serverId) => {
      const config = getOAuthCapableMcpServerConfig(serverId);
      if (!config) return;
      const token = await tryGetOrRefreshAccessToken(serverId, config);
      if (token) {
        headers.set(serverId, token);
        return;
      }
      if (!hasEstablishedMcpOAuth(serverId)) {
        // 从没走过 OAuth：先试连，只有 401 带 Bearer 挑战才认为需要 OAuth；
        // 连接失败 / 超时直接抛错，不静默跳过。
        const probe = await checkServerOAuth(serverId, config);
        if (!probe.needsOAuth) return;
        interactive.push({ serverId, serverUrl: config.url, challenge: probe.challenge });
        return;
      }
      // 已有 OAuth 凭证但刷新失败 / 过期且无 refresh_token：直接重新授权。
      interactive.push({ serverId, serverUrl: config.url });
    }),
  );

  // Promise.all 的完成顺序不确定：按传入顺序排序，保证弹卡片的顺序稳定。
  const order = new Map(uniqueIds.map((id, index) => [id, index]));
  interactive.sort(
    (a, b) =>
      (order.get(a.serverId) ?? Number.MAX_SAFE_INTEGER) -
      (order.get(b.serverId) ?? Number.MAX_SAFE_INTEGER),
  );
  for (const { serverId, serverUrl, challenge } of interactive) {
    headers.set(serverId, await authorizeInteractively(serverId, serverUrl, challenge));
  }

  return headers;
}
