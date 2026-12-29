import { randomUUID } from "crypto";
import { readFileSync, statSync } from "fs";
import { join } from "path";
import {
  isStepCount,
  streamText,
  generateText,
  type ModelMessage,
  type ProviderMetadata,
  type StepResult,
  type ToolSet,
} from "ai";
import type {
  AvailableCommand,
  CancelNotification,
  CloseSessionRequest,
  CloseSessionResponse,
  DeleteSessionRequest,
  DeleteSessionResponse,
  InitializeRequest,
  InitializeResponse,
  LoadSessionRequest,
  LoadSessionResponse,
  NewSessionRequest,
  NewSessionResponse,
  PromptRequest,
  PromptResponse,
  ResumeSessionRequest,
  ResumeSessionResponse,
  SessionConfigOption,
  SetSessionConfigOptionRequest,
  SetSessionConfigOptionResponse,
  UsageUpdate,
} from "@agentclientprotocol/sdk";
import { PROTOCOL_VERSION } from "@agentclientprotocol/sdk";
import type { AgentContext } from "@agentclientprotocol/sdk";
import { AgentClientProxy } from "./agent-client-proxy";
import type {
  ApiAgentInfo,
  ModelInfo,
  SessionModelState,
  SessionTokenBreakdown,
  SessionTokenUsageData,
} from "../shared/schema";
import { applyModelIdTemplate } from "../shared/model-id";
import { MODEL_LIST_CACHE_TTL_MS, MODEL_LIST_TIMEOUT_MS } from "../shared/constants";
import { closeACPClientTools } from "./acp-client-tools";
import { closeMCPSessionTools } from "./mcp-tools";
import { createSessionState, type SessionState } from "./session-state";
import {
  appendPersistedSessionHistory,
  deletePersistedSessionDirectory,
  loadPersistedSessionHistory,
  loadPersistedSessionState,
  savePersistedSessionHistory,
  savePersistedSessionState,
  sessionTempDir,
} from "./storage";
import { BASE_SYSTEM_PROMPT } from "./system-prompts";
import {
  buildSafeUserMessage,
  buildStepLimitNotice,
  describeRequestFailure,
  emptyReplyError,
  trimUnfinishedTurnTail,
} from "../shared/node/agent-utils";
import { ensureTempDir, tempDirPrompt } from "../shared/node/temp-dir";
import type { McpOAuthAdapter } from "../shared/node/mcp-oauth-adapter";
import type { ApiLanguageModel } from "./api-language-model";
import { createSubagentTool } from "./subagent-tool";
import { createImageTools } from "./image-tools";
import { createSessionTitleTool, SESSION_TITLE_PROMPT } from "./session-title-tool";
import {
  embeddedResourceToFilePart,
  audioContentToFilePart,
  filePartToEmbeddedResourceResource,
  imageContentToImagePart,
  resourceLinkToFilePart,
  textContentToTextPart,
} from "./utils";
import {
  buildStepBreakdown,
  estimateInputComposition,
  serializeMessagesForCounting,
} from "./token-breakdown";

const MODEL_CONFIG_ID = "model";
const THOUGHT_LEVEL_CONFIG_ID = "thought_level";
/** 默认思考级别：不向 provider 传 reasoningEffort，由服务端决定。 */
export const DEFAULT_THOUGHT_LEVEL = "auto";
const THOUGHT_LEVEL_OPTIONS = [
  { value: "auto", name: "Auto" },
  { value: "max", name: "Max" },
  { value: "high", name: "High" },
  { value: "low", name: "Low" },
];

/** Default context window tokens when none is configured. */
const DEFAULT_CONTEXT_WINDOW_TOKENS = 128_000;

function buildWorkspaceSystemPrompt(
  cwd: string,
  additionalDirectories: string[],
  tempDir: string,
): string {
  const extras =
    additionalDirectories.length > 0
      ? ` Additional workspace roots: ${additionalDirectories.join(", ")}.`
      : "";
  const workspacePrompt = `Current session working directory (cwd): ${cwd}.${extras} Use this as the default base path for relative paths. ${tempDirPrompt(tempDir)}`;

  // Temporal & environment context — LLMs often hallucinate the current time.
  // Only the date is injected: precise time changes every second and would
  // defeat prompt caching; it's available via the toolbox time tool.
  const now = new Date();
  const dateStr = now.toLocaleDateString("en-CA"); // YYYY-MM-DD format
  const weekday = now.toLocaleDateString("en-US", { weekday: "long" });
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const timezoneOffset = -now.getTimezoneOffset();
  const offsetSign = timezoneOffset >= 0 ? "+" : "-";
  const offsetHours = String(Math.floor(Math.abs(timezoneOffset) / 60)).padStart(2, "0");
  const offsetMinutes = String(Math.abs(timezoneOffset) % 60).padStart(2, "0");
  const utcOffset = `UTC${offsetSign}${offsetHours}:${offsetMinutes}`;
  const platform = process.platform; // darwin, linux, win32

  const envContext = `Date: ${dateStr} (${weekday})
Timezone: ${timezone} (${utcOffset})
Platform: ${platform}`;

  let prompt = `${BASE_SYSTEM_PROMPT}\n\n${workspacePrompt}\n\n${envContext}`;

  // Load project-level AGENTS.md if present (skip if > 50 KB)
  try {
    const agentsMdPath = join(cwd, "AGENTS.md");
    if (statSync(agentsMdPath).size <= 50 * 1024) {
      const agentsMd = readFileSync(agentsMdPath, "utf-8").trim();
      if (agentsMd) {
        prompt += `\n\n<project_conventions>\n${agentsMd}\n</project_conventions>`;
      }
    }
  } catch {
    // File doesn't exist or unreadable — skip silently
  }

  return prompt;
}

type OpenAICompatibleModelsResponse = {
  data?: Array<Record<string, unknown>>;
};
function isOpenAICompatibleModelsResponse(value: unknown): value is OpenAICompatibleModelsResponse {
  if (!value || typeof value !== "object") return false;
  const maybe = value as { data?: unknown };
  if (maybe.data === undefined) return true;
  return Array.isArray(maybe.data);
}

/** 单轮对话允许的最大模型步数。 */
const MAX_STEPS_PER_TURN = 512;
/** 剩余步数不超过该值时，每一步都带一条剩余步数提醒；最后一步禁用工具。 */
const STEP_LIMIT_WARNING_STEPS = 16;

const AGENT_DESCRIPTION = "Fello/0.1.1 CodeAgent ApiAgent opencode codex";

const AVAILABLE_COMMANDS: AvailableCommand[] = [
  { name: "compact", description: "Compress conversation context" },
];

/** /compact 命令使用的压缩提示词（同时用于 token 用量估算）。 */
const COMPACT_PROMPT = `Compress the conversation into a structured markdown summary.
 Include: key decisions, code changes (with file paths),
 technical context, and pending tasks.
 Use headings and bullet points for clarity.
 Detect the user's commonly used language from the conversation history and respond in that language.
 Output only the summary.`;

/** 构造 /compact 写入历史的摘要消息（role:"user" + 显式标签包裹）。 */
function buildCompactSummaryMessage(summary: string): ModelMessage {
  return {
    role: "user",
    content: `<previous_conversation_summary>
This session continues from a previous conversation that ran out of context.
The summary below covers the earlier portion of the conversation.

${summary}
</previous_conversation_summary>`,
  };
}

/**
 * 进程内 API Agent 的共享实现（ACP Agent 接口）：会话、历史、工具、流式输出与
 * Token 统计都在这里，协议相关的部分由子类提供：
 * - `OpenaiCompatibleAgent`：Chat Completions（@ai-sdk/openai-compatible）
 * - `OpenResponsesAgent`：Open Responses 协议（@ai-sdk/open-responses）
 *
 * 子类只负责模型工厂与请求级 providerOptions（两种协议的命名空间不同）。
 */
export abstract class ApiAgent {
  private sessions = new Map<string, SessionState>();
  private connection: AgentClientProxy | null = null;
  private mcpOAuth: McpOAuthAdapter | undefined;
  private agentId: string;
  private baseUrl: string;
  private apiKey: string;
  private headers: Record<string, string>;
  private contextWindowTokens: number;
  private modelIdTemplate: string | undefined;
  private userModels: string[] | undefined;
  private modelsCache: SessionModelState | null = null;
  private modelsFetchedAt = 0;
  private modelsPending: Promise<SessionModelState> | null = null;
  /** 客户端是否声明了 ACP `subagents` 能力；没有就不发 subagent_update / session_message。 */
  private clientSupportsSubagents = false;
  /**
   * 进程内 token 用量上报回调（Fello 私有旁路，不走 ACP 协议）：
   * 每轮（含 compact）结束、prompt 响应返回前调用，后端据此写 token-usage.jsonl 供「查看明细」。
   */
  private tokenUsageReporter: ((sessionId: string, usage: SessionTokenUsageData) => void) | null =
    null;

  protected constructor(options: ApiAgentInfo) {
    this.baseUrl = options.baseUrl;
    this.apiKey = options.apiKey;
    this.agentId = options.id;
    this.headers = options.headers || {};
    this.contextWindowTokens = options.contextWindowTokens ?? DEFAULT_CONTEXT_WINDOW_TOKENS;
    this.modelIdTemplate = options.modelIdTemplate;
    this.userModels = options.models;
  }

  /** 请求头：统一带 Fello 的 User-Agent，再合并用户自定义头。 */
  protected requestHeaders(): Record<string, string> {
    return { "User-Agent": AGENT_DESCRIPTION, ...this.headers };
  }

  /** 按模型 ID 创建当前协议的语言模型实例。 */
  protected abstract createModel(modelId: string): ApiLanguageModel;

  /** 会话 thought level → 请求级 providerOptions。 */
  protected abstract buildReasoningProviderOptions(
    thoughtLevel: string | undefined,
  ): ProviderMetadata | undefined;

  /** 标题生成请求的 providerOptions：尽量压低推理开销。 */
  protected abstract buildTitleProviderOptions(): ProviderMetadata;

  /** 标题生成请求的输出上限（推理型协议要给推理留预算）。 */
  protected abstract get titleMaxOutputTokens(): number;

  setConnection(ctx: AgentContext): void {
    this.connection = new AgentClientProxy(ctx);
  }

  /** 由 backend 注入 MCP OAuth 能力；不注入则 OAuth server 按普通 http/sse 连接。 */
  setMcpOAuth(adapter: McpOAuthAdapter): void {
    this.mcpOAuth = adapter;
  }

  /** 由 backend 注入进程内 token 用量上报回调（仅进程内 api-agent 使用，不走 ACP 协议）。 */
  setTokenUsageReporter(reporter: (sessionId: string, usage: SessionTokenUsageData) => void): void {
    this.tokenUsageReporter = reporter;
  }

  async initialize(request: InitializeRequest): Promise<InitializeResponse> {
    this.clientSupportsSubagents = request.clientCapabilities?.subagents != null;
    return {
      protocolVersion: PROTOCOL_VERSION,
      agentInfo: {
        name: AGENT_DESCRIPTION,
        version: "0.1.0",
      },
      agentCapabilities: {
        mcpCapabilities: {
          http: true,
          sse: true,
        },
        loadSession: true,
        promptCapabilities: {
          image: true,
          audio: true,
          embeddedContext: true,
        },
        sessionCapabilities: {
          additionalDirectories: {},
          close: {},
          resume: {},
          delete: {},
        },
      },
    };
  }

  async authenticate() {
    return;
  }

  private toSessionModelState(models: ModelInfo[]): SessionModelState {
    const availableModels = models;
    return {
      currentModelId: availableModels[0]?.modelId || "",
      availableModels,
    };
  }

  private async fetchModels(): Promise<SessionModelState> {
    const response = await fetch(`${this.baseUrl.replace(/\/+$/, "")}/models`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
        ...this.headers,
      },
      // 上游挂起时不能让模型列表卡住会话配置（新建/加载会话都会走这里）。
      signal: AbortSignal.timeout(MODEL_LIST_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`List models failed: ${response.status} ${response.statusText}`);
    }
    const payloadRaw: unknown = await response.json();
    const payload: OpenAICompatibleModelsResponse = isOpenAICompatibleModelsResponse(payloadRaw)
      ? payloadRaw
      : {};
    const entries = Array.isArray(payload.data) ? payload.data : [];
    const models: ModelInfo[] = entries
      .map((item) => {
        if (typeof item?.id !== "string" || item.id.trim().length === 0) return null;
        const rawId = item.id.trim();
        const modelId = this.modelIdTemplate
          ? applyModelIdTemplate(this.modelIdTemplate, item)
          : rawId;
        if (!modelId.trim()) return null;
        return { modelId, name: modelId };
      })
      .filter((item): item is ModelInfo => item !== null);
    return this.toSessionModelState(models);
  }

  private async getModels(forceRefresh = false): Promise<SessionModelState> {
    // If user has manually configured models, use them directly
    if (this.userModels && this.userModels.length > 0) {
      const models: ModelInfo[] = this.userModels.map((id) => ({ modelId: id, name: id }));
      return this.toSessionModelState(models);
    }

    const isCacheValid =
      !forceRefresh &&
      this.modelsCache &&
      Date.now() - this.modelsFetchedAt < MODEL_LIST_CACHE_TTL_MS;
    if (isCacheValid && this.modelsCache) {
      return this.modelsCache;
    }
    if (this.modelsPending) {
      return this.modelsPending;
    }
    this.modelsPending = this.fetchModels()
      .then((state) => {
        // 只缓存真正拿到模型的结果：把失败缓存下来会让界面在 TTL 内一直「没有可用模型」。
        if (state.availableModels.length > 0) {
          this.modelsCache = state;
          this.modelsFetchedAt = Date.now();
        }
        return state;
      })
      .catch(() => this.toSessionModelState([]))
      .finally(() => {
        this.modelsPending = null;
      });
    return this.modelsPending;
  }

  private async buildConfigOptions(
    currentModelId: string | null,
    currentThoughtLevel?: string,
  ): Promise<SessionConfigOption[] | null> {
    const modelState = await this.getModels();
    if (modelState.availableModels.length === 0) return null;
    return [
      {
        id: MODEL_CONFIG_ID,
        category: "model",
        name: "Model",
        type: "select",
        currentValue:
          currentModelId || modelState.currentModelId || modelState.availableModels[0].modelId,
        options: modelState.availableModels.map((model) => ({
          value: model.modelId,
          name: model.name,
        })),
      },
      {
        id: THOUGHT_LEVEL_CONFIG_ID,
        category: "thought_level",
        name: "Thought Level",
        type: "select",
        currentValue: currentThoughtLevel || DEFAULT_THOUGHT_LEVEL,
        options: THOUGHT_LEVEL_OPTIONS,
      },
    ];
  }

  private async persistSessionState(session: SessionState): Promise<void> {
    try {
      await savePersistedSessionState({
        agentId: this.agentId,
        sessionId: session.id,
        modelId: session.modelId,
        allowedToolKinds: Array.from(session.allowedToolKinds),
        contextUsedTokens: session.contextUsedTokens,
        thoughtLevel: session.thoughtLevel,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`[ApiAgent] Failed to persist session state for ${session.id}: ${message}`);
    }
  }

  private async appendSessionHistory(
    sessionId: string,
    ...messages: ModelMessage[]
  ): Promise<void> {
    if (messages.length === 0) return;
    try {
      await appendPersistedSessionHistory({
        agentId: this.agentId,
        sessionId,
        messages,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`[ApiAgent] Failed to append session history for ${sessionId}: ${message}`);
    }
  }

  private async pushUsageUpdate(sessionId: string, usageUpdate: UsageUpdate): Promise<void> {
    if (!this.connection) return;
    await this.connection.sessionUpdate({
      sessionId,
      update: {
        sessionUpdate: "usage_update",
        ...usageUpdate,
      },
    });
  }

  private async pushAvailableCommands(
    sessionId: string,
    commands: AvailableCommand[],
  ): Promise<void> {
    if (!this.connection) return;
    await this.connection.sessionUpdate({
      sessionId,
      update: {
        sessionUpdate: "available_commands_update",
        availableCommands: commands,
      },
    });
  }

  /**
   * Build per-turn token breakdown metadata (best-effort).
   * Shared by normal prompts and slash commands (e.g. /compact).
   * Must never throw — breakdown is optional metadata that must not fail the prompt.
   */
  private async buildTokenBreakdown(params: {
    systemPrompt: string;
    tools: ToolSet;
    history: ReadonlyArray<ModelMessage>;
    userMessage: ModelMessage;
    steps: ReadonlyArray<StepResult<ToolSet>>;
  }): Promise<SessionTokenBreakdown> {
    try {
      const stepBreakdown = buildStepBreakdown(params.steps);
      const historyText = serializeMessagesForCounting(params.history);
      const userMessageText = serializeMessagesForCounting([params.userMessage]);
      const inputComposition = await estimateInputComposition({
        systemPrompt: params.systemPrompt,
        tools: params.tools,
        historyText,
        userMessageText,
        actualInputTokens: params.steps[0]?.usage.inputTokens ?? 0,
      });
      return {
        stepCount: params.steps.length,
        inputComposition,
        steps: stepBreakdown.steps,
        performance: stepBreakdown.performance,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`[ApiAgent] Failed to build token breakdown for a prompt: ${message}`);
      return {
        stepCount: params.steps.length,
        inputComposition: {
          systemPrompt: 0,
          toolsDefinition: { total: 0, perTool: [] },
          history: 0,
          userMessage: 0,
          userMessageText: "",
          estimatedTotal: 0,
          delta: 0,
        },
        steps: [],
        performance: { totalTimeMs: 0, effectiveOutputTokensPerSecond: 0 },
      };
    }
  }

  async newSession(params: NewSessionRequest): Promise<NewSessionResponse> {
    const modelState = await this.getModels();
    const sessionId = randomUUID();
    const modelId = modelState.currentModelId ?? modelState.availableModels[0]?.modelId ?? null;
    let sessionRef: SessionState | null = null;
    const session = await createSessionState({
      sessionId,
      cwd: params.cwd,
      additionalDirectories: params.additionalDirectories,
      mcpServers: params.mcpServers,
      modelId,
      thoughtLevel: DEFAULT_THOUGHT_LEVEL,
      getConnection: () => this.connection,
      oauth: this.mcpOAuth,
      onAllowedToolKindsChanged: async () => {
        if (!sessionRef) return;
        await this.persistSessionState(sessionRef);
      },
    });
    sessionRef = session;
    this.sessions.set(sessionId, session);
    await this.persistSessionState(session);
    // 消息不能推太早，等客户端连接就绪后再推送
    setTimeout(() => {
      this.pushAvailableCommands(sessionId, AVAILABLE_COMMANDS).catch(() => {});
    }, 500);
    return {
      sessionId,
      configOptions: await this.buildConfigOptions(modelId, session.thoughtLevel),
    };
  }

  async resumeSession(params: ResumeSessionRequest): Promise<ResumeSessionResponse> {
    const modelState = await this.getModels();
    const [persistedState, persistedHistory] = await Promise.all([
      loadPersistedSessionState({
        agentId: this.agentId,
        sessionId: params.sessionId,
      }),
      loadPersistedSessionHistory({
        agentId: this.agentId,
        sessionId: params.sessionId,
      }),
    ]);
    const previous = this.sessions.get(params.sessionId);
    if (previous) {
      throw new Error(
        `Session is already active: ${params.sessionId}. Close the active session before calling load/resume again.`,
      );
    }
    let sessionRef: SessionState | null = null;
    const active = await createSessionState({
      sessionId: params.sessionId,
      cwd: params.cwd,
      additionalDirectories: params.additionalDirectories,
      mcpServers: params.mcpServers,
      modelId:
        persistedState?.modelId ??
        modelState.currentModelId ??
        modelState.availableModels[0]?.modelId ??
        null,
      thoughtLevel: persistedState?.thoughtLevel ?? DEFAULT_THOUGHT_LEVEL,
      getConnection: () => this.connection,
      oauth: this.mcpOAuth,
      history: persistedHistory,
      allowedToolKinds: persistedState?.allowedToolKinds,
      onAllowedToolKindsChanged: async () => {
        if (!sessionRef) return;
        await this.persistSessionState(sessionRef);
      },
    });
    sessionRef = active;
    this.sessions.set(params.sessionId, active);
    const currentModelExists =
      !!active.modelId &&
      modelState.availableModels.some((model) => model.modelId === active.modelId);
    if (!currentModelExists) {
      active.modelId = modelState.currentModelId || null;
    }
    // Restore context usage from persisted state and notify client.
    const contextUsageUpdate = {
      used: persistedState?.contextUsedTokens ?? 0,
      size: this.contextWindowTokens,
    } satisfies UsageUpdate;
    active.contextUsedTokens = contextUsageUpdate.used;
    await this.persistSessionState(active);
    setTimeout(() => {
      this.pushUsageUpdate(params.sessionId, contextUsageUpdate).catch(() => {});
      this.pushAvailableCommands(params.sessionId, AVAILABLE_COMMANDS).catch(() => {});
    }, 500);
    return {
      configOptions: await this.buildConfigOptions(active.modelId, active.thoughtLevel),
    };
  }

  async loadSession(params: LoadSessionRequest): Promise<LoadSessionResponse> {
    return this.resumeSession(params);
  }

  async setSessionConfigOption(
    params: SetSessionConfigOptionRequest,
  ): Promise<SetSessionConfigOptionResponse> {
    const session = this.sessions.get(params.sessionId);
    if (!session) {
      return { configOptions: [] };
    }
    const value = "value" in params ? params.value : null;
    if (params.configId === MODEL_CONFIG_ID && typeof value === "string") {
      const modelState = await this.getModels();
      const isValidModel = modelState.availableModels.some((model) => model.modelId === value);
      if (!isValidModel) {
        throw new Error(`Unknown model: ${value}`);
      }
      session.modelId = value;
      await this.persistSessionState(session);
    }
    if (params.configId === THOUGHT_LEVEL_CONFIG_ID && typeof value === "string") {
      const isValid = THOUGHT_LEVEL_OPTIONS.some((o) => o.value === value);
      if (!isValid) throw new Error(`Unknown thought level: ${value}`);
      session.thoughtLevel = value;
      await this.persistSessionState(session);
    }
    return {
      configOptions: (await this.buildConfigOptions(session.modelId, session.thoughtLevel)) || [],
    };
  }

  private extractSlashCommand(params: PromptRequest): { command: string; content: string } | null {
    const first = params.prompt[0];
    if (first?.type === "text" && first.text.trim().startsWith("/")) {
      const text = first.text.trim();
      const spaceIdx = text.indexOf(" ");
      if (spaceIdx === -1) return { command: text.slice(1), content: "" };
      return { command: text.slice(1, spaceIdx), content: text.slice(spaceIdx + 1) };
    }
    return null;
  }

  private async handleCompact(session: SessionState, sessionId: string): Promise<PromptResponse> {
    if (!session.modelId || session.history.length === 0) {
      return { stopReason: "end_turn" };
    }

    if (session.history.length < 15) {
      if (this.connection) {
        await this.connection.sessionUpdate({
          sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: `No need to compact` },
          },
        });
      }
      return { stopReason: "end_turn" };
    }

    const historyBeforeCompact = session.history.slice();
    const summaryResult = await generateText({
      model: this.createModel(session.modelId),
      messages: [
        ...historyBeforeCompact,
        {
          role: "user",
          content: COMPACT_PROMPT,
        },
      ],
      maxOutputTokens: 5000,
    });

    const summary = summaryResult.text.trim();
    // 推理型模型可能把输出预算花在 reasoning 上而返回空文本；此时不能用空摘要
    // 覆盖历史，否则整段上下文会直接丢失。
    if (!summary) {
      if (this.connection) {
        await this.connection.sessionUpdate({
          sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "Compaction produced no summary; history unchanged." },
          },
        });
      }
      return { stopReason: "end_turn" };
    }
    session.history = [buildCompactSummaryMessage(summary)];
    await savePersistedSessionHistory({
      agentId: this.agentId,
      sessionId: session.id,
      messages: session.history,
    });

    if (this.connection) {
      await this.connection.sessionUpdate({
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: summary },
        },
      });
    }

    // Update context usage
    // compact 后历史只剩一条 user 摘要消息，下次请求实际发送的就是摘要本身，
    // 所以占用按摘要输出 tokens 估算。generateText 无工具时为单 step，
    // usage 与 finalStep.usage 相等；统一用 finalStep 口径与 prompt() 保持一致。
    const summaryUsage = summaryResult.finalStep.usage;
    const outputTokens = summaryUsage.outputTokens ?? 0;
    session.contextUsedTokens = outputTokens;

    // Build per-turn token breakdown (best-effort, same as normal prompts)
    const tokenBreakdown = await this.buildTokenBreakdown({
      systemPrompt: "",
      tools: {},
      history: historyBeforeCompact,
      userMessage: { role: "user", content: COMPACT_PROMPT },
      steps: summaryResult.steps,
    });
    const usage: SessionTokenUsageData = {
      totalTokens: summaryUsage.totalTokens ?? 0,
      inputTokens: summaryUsage.inputTokens ?? 0,
      outputTokens: summaryUsage.outputTokens ?? 0,
      thoughtTokens: summaryUsage.outputTokenDetails?.reasoningTokens,
      cachedReadTokens: summaryUsage.inputTokenDetails?.cacheReadTokens,
      cachedWriteTokens: summaryUsage.inputTokenDetails?.cacheWriteTokens,
      _meta: { fello: { tokenBreakdown } },
    };
    // 内部调用（compact）同样计入 Fello 的 token 用量明细（进程内旁路，不走 ACP）。
    this.tokenUsageReporter?.(sessionId, usage);

    await this.pushUsageUpdate(sessionId, {
      used: session.contextUsedTokens,
      size: this.contextWindowTokens,
    });
    await this.persistSessionState(session);

    return { stopReason: "end_turn" };
  }

  async prompt(params: PromptRequest): Promise<PromptResponse> {
    const session = this.sessions.get(params.sessionId);
    if (!session) {
      throw new Error(`Session not found: ${params.sessionId}`);
    }
    if (session.abortController) {
      throw new Error("A prompt is already streaming for this session.");
    }

    // Slash command handling
    const slashCommand = this.extractSlashCommand(params);
    if (slashCommand) {
      const { command } = slashCommand;
      switch (command) {
        case "compact":
          return this.handleCompact(session, params.sessionId);
        // Skip Unknown command
        // default:
        //   if (this.connection) {
        //     await this.connection.sessionUpdate({
        //       sessionId: params.sessionId,
        //       update: {
        //         sessionUpdate: "agent_message_chunk",
        //         content: { type: "text", text: `Unknown command: /${command}` },
        //       },
        //     });
        //   }
        //   return { stopReason: "end_turn" };
      }
    }

    const userContent = params.prompt.map((contentBlock) => {
      if (contentBlock.type === "text") {
        return textContentToTextPart(contentBlock);
      }
      if (contentBlock.type === "image") {
        return imageContentToImagePart(contentBlock);
      }
      if (contentBlock.type === "audio") {
        return audioContentToFilePart(contentBlock);
      }
      if (contentBlock.type === "resource") {
        return embeddedResourceToFilePart(contentBlock);
      }
      if (contentBlock.type === "resource_link") {
        return resourceLinkToFilePart(contentBlock);
      }
      return textContentToTextPart({ text: JSON.stringify(contentBlock) });
    });

    // 如果 session 历史为空，生成一个简短的标题
    if (session.history.length === 0 && session.modelId) {
      // 从 userContent 中提取文本部分
      const textParts = userContent.filter(
        (part) =>
          typeof part === "object" && part !== null && "type" in part && part.type === "text",
      );
      const userText = textParts
        .map((part) => part.text)
        .join(" ")
        .slice(0, 200)
        .trim(); // 限制长度
      if (userText) {
        try {
          const titleResult = await generateText({
            model: this.createModel(session.modelId),
            prompt: `Generate a very short title (3-10 words) that summarizes the following user query. Write the title in the same language as the user query. Respond only with the title, no quotes or additional text. User query: ${userText}`,
            maxOutputTokens: this.titleMaxOutputTokens,
            temperature: 0.3,
            providerOptions: this.buildTitleProviderOptions(),
          });
          const title = titleResult.text.trim();
          if (title && this.connection) {
            await this.connection.sessionUpdate({
              sessionId: params.sessionId,
              update: {
                sessionUpdate: "session_info_update",
                title: title,
              },
            });
          }
        } catch (error) {
          // 标题生成失败，忽略错误，继续主要流程
          console.warn(`Failed to generate session title: ${error}`);
        }
      }
    }

    const userMessage: ModelMessage = { role: "user", content: userContent };

    const abortController = new AbortController();
    session.abortController = abortController;

    // 用于在失败时保留已产生的 assistant 文本
    let accumulatedText = "";

    try {
      if (!session.modelId) {
        throw new Error("No model available for current session.");
      }
      // 子代理复用 buildWorkspaceSystemPrompt 的结果；标题工具只挂主会话，所以标题指引
      // 只追加到主会话的 system prompt，避免子代理被告知一个它没有的工具。
      // Created every turn: the cleaner removes an empty directory that has not been used for a day.
      const tempDir = sessionTempDir(session.id);
      await ensureTempDir(tempDir);
      const systemPrompt = buildWorkspaceSystemPrompt(
        session.cwd,
        session.additionalDirectories,
        tempDir,
      );
      const mainSystemPrompt = systemPrompt + SESSION_TITLE_PROMPT;
      const sharedTools: ToolSet = {
        ...session.mcp.tools,
        ...session.acp.tools,
      };
      const subagentTool = createSubagentTool({
        sessionId: params.sessionId,
        cwd: session.cwd,
        getConnection: () => this.connection,
        getModel: () => this.createModel(session.modelId!),
        systemPrompt,
        parentSignal: abortController.signal,
        clientSupportsSubagents: this.clientSupportsSubagents,
      });
      const imageTools = createImageTools({
        sessionId: params.sessionId,
        cwd: session.cwd,
        getConnection: () => this.connection,
        getModel: () => this.createModel(session.modelId!),
        parentSignal: abortController.signal,
        inbox: session.mcp.images,
      });
      // SetSessionTitle：主题切换时由模型主动申请改标题（用户已手动改名时后端会忽略）。
      const titleTool = createSessionTitleTool({
        sessionId: params.sessionId,
        getConnection: () => this.connection,
      });
      const allTools: ToolSet = {
        ...sharedTools,
        ...subagentTool,
        ...imageTools.tools,
        ...titleTool,
      };
      const result = streamText({
        model: this.createModel(session.modelId),
        system: mainSystemPrompt,
        messages: [...session.history, userMessage],
        tools: allTools,
        stopWhen: isStepCount(MAX_STEPS_PER_TURN),
        prepareStep: async ({ stepNumber, messages }) => {
          const attached = await imageTools.injectPendingImages(messages);
          // 临近步数上限时追加一条仅当步有效的提醒（不入历史），最后一步禁用工具，
          // 保证本轮以一段收尾回复结束，而不是停在工具调用之后。
          const limit = buildStepLimitNotice({
            stepNumber,
            maxSteps: MAX_STEPS_PER_TURN,
            warningSteps: STEP_LIMIT_WARNING_STEPS,
          });
          if (!limit) return attached ? { messages: attached } : undefined;
          return {
            messages: [...(attached ?? messages), { role: "user" as const, content: limit.notice }],
            ...(limit.lastStep ? { toolChoice: "none" as const } : {}),
          };
        },
        abortSignal: abortController.signal,
        providerOptions: this.buildReasoningProviderOptions(session.thoughtLevel),
      });

      // streamText 不会让 for-await 抛错：请求失败（HTTP 错误、流内 error 事件等）
      // 只会以 error part 出现在流里。这里记下，循环结束后统一抛出，
      // 否则这一轮会以空回复 + end_turn 静默结束。
      let streamError: unknown;
      for await (const part of result.stream) {
        if (part.type === "error") {
          streamError = part.error;
          continue;
        }

        if (!this.connection) continue;

        if (part.type === "text-delta") {
          if (!part.text) continue;
          accumulatedText += part.text;
          await this.connection.sessionUpdate({
            sessionId: params.sessionId,
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: part.text },
            },
          });
          continue;
        }

        if (part.type === "reasoning-delta") {
          if (!part.text) continue;
          await this.connection.sessionUpdate({
            sessionId: params.sessionId,
            update: {
              sessionUpdate: "agent_thought_chunk",
              content: { type: "text", text: part.text },
            },
          });
          continue;
        }

        if (part.type === "file") {
          const isImage = part.file.mediaType.startsWith("image/");
          await this.connection.sessionUpdate({
            sessionId: params.sessionId,
            update: {
              sessionUpdate: "agent_message_chunk",
              content: isImage
                ? {
                    type: "image",
                    data: part.file.base64,
                    mimeType: part.file.mediaType,
                  }
                : {
                    type: "resource",
                    ...filePartToEmbeddedResourceResource({
                      type: "file",
                      data: part.file.base64,
                      mediaType: part.file.mediaType,
                    }),
                  },
            },
          });
        }
      }

      // 直接抛出原始错误，避免后面 result.usage 因 NoOutputGeneratedError（不带 cause）
      // 丢失状态码与 provider 返回的原文。
      if (streamError !== undefined) throw streamError;

      // result.usage 是所有 step 的合计（per-turn 总量，用于 ACP 上报；totalUsage 已废弃）。
      // responseMessages 包含本轮所有 step 的 assistant/tool 消息，已收尾的部分必须完整
      // 写入历史（见下方 trimUnfinishedTurnTail），否则多步工具调用的中间消息会在下一轮丢失。
      // 上下文窗口占用仍按最后一个 step 的 input + output tokens 估算。
      const [turnUsage, finalStep, steps, responseMessages] = await Promise.all([
        result.usage,
        result.finalStep,
        result.steps,
        result.responseMessages,
      ]);

      // finish reason 为 length 且没有任何可见回复：上游不会报错，只是返回空内容。
      const emptyError = emptyReplyError(finalStep.finishReason, accumulatedText);
      if (emptyError) throw emptyError;

      const finalStepUsage = finalStep.usage;
      const contextUsedTokens =
        (finalStepUsage.inputTokens ?? 0) + (finalStepUsage.outputTokens ?? 0);
      const historyBeforeTurn = session.history.slice();
      // 没有收尾的尾部（步数用尽等）不写入：其中最后一个工具结果没有被任何后续模型响应
      // 验证过能放进上下文窗口，写入后会让之后的每次请求（含 compact）都带着它。
      const persistedMessages = trimUnfinishedTurnTail(responseMessages);
      session.history.push(userMessage, ...persistedMessages);
      await this.appendSessionHistory(session.id, userMessage, ...persistedMessages);
      session.contextUsedTokens = contextUsedTokens;

      // Build per-step token breakdown and estimate input composition.
      // These are optional metadata and must not fail the completed prompt.
      const tokenBreakdown = await this.buildTokenBreakdown({
        systemPrompt: mainSystemPrompt,
        tools: allTools,
        history: historyBeforeTurn,
        userMessage,
        steps,
      });

      // 本轮 token 用量与本地 breakdown：通过进程内旁路交给后端写入 token-usage.jsonl
      // （不走 ACP 协议；只有 Fello 自己的 api-agent 有这份明细）。
      const usage: SessionTokenUsageData = {
        totalTokens: turnUsage.totalTokens ?? 0,
        inputTokens: turnUsage.inputTokens ?? 0,
        outputTokens: turnUsage.outputTokens ?? 0,
        thoughtTokens: turnUsage.outputTokenDetails?.reasoningTokens,
        cachedReadTokens: turnUsage.inputTokenDetails?.cacheReadTokens,
        cachedWriteTokens: turnUsage.inputTokenDetails?.cacheWriteTokens,
        _meta: { fello: { tokenBreakdown } },
      };
      this.tokenUsageReporter?.(params.sessionId, usage);

      // Send context window usage_update via session/update
      await this.pushUsageUpdate(params.sessionId, {
        used: session.contextUsedTokens,
        size: this.contextWindowTokens,
      });

      return { stopReason: "end_turn" };
    } catch (err) {
      if (abortController.signal.aborted) {
        // 用户主动停止时，也要保存已产生的上下文，这样"继续"时有历史
        const safeUserMessage = buildSafeUserMessage(params.prompt);
        const historyEntries: ModelMessage[] = [safeUserMessage];
        if (accumulatedText.trim()) {
          historyEntries.push({
            role: "assistant",
            content:
              accumulatedText + "\n\n_[Generation stopped by user — continue from user's request]_",
          });
        }
        session.history.push(...historyEntries);
        await this.appendSessionHistory(session.id, ...historyEntries);
        return { stopReason: "cancelled" };
      }

      // 失败时仍保存用户消息（纯文本版本，不含 image/audio/resource base64），
      // 以及已产生的 assistant 文本，这样用户说"继续"时 LLM 知道上下文。
      const safeUserMessage = buildSafeUserMessage(params.prompt);
      const historyEntries: ModelMessage[] = [safeUserMessage];
      if (accumulatedText.trim()) {
        historyEntries.push({
          role: "assistant",
          content:
            accumulatedText + "\n\n_[Generation interrupted — continue from user's request]_",
        });
      }
      session.history.push(...historyEntries);
      await this.appendSessionHistory(session.id, ...historyEntries);

      // 把 AI SDK 的原始错误整理成可展示文案；ACP 会把它放进
      // error.data.details，最终由 normalizeAcpError 还原给 UI / iLink。
      throw new Error(describeRequestFailure(err), { cause: err });
    } finally {
      session.abortController = null;
      await this.persistSessionState(session);
    }
  }

  async cancel(params: CancelNotification): Promise<void> {
    const session = this.sessions.get(params.sessionId);
    session?.abortController?.abort();
    if (session) session.abortController = null;
  }

  async closeSession(params: CloseSessionRequest): Promise<CloseSessionResponse> {
    const session = this.sessions.get(params.sessionId);
    if (!session) return {};

    await this.persistSessionState(session);
    this.sessions.delete(params.sessionId);
    session.abortController?.abort();
    session.abortController = null;
    await closeACPClientTools(session.acp);
    await closeMCPSessionTools(session.mcp);
    return {};
  }

  async deleteSession(params: DeleteSessionRequest): Promise<DeleteSessionResponse> {
    // 如果会话当前是活跃的，先关闭它（清理资源）
    const session = this.sessions.get(params.sessionId);
    if (session) {
      await this.closeSession(params);
    }
    // 删除持久化的会话目录（session.json + history.jsonl）
    deletePersistedSessionDirectory({
      agentId: this.agentId,
      sessionId: params.sessionId,
    });

    return {};
  }

  async abortAll(): Promise<void> {
    const releases: Promise<void>[] = [];
    for (const session of this.sessions.values()) {
      session.abortController?.abort();
      session.abortController = null;
      releases.push(this.persistSessionState(session));
      releases.push(closeACPClientTools(session.acp));
      releases.push(closeMCPSessionTools(session.mcp));
    }
    this.sessions.clear();
    await Promise.all(releases);
  }
}
