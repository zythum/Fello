/**
 * 解析 MCP 认证挑战。
 *
 * 两条来源：
 * 1. HTTP 响应的 `WWW-Authenticate: Bearer resource_metadata="...", scope="..."`（MCP 规范路径）
 * 2. 工具结果的 `_meta["mcp/www_authenticate"]`（OpenAI Apps SDK / ChatGPT 约定，SEP-1489）
 *
 * 两者内部都是 RFC 6750 风格的 Bearer challenge 字符串。
 */
export interface McpAuthChallenge {
  raw: string;
  resourceMetadataUrl?: string;
  scope?: string;
  error?: string;
  errorDescription?: string;
}

function stripWrappingQuotes(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if ((first === "'" && last === "'") || (first === '"' && last === '"')) {
      return trimmed.slice(1, -1).trim();
    }
  }
  return trimmed;
}

export function parseMcpWwwAuthenticateHeader(
  header: string | null | undefined,
): McpAuthChallenge | null {
  if (!header) return null;
  const raw = stripWrappingQuotes(header);
  if (!/^bearer(?:\s|$)/i.test(raw)) return null;
  const params = new Map<string, string>();
  const paramPattern = /([a-zA-Z0-9_\-.]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s,]+))/g;
  for (const match of raw.matchAll(paramPattern)) {
    const key = match[1].toLowerCase();
    const value = (match[2] ?? match[3] ?? "").replace(/\\(["\\])/g, "$1");
    params.set(key, value);
  }
  return {
    raw,
    resourceMetadataUrl: params.get("resource_metadata"),
    scope: params.get("scope"),
    error: params.get("error"),
    errorDescription: params.get("error_description"),
  };
}

/** 从 MCP 工具结果中读取 `isError: true` + `_meta["mcp/www_authenticate"]` 挑战。 */
export function readMcpAuthChallenges(output: unknown): McpAuthChallenge[] {
  if (!output || typeof output !== "object") return [];
  const result = output as { isError?: unknown; _meta?: unknown };
  if (result.isError !== true) return [];
  if (!result._meta || typeof result._meta !== "object") return [];
  const rawValue = (result._meta as Record<string, unknown>)["mcp/www_authenticate"];
  const values = Array.isArray(rawValue) ? rawValue : [rawValue];
  const challenges: McpAuthChallenge[] = [];
  for (const value of values) {
    if (typeof value !== "string") continue;
    const challenge = parseMcpWwwAuthenticateHeader(value);
    if (challenge) challenges.push(challenge);
  }
  return challenges;
}
