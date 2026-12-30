import type { McpServer } from "@agentclientprotocol/sdk";
import type { BackendContext } from "../types";
import type { Feature, ProjectInfo } from "../../shared/schema";
import { ALL_FEATURES } from "../../shared/constants";
import type { FeatureModules } from "../feature-modules";
import { buildMcpHeadersWithOAuthToken, prepareMcpOAuthHeadersForStdioAgents } from "../mcp-oauth";

export async function buildMcpServersConfig(
  sessionMcpIds: string[],
  options: { project: ProjectInfo; socketPath: string | null; features?: Feature[] },
  ctx: BackendContext,
  deps: FeatureModules,
): Promise<McpServer[]> {
  const { project, socketPath, features = ALL_FEATURES } = options;
  const servers: McpServer[] = [];

  // Toolbox is always loaded (not a user-configurable feature)
  if (socketPath) {
    servers.push(deps.toolbox.buildToolboxMcpServer({ projectDir: project.cwd, socketPath }));
  }

  if (socketPath && features.includes("skills")) {
    servers.push(deps.skills.buildSkillsMcpServer({ projectDir: project.cwd, socketPath }));
  }

  if (socketPath && features.includes("search")) {
    servers.push(deps.search.buildSearchMcpServer({ projectDir: project.cwd, socketPath }));
  }

  if (socketPath && features.includes("image_generation")) {
    servers.push(
      deps.imageGeneration.buildImageGenerationMcpServer({ projectDir: project.cwd, socketPath }),
    );
  }

  if (socketPath && features.includes("memory")) {
    servers.push(deps.memory.buildMemoryMcpServer({ projectDir: project.cwd, socketPath }));
  }

  if (socketPath && features.includes("ask_user")) {
    servers.push(deps.askUser.buildAskUserMcpServer({ projectDir: project.cwd, socketPath }));
  }

  if (socketPath && features.includes("share_to_user")) {
    servers.push(
      deps.shareToUser.buildShareToUserMcpServer({ projectDir: project.cwd, socketPath }),
    );
  }

  const globalSettings = ctx.storage.getSettings();
  // stdio agent 自己拿不到 Fello 的 OAuth 凭证：会话建立前先为每个 server 准备好
  // `Authorization` 头（必要时刷新 / 走授权流程），再随 headers 一起交给 agent。
  const oauthTokens = await prepareMcpOAuthHeadersForStdioAgents(sessionMcpIds);
  for (const id of sessionMcpIds) {
    const config = globalSettings.mcpServers?.find((s) => s.id === id);
    if (config) {
      if (config.type === "stdio") {
        servers.push({
          name: id,
          command: config.command,
          args: config.args,
          env: Object.entries(config.env).map(([k, v]) => ({ name: k, value: v })),
        });
      } else if (config.type === "http") {
        servers.push({
          type: "http",
          name: id,
          url: config.url,
          headers: buildMcpHeadersWithOAuthToken(config.headers, oauthTokens.get(id)),
        });
      } else if (config.type === "sse") {
        servers.push({
          type: "sse",
          name: id,
          url: config.url,
          headers: buildMcpHeadersWithOAuthToken(config.headers, oauthTokens.get(id)),
        });
      }
    }
  }
  return servers;
}
