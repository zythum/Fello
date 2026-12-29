import type { ToolSet } from "ai";
import { createMCPClient, type MCPClient } from "@ai-sdk/mcp";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { ToolKind } from "@agentclientprotocol/sdk";
import type { McpServer } from "@agentclientprotocol/sdk";
import { saveMcpMedia } from "../shared/node/mcp-media";
import { createMcpImageInbox, type McpImageInbox } from "../shared/node/mcp-image-inbox";
import { readProxyEnv } from "../shared/proxy-env";
import type { McpOAuthAdapter, McpOAuthUrlPresenter } from "../shared/node/mcp-oauth-adapter";
import type { ToolUpdateSender } from "./tool-updates";

export type AssistantMcpTools = {
  clients: MCPClient[];
  tools: ToolSet;
  /** Images the tools returned, waiting to be attached to the next model step. */
  images: McpImageInbox;
  /** OAuth servers skipped because they need authorization (each has a placeholder tool). */
  skippedForOAuth: McpServer[];
};

export type CreateAssistantMcpToolsParams = {
  servers: McpServer[];
  cwd: string;
  /** Where images, audio and blobs the tools return are saved. */
  tempDir: string;
  sendUpdate: ToolUpdateSender;
  /** MCP OAuth 能力，由 backend 注入；不传则所有 server 按普通方式连接。 */
  oauth?: McpOAuthAdapter;
  /** 经 ACP elicitation（url 模式）请用户确认打开授权页；不传时退回 Fello 私有事件。 */
  presentUrl?: McpOAuthUrlPresenter;
};

const MAX_TOOL_SUMMARY_CHARS = 2_000;

function sanitizeName(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function toHeaderRecord(headers: Array<{ name: string; value: string }>): Record<string, string> {
  return headers.reduce<Record<string, string>>((acc, header) => {
    if (header.name) acc[header.name] = header.value;
    return acc;
  }, {});
}

function getServerUrl(server: McpServer): string | undefined {
  return "url" in server ? server.url : undefined;
}

function toEnvRecord(env: Array<{ name: string; value: string }>): Record<string, string> {
  return env.reduce<Record<string, string>>((acc, item) => {
    if (item.name) acc[item.name] = item.value;
    return acc;
  }, {});
}

function inferToolKind(name: string): ToolKind {
  const normalized = name.toLowerCase();
  if (
    normalized.includes("read") ||
    normalized.includes("list") ||
    normalized.includes("search") ||
    normalized.includes("fetch") ||
    normalized.includes("grep") ||
    normalized.includes("glob")
  ) {
    return "read";
  }
  if (
    normalized.includes("write") ||
    normalized.includes("edit") ||
    normalized.includes("update")
  ) {
    return "edit";
  }
  if (normalized.includes("run") || normalized.includes("exec") || normalized.includes("command")) {
    return "execute";
  }
  return "other";
}

async function createClient(
  server: McpServer,
  cwd: string,
  oauth: McpOAuthAdapter | undefined,
): Promise<MCPClient> {
  if ("type" in server && (server.type === "http" || server.type === "sse")) {
    return createMCPClient({
      transport: {
        type: server.type,
        url: server.url,
        headers: toHeaderRecord(server.headers),
        ...oauth?.transportOptions({ name: server.name, url: server.url }),
      },
      clientName: "fello-personal-assistant",
      version: "0.1.0",
    });
  }
  // 稳定 ACP schema 的 McpServer 只有 http / sse 带 type 字段，其余（stdio）没有。
  // StdioClientTransport 只继承白名单 env，代理变量必须显式传下去；用户自定义 env 优先。
  return createMCPClient({
    transport: new StdioClientTransport({
      command: server.command,
      args: server.args,
      env: {
        ...readProxyEnv(process.env),
        ...toEnvRecord(server.env),
      },
      cwd,
    }),
    clientName: "fello-personal-assistant",
    version: "0.1.0",
  });
}

async function closeClients(clients: MCPClient[]): Promise<void> {
  await Promise.all(clients.map((client) => client.close().catch(() => {})));
}

function truncate(text: string): string {
  return text.length > MAX_TOOL_SUMMARY_CHARS ? `${text.slice(0, MAX_TOOL_SUMMARY_CHARS)}…` : text;
}

function extractText(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return null;
  const item = value as { type?: unknown; text?: unknown; content?: unknown };
  if (item.type === "text" && typeof item.text === "string") return item.text;
  if (typeof item.content === "string") return item.content;
  return null;
}

function summarizeOutput(output: unknown): string {
  if (typeof output === "string") return truncate(output);
  if (output && typeof output === "object") {
    const content = (output as { content?: unknown }).content;
    if (Array.isArray(content)) {
      const text = content
        .map(extractText)
        .filter((part): part is string => typeof part === "string" && part.length > 0)
        .join("\n");
      if (text) return truncate(text);
    }
    const text = extractText(content);
    if (text) return truncate(text);
    try {
      return truncate(JSON.stringify(output));
    } catch {
      return "";
    }
  }
  return output == null ? "" : truncate(String(output));
}

/**
 * Connects the assistant's selected MCP servers and returns their tools under
 * `mcp_<server>__<tool>` names. Tool calls are reported through the same ACP
 * notifications used by the assistant's built-in tools.
 */
export async function createAssistantMcpTools(
  params: CreateAssistantMcpToolsParams,
): Promise<AssistantMcpTools> {
  const images = createMcpImageInbox();
  if (params.servers.length === 0) return { clients: [], tools: {}, images, skippedForOAuth: [] };

  const clients: MCPClient[] = [];
  const connected: Array<{ client: MCPClient; server: McpServer }> = [];
  // 需要 OAuth 授权而被跳过的 server：不阻塞助理，但注册占位工具告知模型原因。
  const skippedForOAuth: Array<{ server: McpServer; index: number }> = [];
  try {
    for (const [index, server] of params.servers.entries()) {
      const ref = { name: server.name, url: getServerUrl(server) };
      try {
        let client: MCPClient;
        try {
          client = await createClient(server, params.cwd, params.oauth);
        } catch (error) {
          // server 需要 OAuth 授权：先经 elicitation 弹卡片完成授权，再重试连接一次。
          if (!params.oauth || !params.presentUrl || !params.oauth.skipOnFailure(ref, error)) {
            throw error;
          }
          const authorized = await params.oauth.authorize(ref, { presentUrl: params.presentUrl });
          if (!authorized) throw error;
          client = await createClient(server, params.cwd, params.oauth);
        }
        clients.push(client);
        connected.push({ client, server });
      } catch (error) {
        if (params.oauth?.skipOnFailure(ref, error)) {
          skippedForOAuth.push({ server, index });
          continue;
        }
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(`Failed to connect MCP server "${server.name}": ${reason}`);
      }
    }

    const tools: ToolSet = {};
    for (let index = 0; index < connected.length; index += 1) {
      const { client, server } = connected[index];
      const prefix = sanitizeName(server.name || `server_${index + 1}`) || `server_${index + 1}`;
      const loaded = await Promise.all([client.tools(), client.listTools()]).then(
        ([serverTools, definitions]) => ({ serverTools, definitions }),
        (error) => {
          if (
            params.oauth?.skipOnFailure({ name: server.name, url: getServerUrl(server) }, error)
          ) {
            return null;
          }
          throw error;
        },
      );
      if (!loaded) {
        skippedForOAuth.push({ server, index: params.servers.indexOf(server) });
        await client.close().catch(() => {});
        continue;
      }
      params.oauth?.reportConnected({ name: server.name, url: getServerUrl(server) });
      const { serverTools, definitions } = loaded;
      const definitionsByName = new Map(definitions.tools.map((item) => [item.name, item]));

      for (const [toolName, toolDef] of Object.entries(serverTools)) {
        const qualifiedName = `mcp_${prefix}__${toolName}`;
        const execute = toolDef.execute;
        if (typeof execute !== "function") {
          tools[qualifiedName] = toolDef;
          continue;
        }
        const title = definitionsByName.get(toolName)?.title || `${server.name}/${toolName}`;
        const kind = inferToolKind(toolName);

        tools[qualifiedName] = {
          ...toolDef,
          execute: async (input, options) => {
            const toolCallId = options.toolCallId;
            await params.sendUpdate({
              sessionUpdate: "tool_call",
              toolCallId,
              title,
              kind,
              status: "in_progress",
              rawInput: input,
            });
            try {
              const run = () => execute(input, options);
              const rawOutput = params.oauth
                ? await params.oauth.executeWithOAuth(
                    { name: server.name, url: getServerUrl(server) },
                    run,
                    { abortSignal: options.abortSignal, presentUrl: params.presentUrl },
                  )
                : await run();
              const output = await saveMcpMedia(rawOutput, {
                directory: params.tempDir,
                toolCallId,
                onImage: images.push,
              });
              const failed =
                !!output &&
                typeof output === "object" &&
                (output as { isError?: unknown }).isError === true;
              await params.sendUpdate({
                sessionUpdate: "tool_call_update",
                toolCallId,
                status: failed ? "failed" : "completed",
                content: [
                  {
                    type: "content",
                    content: { type: "text", text: summarizeOutput(output) },
                  },
                ],
              });
              return output;
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              await params.sendUpdate({
                sessionUpdate: "tool_call_update",
                toolCallId,
                status: "failed",
                content: [{ type: "content", content: { type: "text", text: message } }],
              });
              throw error;
            }
          },
        };
      }
    }

    for (const { server, index } of skippedForOAuth) {
      if (!params.oauth) break;
      const prefix = sanitizeName(server.name || `server_${index + 1}`) || `server_${index + 1}`;
      tools[`mcp_${prefix}__authorization_required`] = params.oauth.createRequiredTool(server.name);
    }

    return { clients, tools, images, skippedForOAuth: skippedForOAuth.map((item) => item.server) };
  } catch (error) {
    await closeClients(clients);
    throw error;
  }
}

export async function closeAssistantMcpTools(session: AssistantMcpTools): Promise<void> {
  await closeClients(session.clients);
}
