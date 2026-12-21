import { jsonSchema, tool, type Tool } from "ai";

/**
 * OAuth server 需要授权而被跳过时，注册这个占位工具，让模型（和用户）知道原因，
 * 而不是该 server 的工具悄悄消失。
 */
export function createMcpOAuthRequiredTool(serverName: string): Tool {
  return tool({
    description:
      `The MCP server "${serverName}" requires OAuth authorization, so its tools are ` +
      `unavailable in this session. Call this tool to see how to fix it.`,
    inputSchema: jsonSchema({ type: "object", properties: {}, additionalProperties: false }),
    execute: async () =>
      `MCP server "${serverName}" is not authorized. Ask the user to open Settings → MCP, ` +
      `click "Authorize" on "${serverName}", and then start a new session.`,
  });
}
