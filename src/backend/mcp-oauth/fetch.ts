import { createGuardedFetch, guardedFetch, type GuardedFetch } from "guarded-fetch";
import { getGlobalDispatcher } from "undici";
import { parseMcpWwwAuthenticateHeader, type McpAuthChallenge } from "./challenge";

/** 走代理时跨域请求（授权服务器的 metadata / token / DCR）的整体超时。 */
const PROXIED_REQUEST_TIMEOUT_MS = 30_000;

interface FetchEntry {
  url: string;
  guarded: GuardedFetch;
  /** OAuth 发现 / 换 token / DCR 使用：同源走全局 fetch，跨域走 SSRF 校验。 */
  routed: typeof globalThis.fetch;
  /** MCP transport 使用：在 routed 之上记录 401/403 挑战。 */
  fetch: typeof globalThis.fetch;
}

const entries = new Map<string, FetchEntry>();
const latestHttpChallenges = new Map<string, McpAuthChallenge>();

interface OAuthErrorCapture {
  /** 最近一次 OAuth 错误响应的 `error[: error_description]`。 */
  detail?: string;
  pending: Promise<void>[];
}

const oauthErrorCaptures = new Map<string, OAuthErrorCapture>();

/**
 * 授权端点（DCR / token / metadata）的 OAuth 错误响应只有 `error`、没有
 * `error_description` 时，@ai-sdk/mcp 的 parseErrorResponse 会把抛出的错误 message
 * 设为空字符串（`error_description || ''`）。这里在响应交给 SDK 之前同步 clone 一份，
 * 记下 `error` / `error_description`，失败时用它补出可读的错误文案。
 */
function captureOAuthErrorResponse(serverId: string, response: Response): void {
  if (response.ok) return;
  const contentType = response.headers.get("content-type") ?? "";
  if (!/json/i.test(contentType)) return;
  let clone: Response;
  try {
    clone = response.clone();
  } catch {
    return;
  }
  let capture = oauthErrorCaptures.get(serverId);
  if (!capture) {
    capture = { pending: [] };
    oauthErrorCaptures.set(serverId, capture);
  }
  const state = capture;
  const task = clone
    .text()
    .then((text) => {
      try {
        const body = JSON.parse(text) as { error?: unknown; error_description?: unknown };
        if (typeof body?.error !== "string" || body.error.trim() === "") return;
        const description =
          typeof body.error_description === "string" ? body.error_description.trim() : "";
        state.detail = description ? `${body.error}: ${description}` : body.error;
      } catch {
        // 不是 JSON / 不是 OAuth 错误响应，忽略。
      }
    })
    .catch(() => {});
  state.pending.push(task);
  void task.finally(() => {
    const index = state.pending.indexOf(task);
    if (index >= 0) state.pending.splice(index, 1);
  });
}

/** 等捕获完成的最长时间：响应体读不完时不能让错误文案一直挂着。 */
const OAUTH_ERROR_CAPTURE_WAIT_MS = 500;

/** 取出并清掉最近一次 OAuth 错误响应详情（`error[: error_description]`）。 */
export async function takeLatestMcpOAuthErrorDetail(serverId: string): Promise<string | undefined> {
  const capture = oauthErrorCaptures.get(serverId);
  if (!capture) return undefined;
  await Promise.race([
    Promise.allSettled([...capture.pending]),
    new Promise<void>((resolve) => {
      setTimeout(resolve, OAUTH_ERROR_CAPTURE_WAIT_MS).unref?.();
    }),
  ]);
  if (oauthErrorCaptures.get(serverId) === capture) oauthErrorCaptures.delete(serverId);
  return capture.detail;
}

export function clearLatestMcpOAuthErrorDetail(serverId: string): void {
  oauthErrorCaptures.delete(serverId);
}

function serverOrigin(serverUrl: string): string | null {
  try {
    return new URL(serverUrl).origin;
  } catch {
    return null;
  }
}

function isProxyConfigured(): boolean {
  const env = process.env;
  return !!(env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy);
}

function requestUrl(input: Parameters<typeof globalThis.fetch>[0]): string {
  return typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
}

/**
 * 配置了代理时，guarded-fetch 自带的 dispatcher 会直连目标、绕过 Fello 的代理设置。
 * 这里改用 guardedFetch（请求前仍会做 DNS/SSRF 校验），并把 dispatcher 换成 proxy.ts
 * 设置的全局 dispatcher（EnvHttpProxyAgent，按 NO_PROXY 动态匹配）。
 * 连接目标由代理决定，connect-time 的 IP pinning 在这条路径上不再生效，
 * 这是 guarded-fetch 文档里"受信代理"场景所允许的取舍。
 */
async function fetchViaProxy(
  input: Parameters<typeof globalThis.fetch>[0],
  init?: RequestInit,
): Promise<Response> {
  const options: Parameters<typeof guardedFetch>[1] = {
    timeoutMs: PROXIED_REQUEST_TIMEOUT_MS,
    dispatcher: getGlobalDispatcher() as never,
  };
  if (typeof input === "string" || input instanceof URL) {
    return guardedFetch(input, { ...init, ...options, signal: init?.signal ?? undefined });
  }
  const hasBody = input.method !== "GET" && input.method !== "HEAD";
  return guardedFetch(input.url, {
    method: input.method,
    headers: input.headers,
    body: hasBody ? await input.clone().arrayBuffer() : undefined,
    ...init,
    ...options,
    signal: init?.signal ?? input.signal,
  });
}

function getEntry(serverId: string, serverUrl: string): FetchEntry {
  const cached = entries.get(serverId);
  if (cached && cached.url === serverUrl) return cached;
  if (cached) void cached.guarded.close().catch(() => {});
  const origin = serverOrigin(serverUrl);
  // 用户配置的 MCP server origin 属于可信来源（自建 / 本地 server 常见）；
  // 其余跨域授权服务器仍走 guarded-fetch 的 DNS 校验。
  const guarded = createGuardedFetch({ trustedOrigins: origin ? [origin] : [] });
  const routed: typeof globalThis.fetch = async (input, init) => {
    let sameOrigin = false;
    try {
      sameOrigin = origin !== null && new URL(requestUrl(input)).origin === origin;
    } catch {
      sameOrigin = false;
    }
    // 指向用户配置的 MCP server 的同源请求走全局 fetch，保留 Fello 的代理配置；
    // 跨域授权服务器走 guarded fetch 做 SSRF/DNS 校验，配置了代理时同样经由代理。
    const response = sameOrigin
      ? await globalThis.fetch(input, init)
      : await (isProxyConfigured() ? fetchViaProxy(input, init) : guarded(input, init));
    captureOAuthErrorResponse(serverId, response);
    return response;
  };
  const fetchWithChallengeCapture: typeof globalThis.fetch = async (input, init) => {
    const response = await routed(input, init);
    if (response.status === 401 || response.status === 403) {
      const challenge = parseMcpWwwAuthenticateHeader(response.headers.get("www-authenticate"));
      if (challenge) latestHttpChallenges.set(serverId, challenge);
    }
    return response;
  };
  const entry: FetchEntry = {
    url: serverUrl,
    guarded,
    routed,
    fetch: fetchWithChallengeCapture,
  };
  entries.set(serverId, entry);
  return entry;
}

/** 给 SDK 的 OAuth 发现 / 换 token / DCR 使用的 fetch。 */
export function getMcpOAuthRoutedFetch(
  serverId: string,
  serverUrl: string,
): typeof globalThis.fetch {
  return getEntry(serverId, serverUrl).routed;
}

/** 给 MCP HTTP/SSE transport 使用的 fetch：在 routed fetch 之上记录 401/403 挑战。 */
export function getMcpOAuthFetch(serverId: string, serverUrl: string): typeof globalThis.fetch {
  return getEntry(serverId, serverUrl).fetch;
}

/** 该 server 最近一次响应是否带过 Bearer 挑战（不消费，用于判断是不是 OAuth 场景）。 */
export function hasLatestMcpHttpChallenge(serverId: string): boolean {
  return latestHttpChallenges.has(serverId);
}

export function takeLatestMcpHttpChallenge(serverId: string): McpAuthChallenge | undefined {
  const challenge = latestHttpChallenges.get(serverId);
  latestHttpChallenges.delete(serverId);
  return challenge;
}

export function clearLatestMcpHttpChallenge(serverId: string): void {
  latestHttpChallenges.delete(serverId);
}
