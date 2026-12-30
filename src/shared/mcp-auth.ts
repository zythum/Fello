/**
 * 判断 MCP server 的 headers 里是否配置了静态 `Authorization`。
 *
 * 与 Claude Code / CodeBuddy 保持一致：只要显式给出了 `Authorization`
 * （header 名大小写不敏感，值为非空字符串），就把它当作该 server 的凭证，
 * 不再走 MCP OAuth 的发现 / 授权流程。
 */
export function hasStaticAuthorizationHeader(headers: Record<string, string> | undefined): boolean {
  if (!headers) return false;
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() !== "authorization") continue;
    if (value.trim() !== "") return true;
  }
  return false;
}
