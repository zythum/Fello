import { randomUUID } from "crypto";
import type { ToolSet } from "ai";
import { createMCPClient, type MCPClient } from "@ai-sdk/mcp";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ContentBlockSchema } from "@modelcontextprotocol/sdk/types.js";
import type { ContentBlock, ToolCall, ToolCallUpdate, ToolKind } from "@agentclientprotocol/sdk";
import type { McpServer } from "@agentclientprotocol/sdk";
import type { AgentClientProxy } from "./agent-client-proxy";
import { ensureToolPermission, type ToolPermissionMemory } from "./permission";
import { saveMcpMedia } from "../shared/node/mcp-media";
import { createMcpImageInbox, type McpImageInbox } from "../shared/node/mcp-image-inbox";
import { formatPurposeTitle } from "../shared/node/tool-title";
import { SEARCH_SERVER_NAME } from "../shared/zod/mcp-search-schema";
import { readProxyEnv } from "../shared/proxy-env";
import type { McpOAuthAdapter, McpOAuthUrlPresenter } from "../shared/node/mcp-oauth-adapter";

export type MCPSessionTools = {
  clients: MCPClient[];
  tools: ToolSet;
  /** Images the tools returned, waiting to be attached to the next model step. */
  images: McpImageInbox;
};

export type CreateMCPSessionToolsParams = {
  sessionId: string;
  mcpServers: McpServer[];
  cwd: string;
  /** Where images, audio and blobs the tools return are saved. */
  tempDir: string;
  getConnection: () => AgentClientProxy | null;
  permissionMemory?: ToolPermissionMemory;
  /** MCP OAuth 能力，由 backend 注入；不传则所有 server 按普通方式连接。 */
  oauth?: McpOAuthAdapter;
};

function sanitizeName(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function toHeaderRecord(headers: Array<{ name: string; value: string }>): Record<string, string> {
  return headers.reduce<Record<string, string>>((acc, header) => {
    if (!header.name) return acc;
    acc[header.name] = header.value;
    return acc;
  }, {});
}

function getServerUrl(server: McpServer): string | undefined {
  return "url" in server ? server.url : undefined;
}

function toEnvRecord(env: Array<{ name: string; value: string }>): Record<string, string> {
  return env.reduce<Record<string, string>>((acc, item) => {
    if (!item.name) return acc;
    acc[item.name] = item.value;
    return acc;
  }, {});
}

function inferToolKind(name: string): ToolKind {
  const normalized = name.toLowerCase();
  if (
    normalized.includes("read") ||
    normalized.includes("list") ||
    normalized.includes("search") ||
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
      clientName: "fello-api-agent",
      version: "0.1.0",
    });
  }
  // 稳定 ACP schema 的 McpServer 只有 http / sse 带 type 字段，其余（stdio）没有。
  // StdioClientTransport 只继承白名单 env（HOME/PATH/SHELL/TERM/USER 等），
  // HTTP_PROXY 等不会自动继承，必须从进程环境复制一份显式传下去。
  // 顺序：代理 env 在前，用户自定义 env 覆盖（per-server 定制优先）。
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
    clientName: "fello-api-agent",
    version: "0.1.0",
  });
}

async function closeClients(clients: MCPClient[]): Promise<void> {
  await Promise.all(clients.map((client) => client.close().catch(() => {})));
}

/** Title label for the built-in search server's tools that accept a `purpose`. */
const SEARCH_PURPOSE_LABELS: Record<string, string> = { grep: "Search", glob: "Find" };

function readPurpose(input: unknown): string | undefined {
  const purpose = (input as { purpose?: unknown } | null)?.purpose;
  return typeof purpose === "string" ? purpose : undefined;
}

/**
 * 经 ACP elicitation（url 模式）请用户确认打开授权页。
 * 带上 sessionId（工具调用时还有 toolCallId），client 据此弹确认卡片。
 */
function createUrlPresenter(
  connection: AgentClientProxy,
  sessionId: string,
  toolCallId?: string,
): McpOAuthUrlPresenter {
  return async ({ url, message }) => {
    const response = await connection.createElicitation({
      sessionId,
      toolCallId: toolCallId ?? null,
      mode: "url",
      elicitationId: randomUUID(),
      message,
      url,
    });
    return response.action === "accept" || response.action === "decline"
      ? response.action
      : "cancel";
  };
}

export async function createMCPSessionTools(
  params: CreateMCPSessionToolsParams,
): Promise<MCPSessionTools> {
  const images = createMcpImageInbox();
  if (params.mcpServers.length === 0) {
    return { clients: [], tools: {}, images };
  }

  const clients: MCPClient[] = [];
  const connected: Array<{ client: MCPClient; server: McpServer }> = [];
  // 需要 OAuth 授权而被跳过的 server：不阻塞会话，但注册占位工具告知模型原因。
  const skippedForOAuth: Array<{ server: McpServer; index: number }> = [];
  try {
    for (const [index, server] of params.mcpServers.entries()) {
      const ref = { name: server.name, url: getServerUrl(server) };
      try {
        let client: MCPClient;
        try {
          client = await createClient(server, params.cwd, params.oauth);
        } catch (error) {
          // server 需要 OAuth 授权：有 ACP 连接时先经 elicitation 弹卡片完成授权，再重试连接一次。
          const connection = params.getConnection();
          if (!params.oauth || !connection || !params.oauth.skipOnFailure(ref, error)) {
            throw error;
          }
          const authorized = await params.oauth.authorize(ref, {
            presentUrl: createUrlPresenter(connection, params.sessionId),
          });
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

    const allTools: ToolSet = {};

    for (let i = 0; i < connected.length; i++) {
      const { client, server } = connected[i];
      const prefix = sanitizeName(server.name || `server_${i + 1}`) || `server_${i + 1}`;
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
        skippedForOAuth.push({ server, index: params.mcpServers.indexOf(server) });
        await client.close().catch(() => {});
        continue;
      }
      params.oauth?.reportConnected({ name: server.name, url: getServerUrl(server) });
      const { serverTools, definitions } = loaded;
      const definitionsByName = new Map(definitions.tools.map((item) => [item.name, item]));

      for (const [toolName, toolDef] of Object.entries(serverTools)) {
        const qualifiedName = `mcp_${prefix}__${toolName}`;
        const details = definitionsByName.get(toolName);
        const title = details?.title || `Running: @${server.name}/${toolName}`;
        const kind = inferToolKind(toolName);

        if (typeof toolDef.execute !== "function") {
          allTools[qualifiedName] = toolDef;
          continue;
        }
        allTools[qualifiedName] = {
          ...toolDef,
          execute: async (input, options) => {
            const connection = params.getConnection();
            if (!connection) {
              throw new Error("ACP connection is not available.");
            }

            const toolCallId = options.toolCallId;

            // The built-in search server's grep/glob take a model-written `purpose` for the chat
            // title only. The approval request keeps the real title, so it must not pick up the
            // purpose as its sub title either.
            const purposeLabel =
              server.name === SEARCH_SERVER_NAME ? SEARCH_PURPOSE_LABELS[toolName] : undefined;

            let subTitle = "";
            if (typeof input === "string") {
              subTitle = input;
            } else if (input && typeof input === "object") {
              for (const key in input) {
                const value = input[key];
                if (typeof value !== "string" || (purposeLabel && key === "purpose")) {
                  continue;
                }
                if (value.length > 5 && value.length > subTitle.length) {
                  subTitle = value;
                }
              }
            }
            if (subTitle) {
              subTitle = " " + subTitle;
            }
            const toolTitle = `${title}${subTitle}`;
            const toolCall: ToolCall = {
              toolCallId,
              title: toolTitle,
              kind,
              status: "in_progress",
              rawInput: input,
            };
            const displayCall: ToolCall = purposeLabel
              ? {
                  ...toolCall,
                  title: formatPurposeTitle(purposeLabel, readPurpose(input), toolTitle),
                }
              : toolCall;

            await connection.sessionUpdate({
              sessionId: params.sessionId,
              update: {
                sessionUpdate: "tool_call",
                ...displayCall,
              },
            });
            await ensureToolPermission(
              connection,
              params.sessionId,
              toolCall,
              params.permissionMemory,
            );

            try {
              const run = () => toolDef.execute(input, options);
              const output: any = params.oauth
                ? await params.oauth.executeWithOAuth(
                    { name: server.name, url: getServerUrl(server) },
                    run,
                    {
                      abortSignal: options.abortSignal,
                      // 授权页确认走 ACP elicitation（url 模式）：带上会话与当前工具调用，client 据此弹确认卡片。
                      presentUrl: createUrlPresenter(connection, params.sessionId, toolCallId),
                    },
                  )
                : await run();

              const contents: any[] = [];
              if (
                typeof output === "string" ||
                typeof output === "boolean" ||
                typeof output === "number"
              ) {
                contents.push(output);
              } else if (typeof output === "object" && output && output.content) {
                if (Array.isArray(output.content) && output.content.length > 0) {
                  contents.push(...output.content);
                } else if (output.content) {
                  contents.push(output.content);
                }
              }

              if (connection && toolCallId) {
                const toolCallComplateUpdate: ToolCallUpdate = {
                  toolCallId,
                  status: output?.isError ? "failed" : "completed",
                  content: contents.map((content) => {
                    let contentBlock: ContentBlock;
                    if (ContentBlockSchema.safeParse(content).success) {
                      contentBlock = content;
                    } else {
                      if (typeof content === "object" && content) {
                        try {
                          contentBlock = {
                            type: "text",
                            text: JSON.stringify(content),
                          };
                        } catch (err) {
                          contentBlock = {
                            type: "text",
                            text: "",
                          };
                          console.warn("[MCP] Parse ContentBlock Error", err);
                        }
                      } else {
                        contentBlock = {
                          type: "text",
                          text: String(content),
                        };
                      }
                    }
                    return {
                      type: "content" as const,
                      content: contentBlock,
                    };
                  }),
                };
                await connection.sessionUpdate({
                  sessionId: params.sessionId,
                  update: {
                    sessionUpdate: "tool_call_update",
                    ...toolCallComplateUpdate,
                  },
                });
              }
              // The UI above shows the original result. What goes back to the model keeps no
              // base64: the media is saved to a file and the result names its path.
              return await saveMcpMedia(output, {
                directory: params.tempDir,
                toolCallId,
                onImage: images.push,
              });
            } catch (error) {
              if (connection && toolCallId) {
                const errorText = error instanceof Error ? error.message : String(error);
                const toolCallErrorUpdate: ToolCallUpdate = {
                  toolCallId,
                  status: "failed",
                  rawOutput: { error: errorText },
                  content: [
                    {
                      type: "content",
                      content: {
                        type: "text",
                        text: errorText,
                      },
                    },
                  ],
                };
                await connection.sessionUpdate({
                  sessionId: params.sessionId,
                  update: {
                    sessionUpdate: "tool_call_update",
                    ...toolCallErrorUpdate,
                  },
                });
              }
              throw error;
            }
          },
        };
      }
    }

    for (const { server, index } of skippedForOAuth) {
      if (!params.oauth) break;
      const prefix = sanitizeName(server.name || `server_${index + 1}`) || `server_${index + 1}`;
      allTools[`mcp_${prefix}__authorization_required`] = params.oauth.createRequiredTool(
        server.name,
      );
    }

    return {
      clients,
      tools: allTools,
      images,
    };
  } catch (error) {
    await closeClients(clients);
    throw error;
  }
}

export async function closeMCPSessionTools(session: MCPSessionTools): Promise<void> {
  await closeClients(session.clients);
}
