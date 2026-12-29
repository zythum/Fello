import type {
  SessionNotification,
  InitializeResponse,
  ContentBlock,
  UsageUpdate,
  AvailableCommand,
} from "@agentclientprotocol/sdk";
import type { PeripheralSettingInfo, PeripheralStatus } from "./peripherals";
import type { Reminder } from "./reminder";

/** Reminders plus the server's time zone. The UI evaluates cron times and calendar days in that zone. */
export interface AssistantReminderList {
  reminders: Reminder[];
  timeZone: string;
}

/**
 * One diary entry written by Dream.
 * `startAt` / `endAt` are the period bounds in epoch milliseconds, in the server's local time zone.
 */
export interface AssistantDiary {
  file: string;
  title: string | null;
  startAt: number;
  endAt: number;
}

export type { PeripheralSettingInfo, PeripheralStatus };

export type SubagentStatus = "pending" | "in_progress" | "completed" | "failed";

/**
 * 旧版 Fello 私有 subagent 事件（塞在 `session_info_update._meta.fello.update` 里）。
 *
 * 现在协议已迁移到 ACP 标准的 `subagent_update`（见 shared/subagent.ts）；这个类型只用于
 * 回放旧会话已经落盘的消息，新代码不得再产出它。
 */
export type LegacySubagentUpdate = {
  sessionId: string;
  name?: string;
  prompt?: string;
  status?: SubagentStatus;
};

export type LegacySubagentAddon = LegacySubagentUpdate & { sessionUpdate: "subagent_update" };

/**
 * 扩展 SessionNotification 结构
 * 包含 Fello 注入的元数据，用于前后端消息去重、时间戳等功能
 */
export interface SessionNotificationFelloExt extends SessionNotification {
  update: SessionNotification["update"] & {
    /** ACP 原始元数据的扩展槽位 */
    _meta?: SessionNotification["update"]["_meta"] & {
      fello?: {
        /** 前端接收该消息的本地时间戳（毫秒） */
        receivedAt: number;
        /** 前端用于渲染与去重的稳定显示 ID */
        displayId: string;
        /** 旧版私有 subagent 事件（仅历史回放用，见 LegacySubagentAddon） */
        update?: LegacySubagentAddon;
      };
    };
  };
}

/**
 * 持久化的一次 Prompt token 用量记录。
 * 由 Fello 的进程内 api-agent 每轮结束后直接上报（不走 ACP 协议），后端写入 token-usage.jsonl，
 * 渲染层通过 getSessionTokenUsage 读取用于「查看明细」。
 */
export interface SessionTokenUsage {
  timestamp: number;
  usage: SessionTokenUsageData;
}

/** 一轮 prompt 的 token 用量（Fello 内部口径），附带本地计算的 token breakdown。 */
export interface SessionTokenUsageData {
  /** 全部处理过的 token（输入 + 输出）。 */
  totalTokens: number;
  inputTokens?: number | null;
  outputTokens?: number | null;
  /** 输出里的思考 / 推理 token。 */
  thoughtTokens?: number | null;
  cachedReadTokens?: number | null;
  cachedWriteTokens?: number | null;
  _meta?: {
    [key: string]: unknown;
    fello?: {
      tokenBreakdown?: SessionTokenBreakdown;
    };
  } | null;
}

export interface SessionTokenBreakdown {
  stepCount: number;
  inputComposition: SessionTokenInputComposition;
  steps: SessionTokenStep[];
  performance: SessionTokenPerformance;
}

export interface SessionTokenInputComposition {
  systemPrompt: number;
  toolsDefinition: SessionTokenToolsDefinition;
  history: number;
  userMessage: number;
  /** 本轮用户消息的文本内容（序列化后），用于展示与排查。 */
  userMessageText: string;
  estimatedTotal: number;
  delta: number;
}

export interface SessionTokenToolsDefinition {
  total: number;
  perTool: SessionTokenToolDefinition[];
}

export interface SessionTokenToolDefinition {
  name: string;
  tokens: number;
}

export interface SessionTokenStep {
  stepNumber: number;
  finishReason: string;
  inputTokens: number;
  outputTokens: number;
  inputDetails: SessionTokenInputDetails;
  outputDetails: SessionTokenOutputDetails;
  toolCalls: SessionTokenToolCall[];
  performance: SessionTokenStepPerformance;
}

export interface SessionTokenInputDetails {
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  noCacheTokens?: number;
}

export interface SessionTokenOutputDetails {
  textTokens?: number;
  reasoningTokens?: number;
}

export interface SessionTokenToolCall {
  toolName: string;
  /** 工具调用参数（序列化后的 JSON 字符串），用于展示与排查。 */
  args: string;
  argumentsOutputTokens: number;
  resultInputTokens: number;
  executionMs?: number;
}

export interface SessionTokenStepPerformance {
  stepTimeMs: number;
  responseTimeMs: number;
  timeToFirstOutputMs?: number;
  outputTokensPerSecond?: number;
}

export interface SessionTokenPerformance {
  totalTimeMs: number;
  effectiveOutputTokensPerSecond: number;
}

export interface ModelInfo {
  /**
   * Optional description of the model.
   */
  description?: string | null;
  /**
   * Unique identifier for the model.
   */
  modelId: string;
  /**
   * Human-readable name of the model.
   */
  name: string;
}

export interface SessionModelState {
  /**
   * The set of models that the Agent can use
   */
  availableModels: ModelInfo[];
  /**
   * The current model the Agent is in.
   */
  currentModelId: string;
}

export interface ModeInfo {
  description?: string | null;
  id: string;
  name: string;
}

export interface SessionModeState {
  /**
   * The set of modes that the Agent can operate in
   */
  availableModes: ModeInfo[];
  /**
   * The current mode the Agent is in.
   */
  currentModeId: string;
}

export interface ThoughtLevelInfo {
  description?: string | null;
  id: string;
  name: string;
}

export interface SessionThoughtLevelState {
  availableThoughtLevels: ThoughtLevelInfo[];
  currentThoughtLevelId: string;
}

/**
 * Per-assistant persisted configuration (`~/.fello/assistants/<id>/config.json`).
 *
 * Runtime-only fields (model, thought level, dream progress) stay in the adjacent
 * `agent/session.json`; this file is owned by the backend.
 */
export interface AssistantConfig {
  /** Stable assistant id; doubles as the pseudo session id. Must not contain ":". */
  id: string;
  /** Display name; never empty when created through the app. */
  name: string;
  /** Disabled assistants keep their data but never start bridge/reminders/workers. */
  disabled: boolean;
  createdAt: number;
  /** Enabled OpenAI-compatible API agent id; null means not configured yet. */
  sourceAgentId: string | null;
  /** Global MCP server ids available to this assistant. */
  mcpServers: string[];
  dream: {
    maxContextTokens: number;
    preferredTime: string;
  };
}

/** Runtime state for one personal assistant. */
export interface AssistantStatus {
  connectionStatus: "connecting" | "connected" | "disconnected" | "error";
  error?: string;
  sourceAgentId: string | null;
  enabled: boolean;
  /** Absolute path of the assistant's workspace (the virtual project's cwd). */
  workspace: string;
  isStreaming: boolean;
  dreaming: boolean;
  dreamError?: string;
  models: SessionModelState | null;
  thoughtLevels: SessionThoughtLevelState | null;
  /** Context-window usage reported by the assistant agent. */
  usage?: UsageUpdate | null;
}

/**
 * 手动触发一次 Dream（记忆沉淀）的结果。
 * 未启动时 `reason` 说明当前缺什么条件，界面据此提示用户。
 */
export type AssistantDreamStartResult =
  | { started: true }
  | {
      started: false;
      reason: "not-connected" | "busy" | "empty" | "no-model";
    };

/** Worker state shown in the Personal Assistant's Workers panel. */
export type AssistantWorkerStatus =
  | "running"
  | "awaiting_permission"
  | "idle"
  | "failed"
  | "closed"
  | "interrupted";

export type AssistantWorkerConnectionStatus = "connected" | "connecting" | "disconnected";

export interface AssistantWorkerInfo {
  id: string;
  /** Absolute directory holding this worker's record and transcript. */
  dataDir: string;
  name: string;
  status: AssistantWorkerStatus;
  /** Whether the worker's agent process is currently loaded. */
  connectionStatus: AssistantWorkerConnectionStatus;
  cwd: string;
  agentId: string;
  /** Model chosen for this worker; null means the agent default. */
  modelId: string | null;
  /** Permission mode snapshot used by this worker. */
  permissionMode: "ask" | "allow-all";
  /** Worker type snapshot used when this worker was created. */
  typeId: string | null;
  typeName: string | null;
  createdAt: number;
  lastActiveAt: number;
  currentTurnId: string | null;
  lastTurnId: string | null;
  /** Number of turns started for this worker. */
  turnCount: number;
  lastStopReason: string | null;
  lastError: string | null;
}

/**
 * One segment of a worker's persisted ACP notification stream, used by the
 * read-only worker detail view. `messages` are the raw enriched notifications,
 * so the renderer can replay them with the same reducer as a chat session.
 */
export interface AssistantWorkerHistorySegment {
  segmentId: number;
  /** Next older segment, if one exists. */
  previousSegmentId?: number;
  /** ACP resume (session) id of the worker, used to distinguish subagent notifications. */
  sessionId: string;
  messages: SessionNotificationFelloExt[];
}

export interface AssistantHistoryItem {
  id: string;
  role: "user" | "assistant";
  text: string;
}

/**
 * 代理（Agent）的配置信息
 * 描述了如何启动或连接到一个特定的代理
 */
export interface BaseAgentInfo {
  /**
   * 代理的唯一标识符
   * 数据来源：用户在全局设置（Settings -> Agents）中手动输入（例如："kiro"）。
   */
  id: string;
  /** 是否停用代理 */
  disabled: boolean;
}

export interface StdioAgentInfo extends BaseAgentInfo {
  /** 通过本地命令行进程启动代理 */
  type: "stdio";
  /** 启动该代理的命令（例如：'kiro-cli' 等命令行工具，或 'node', 'python' 等执行器） */
  command: string;
  /** 传递给启动命令的参数列表（例如：['acp'] 或 ['--port', '8080'] 等） */
  args: string[];
  /** 运行该代理时需要的环境变量字典 */
  env: Record<string, string>;
}

export interface ApiAgentInfo extends BaseAgentInfo {
  /** 通过远程 HTTP API 连接代理 */
  type: "api";
  /**
   * API 协议标识（可扩展）：
   * - `openai-compatible`：OpenAI Chat Completions（`@ai-sdk/openai-compatible`）
   * - `open-responses`：OpenAI Responses API（`@ai-sdk/open-responses`，端点 `{baseUrl}/responses`），
   *   适用于 xAI Grok 等推荐 Responses 端点的厂商
   */
  provider: "openai-compatible" | "open-responses" | (string & {});
  /** API 服务基础地址 */
  baseUrl: string;
  /** API 鉴权密钥 */
  apiKey: string;
  /** 可选的额外请求头（如组织 ID、自定义鉴权等） */
  headers?: Record<string, string>;
  /**
   * 模型上下文窗口大小（token 数），如 128000、200000 等。
   * 用于 usage_update 通知中的 context window 展示。
   * 如果留空，则使用默认值 128000。
   */
  contextWindowTokens?: number;
  /**
   * 自定义模型 ID 模版，使用 {} 引用 API 返回的字段。
   * 例如："{owned_by}/{id}" 会生成 "openai/gpt-4"。
   * 如果设置且非空，则使用模版拼接 modelId；否则直接使用 API 返回的 id。
   */
  modelIdTemplate?: string;
  /**
   * 用户手动指定的模型列表（每行一个模型 ID）。
   * 如果填写则直接使用该列表，不再调用 /models 接口。
   * 如果为空则回退到 /models 接口自动获取。
   */
  models?: string[];
}

/** 代理配置联合类型：本地 stdio / 远程 api */
export type AgentInfo = StdioAgentInfo | ApiAgentInfo;

/**
 * 通用 askUser 请求中的选项
 */
export interface AskUserRequestOption {
  value: string;
  label: string;
  priority: "high" | "medium" | "low";
  danger?: boolean;
}

/**
 * 通用 askUser 请求：后端发送给前端的事件载荷
 * 包含 `askUserId`，前端据此将用户响应关联到具体请求。
 */
export interface AskUserRequest {
  sessionId: string;
  /** 请求的唯一标识，由后端自动生成 */
  askUserId: string;
  title: string;
  description: string;
  options: AskUserRequestOption[];
  /** 是否允许用户输入自定义回复（显示 "其他" 按钮），默认 true */
  allowCustomInput?: boolean;
  /** 请求的超时时间戳（毫秒）。超时后后端自动以 timeout 结束请求；前端可用于倒计时展示 */
  timeoutAt?: number;
}

/**
 * 通用 askUser 响应：后端发送给前端的事件载荷（用于移除队列中的请求）
 */
export interface AskUserResponse {
  sessionId: string;
  askUserId: string;
  value: string | null;
  reason: string | null;
}

/** ACP elicitation（url 模式）的客户端动作。 */
export type ElicitationAction = "accept" | "decline" | "cancel";

/**
 * ACP elicitation（url 模式）请求：后端发送给前端的事件载荷。
 *
 * Agent 要求用户在浏览器里完成一个站外交互（例如 OAuth 授权）。客户端只负责把用户
 * 送到这个 URL 并留下知情同意：真正打开浏览器的动作必须由用户点击触发（WebUI 下事件
 * 回调里的 window.open 不是用户手势，会被弹窗拦截）。
 */
export interface ElicitationRequest {
  /** 协议侧的 elicitation 标识，响应时原样回传。 */
  elicitationId: string;
  /** Fello 会话 id；null 表示不属于任何会话（request 作用域）。 */
  sessionId: string | null;
  /** 发起请求的代理 id；null 表示未知。 */
  agentId: string | null;
  /** 会话标题等来源展示名，用于让用户知道是谁在请求。 */
  title: string | null;
  /** Agent 提供的说明文案。 */
  message: string;
  /** 要引导用户打开的地址（原样展示，不做预取）。 */
  url: string;
}

/**
 * MCP 服务器的通用配置信息
 */
export interface BaseMcpServerInfo {
  /** MCP 服务器的唯一标识符 */
  id: string;
  /** 是否停用该 MCP 服务器 */
  disabled: boolean;
}

export interface StdioMcpServerInfo extends BaseMcpServerInfo {
  /** 通过本地命令行进程启动 MCP Server */
  type: "stdio";
  /** 启动 MCP Server 的命令 */
  command: string;
  /** 传递给命令的参数列表 */
  args: string[];
  /** 启动进程时附加的环境变量 */
  env: Record<string, string>;
}

export interface HttpMcpServerInfo extends BaseMcpServerInfo {
  /** 通过 HTTP(S) 连接 MCP Server */
  type: "http";
  /** MCP Server 的 HTTP 地址 */
  url: string;
  /** 请求 MCP Server 时附加的请求头 */
  headers: Record<string, string>;
  /**
   * 认证方式（默认 none）。
   * - none：只使用 headers 里的静态凭证
   * - oauth：使用 MCP OAuth 2.1 获取/刷新 token；凭证单独存放在数据根 mcp-oauth/ 目录
   */
  auth?: "none" | "oauth";
}

export interface SseMcpServerInfo extends BaseMcpServerInfo {
  /** 通过 SSE 连接 MCP Server */
  type: "sse";
  /** MCP Server 的 SSE 端点地址 */
  url: string;
  /** 建立 SSE 连接时附加的请求头 */
  headers: Record<string, string>;
  /** 认证方式，含义同 HttpMcpServerInfo.auth */
  auth?: "none" | "oauth";
}

/** MCP Server 配置联合类型：stdio / http / sse */
export type McpServerInfo = StdioMcpServerInfo | HttpMcpServerInfo | SseMcpServerInfo;

/** MCP OAuth 授权状态 */
export type McpOAuthStatus = "authorized" | "unauthorized" | "authorizing" | "error";

/** 某个 MCP Server 的 OAuth 授权状态（只含状态，不含任何凭证） */
export interface McpOAuthStatusInfo {
  serverId: string;
  status: McpOAuthStatus;
  /** 本地是否已有该 server 的 OAuth 凭证（token / refresh_token） */
  hasCredentials: boolean;
  /** status 为 error 时的错误信息 */
  error?: string;
  /** 状态更新时间（毫秒级时间戳） */
  updatedAt: number;
}

/** 进行中的 MCP OAuth 授权流程（含授权页地址）：渲染层重载后据此恢复「粘贴回调」对话框 */
export interface McpOAuthPendingFlowInfo {
  serverId: string;
  url: string;
}

/** 会话级别的 feature 枚举 */
export type Feature =
  | "skills"
  | "ask_user"
  | "share_to_user"
  | "search"
  | "memory"
  | "image_generation";

/**
 * 应用的主题配置信息
 */
export interface SettingThemeInfo {
  /** 主题模式：'light'（浅色）、'dark'（深色）或 'system'（跟随系统） */
  themeMode: "light" | "dark" | "system";
}

/**
 * 应用的国际化（i18n）配置信息
 */
export interface SettingI18nInfo {
  /** 当前使用的语言代码（例如：'en', 'zh-CN'） */
  language: string;
}

/**
 * 文件监听配置信息
 */
export interface SettingFileWatcherInfo {
  /** 是否启用自动监听项目文件变更 */
  enabled: boolean;
}

export interface SettingILinkInfo {
  /** 是否使用原图（默认 false，使用缩略图以节省 token） */
  useOriginalImage: boolean;
}

/**
 * Personal Assistant 的 worker 类型（专家模式）。
 * worker 本身是一个普通 ACP session；类型决定"用谁、用哪个模型、启哪些 feature、挂哪些 MCP"。
 */
export interface SettingAssistantWorkerType {
  /** 稳定标识，用于 worker_create(typeId) 与持久化。 */
  id: string;
  /** 展示名，例如 "Coder"。 */
  name: string;
  /** 给助理选型用的描述：擅长什么、什么时候用。 */
  description: string;
  enabled: boolean;
  /** 已启用 agent 的 id；null 表示还没配置，此时无法用该类型创建 worker。 */
  agentId: string | null;
  /** 留空使用 agent 默认模型。 */
  modelId: string | null;
  /** Permission mode for tool calls in worker sessions. */
  permissionMode: "ask" | "allow-all";
  /** 该类型启用的 Fello features（memory 不开放给 worker）。 */
  features: Feature[];
  /** 复用的全局 MCP server id 列表。 */
  mcpServers: string[];
  /** 追加到每次 worker_send 的角色说明；为空表示不追加。 */
  instructions: string;
}

/** Personal Assistant 的全局配置（所有助理共享）。 */
export interface SettingAssistantInfo {
  /** 全局开关：关闭后所有个人助理都不启动，侧边栏分区隐藏。 */
  enabled: boolean;
  /** 所有个人助理共享的 worker 类型（专家模式）；数组顺序仅用于 UI 排序。 */
  workerTypes: SettingAssistantWorkerType[];
}

/**
 * 编辑器配置信息
 */
export interface SettingEditorInfo {
  /** 编辑器标识（传给 launch-editor 的值），如 'code', 'cursor', 'code-insiders', 'zed', 'webstorm' 等 */
  name: string;
}

/**
 * 音效配置信息
 */
export interface SettingSoundInfo {
  /** 音量 0-100 */
  volume: number;
  /** 是否静音 */
  muted: boolean;
  /** 音效风格 */
  theme: "soft" | "crisp";
}

export interface SettingVoiceInputInfo {
  /** 是否启用双击 Alt 切换语音录音 */
  altDoublePress: boolean;
}

/**
 * 系统通知配置。
 */
export interface SettingNotificationInfo {
  /** 是否显示 ask_user 的系统通知 */
  askUser: boolean;
  /** 是否在个人助理提醒到点时显示系统通知 */
  reminder: boolean;
  /** 会话或个人助理的一轮 prompt 处理结束时是否显示系统通知 */
  promptEnd: boolean;
  /** 自动化任务执行结束（成功或失败）时是否显示系统通知 */
  automation: boolean;
}

/**
 * 网络代理配置信息
 */
export interface SettingProxyInfo {
  /**
   * 代理模式：
   * - 'off'：直连，不使用代理
   * - 'manual'：手动指定代理服务器
   * - 'system'：跟随系统代理（macOS/Windows 系统设置，或环境变量）
   */
  mode: "off" | "manual" | "system";
  /** HTTP 代理地址，如 http://127.0.0.1:7890（仅 manual 模式使用） */
  httpProxy?: string;
  /** HTTPS 代理地址，如 http://127.0.0.1:7890（仅 manual 模式使用，缺省时回退到 httpProxy） */
  httpsProxy?: string;
  /** 不走代理的地址列表，逗号分隔（如 localhost,127.0.0.1,*.internal） */
  noProxy?: string;
  /** 代理认证用户名（可选） */
  username?: string;
  /** 代理认证密码（可选） */
  password?: string;
}

/**
 * Snippet 配置信息
 */
export interface SnippetInfo {
  /** Snippet 唯一标识符 */
  id: string;
  /** Snippet 标题 */
  title: string;
  /** Snippet 内容 */
  content: string;
}

/**
 * 图片生成 Provider 配置信息
 */
export interface ImageGenerationProviderInfo {
  /** Provider 唯一标识符 */
  id: string;
  /** 用户自定义名称，如 "OpenAI GPT-Image" */
  name: string;
  /** Provider 类型，目前只支持 openai-compatible */
  provider: "openai-compatible";
  /** API 基础地址，如 https://api.openai.com/v1 */
  baseUrl: string;
  /** API 鉴权密钥 */
  apiKey: string;
  /** 可选的额外请求头（如组织 ID、自定义鉴权等） */
  headers?: Record<string, string>;
  /** 可选的额外请求体参数（如 quality、watermark_enabled 等厂商特有参数） */
  extraBody?: Record<string, unknown>;
  /** 模型标识，如 gpt-image-2 */
  model: string;
  /** 是否激活 */
  active: boolean;
}

/**
 * 语音 Provider 统一配置（识别 ASR + 合成 TTS）。
 *
 * 两侧凭证同源（同一把 API Key / 应用三元组），因此合并为一条记录；
 * 方向相关的字段分开存放：
 * - 识别：`asrModel` / `asrResourceId`（仅 volcengine 识别用）
 * - 合成：`voice`（留空用各家默认音色，见 `shared/speech.ts`）/ `ttsModel`
 * 扁平字段超集：各 provider 的表单只暴露其 ASR/TTS Config 实际拥有的字段
 * （如 volcengine 合成没有 workspaceId/region，iflytek 两侧都没有 model）。
 *
 * 凭据只在主进程中使用，渲染层仅通过 IPC 读取设置。
 */
export interface SpeechProviderInfo {
  id: string;
  name: string;
  provider: "volcengine" | "dashscope" | "openai" | "iflytek" | "tencent";
  apiKey: string;
  appId?: string;
  apiSecret?: string;
  baseUrl?: string;
  workspaceId?: string;
  region?: "cn-beijing" | "ap-southeast-1";
  workspace?: string;
  language?: string;
  /** 识别模型（ASR）；留空走各家识别默认模型 */
  asrModel?: string;
  /** 火山引擎识别资源 ID（volc.seedasr.*），仅 volcengine 识别使用 */
  asrResourceId?: string;
  /** 合成模型（TTS）；留空走各家合成默认模型 */
  ttsModel?: string;
  /** 音色 / 发音人。各家音色名不通用，留空时用各家默认音色（见 `shared/speech.ts`）。 */
  voice?: string;
  /** 是否用于识别（全局至多一个启用） */
  asrEnabled: boolean;
  /** 是否用于合成（全局至多一个启用） */
  ttsEnabled: boolean;
}

export type ShortcutSettings = Record<string, string[]>;

/**
 * 应用的全局设置信息
 */
export interface SettingsInfo {
  /** 已配置的代理列表 */
  agents: AgentInfo[];
  /** MCP 服务器配置 */
  mcpServers: McpServerInfo[];
  /** 新建会话和自动化时默认启用的 features */
  features: Feature[];
  /** 主题设置 */
  theme: SettingThemeInfo;
  /** 国际化（语言）设置 */
  i18n: SettingI18nInfo;
  /** 文件监听开关：是否自动监听项目文件变更 */
  fileWatcher: SettingFileWatcherInfo;
  /** iLink 相关设置 */
  ilink: SettingILinkInfo;
  /** Personal Assistant 配置 */
  assistant: SettingAssistantInfo;
  /** 编辑器设置 */
  editor: SettingEditorInfo;
  /** 音效设置 */
  sound: SettingSoundInfo;
  /** 语音输入设置 */
  voiceInput: SettingVoiceInputInfo;
  /** 系统通知设置 */
  notification: SettingNotificationInfo;
  /** 应用快捷键覆盖配置 */
  shortcuts: ShortcutSettings;
  /** 网络代理设置 */
  proxy: SettingProxyInfo;
  /** Snippets 列表 */
  snippets: SnippetInfo[];
  /** 图片生成 Provider 列表 */
  imageGeneration: ImageGenerationProviderInfo[];
  /** 语音 Provider 列表（识别 + 合成统一配置） */
  speechProviders: SpeechProviderInfo[];
  /**
   * 外设「生效」开关列表。
   * 列表由 `src/shared/peripherals.ts` 内置枚举，这里只持久化 enabled 状态；
   * 未出现过的外设按默认（关闭）处理。
   */
  peripherals: PeripheralSettingInfo[];
}

/**
 * 项目信息
 * 代表用户在应用中管理的一个代码项目或工作区
 */
export interface ProjectInfo {
  /**
   * 项目的唯一标识符
   * 数据来源：项目工作目录的 SHA1 哈希值（`createHash("sha1").update(cwd).digest("hex")`）
   */
  id: string;
  /** 项目的显示名称（默认取 cwd 的 basename） */
  title: string;
  /** 项目的当前工作目录（绝对路径） */
  cwd: string;
  /** 项目的创建时间（毫秒级时间戳，如 Date.now()） */
  createdAt: number;
}

/**
 * 流式生成期间暂存在 backend 内存里的待发送 Prompt（展示信息）。
 *
 * Prompt 正文与附件只保存在 backend，渲染层只拿这份轻量信息画待发送列表；
 * 关闭 / 重开窗口不会丢失，backend 进程退出才会清空。
 */
export interface PendingPromptInfo {
  id: string;
  /** 首条文本内容的纯文本预览（附件-only 时为空串）。 */
  text: string;
  /** 非文本内容块数量（图片 / 文件引用等）。 */
  attachmentCount: number;
  createdAt: number;
}

/** backend 内存中的待发送队列状态。 */
export interface PendingPromptsState {
  prompts: PendingPromptInfo[];
  /** false = 队列因停止 / 报错 / iLink 接管而暂停，等用户手动发送。 */
  autoSend: boolean;
}

/**
 * 会话信息
 * 代表用户与代理之间的一次交互会话
 */
export interface SessionInfo {
  /**
   * 会话的唯一标识符
   * 数据来源：`${agentId}:${resumeId}`
   * 主要用于前端 UI 路由和列表区分
   */
  id: string;
  /**
   * Agent / 自动标题（`session.json` 的 `title`）：首条消息兜底或 Agent 生成的那一份，
   * Agent 可以继续改写它。**展示时不要直接读它**，用 `resolveSessionTitle(session)`
   * 让用户标题优先生效。
   */
  title: string;
  /**
   * 用户手动设置的标题；`null` 表示用户没有改过名，此时展示的就是 `title`。
   * 用户改名后 Agent 的标题变更会被忽略，清空该字段即可恢复显示 `title`。
   */
  userTitle: string | null;
  /** 会话当前的工作目录 */
  cwd: string;
  /** 关联的项目 ID（对应 ProjectInfo.id） */
  projectId: string;
  /** 关联的项目名称 */
  projectTitle: string;
  /**
   * 该会话使用的代理 ID
   * 数据来源：来自 settings.json 中用户配置的 SettingAgentInfo.id
   */
  agentId: string;
  /**
   * 用于恢复历史会话的 ID
   * 数据来源：来自底层的 ACP 服务进程，由 `newSession` 接口返回。
   * ⚠️ 关键警告：在与底层 ACP 服务（Agent 进程）交互时，必须传入此 `resumeId`！
   * 因为 ACP 接口声明中的参数通常命名为 `sessionId`，很容易与 Fello 自身的 `session.id` 混淆。
   * 切记：ACP 侧的 sessionId === Fello 侧的 session.resumeId
   */
  resumeId: string;
  /** 会话的创建时间（毫秒级时间戳，如 Date.now()） */
  createdAt: number;
  /** 会话的最后更新时间（毫秒级时间戳，如 Date.now()） */
  updatedAt: number;
  /**
   * 当前会话使用的 MCP 服务器 ID 列表
   */
  mcpServers: string[];
  /** 当前会话启用的 feature 列表（如 "ask_user"） */
  features: Feature[];
  /** 权限策略：每次询问（ask）或默认全部允许（allow-all） */
  permissionMode: "ask" | "allow-all";
  /** 缓存的 Model 配置状态，用于离线降级恢复 */
  models: SessionModelState | null;
  /** 缓存的 Mode 配置状态，用于离线降级恢复 */
  modes: SessionModeState | null;
  /** 缓存的 ThoughtLevel 配置状态 */
  thoughtLevels: SessionThoughtLevelState | null;
  /** 缓存的代理初始化信息 */
  initializeInfo: InitializeResponse | null;
  /** 当前 Agent 为该会话提供的命令；仅在运行时缓存，不持久化。 */
  availableCommands: AvailableCommand[];
  /** 当前上下文窗口用量；仅在运行时缓存，不持久化。 */
  usage: UsageUpdate | null;
  /** 是否在输出中 */
  isStreaming: boolean;
  /** 后端 agent-bridge 连接状态 */
  connectionStatus: "disconnected" | "connecting" | "connected";
}

/**
 * Web UI 的运行状态
 */
export interface WebUIStatus {
  /** Web UI 服务是否已启用/正在运行 */
  enabled: boolean;
  /** Web UI 的访问地址（如果已启动） */
  url: string | null;
}

/**
 * WebUI 公网隧道提供方。
 * - `devtunnel`：Microsoft Dev Tunnels CLI
 * - `ngrok`：ngrok CLI
 */
export type TunnelProvider = "devtunnel" | "ngrok";

/** 公网隧道的运行状态（每个提供方各自一份，可同时运行）。 */
export type TunnelState = "stopped" | "starting" | "running" | "error";

export interface TunnelStatus {
  provider: TunnelProvider;
  state: TunnelState;
  /** 公网访问地址（已带上 WebUI 的 token 参数） */
  url: string | null;
  /** 启动失败或隧道进程异常退出时的错误信息 */
  error: string | null;
}

/** 某个隧道提供方的运行状态 + 本机安装情况。 */
export interface TunnelProviderInfo extends TunnelStatus {
  /** 是否在 PATH（或常见安装目录）中找到对应的 CLI */
  installed: boolean;
}

/** 所有提供方的隧道状态，供设置页一次性读取。 */
export interface TunnelInfo {
  providers: TunnelProviderInfo[];
}

/**
 * ILink 的运行状态
 */
export interface ILinkStatus {
  /** iLink 当前是否已完成连接 */
  connected: boolean;
  /** 当前连接用户 ID（已登录时提供） */
  userId?: string;
  /** 当前连接账号 ID（已登录时提供） */
  accountId?: string;
  /** 登录二维码地址（待登录/重连时可能提供） */
  qrcodeUrl?: string;
  /** 最近一次连接错误信息 */
  error?: string;
}

/** iLink 二维码状态机 */
export type IlinkQrcodeState = "wait" | "scaned" | "confirmed" | "expired";

/** 个人助理被系统唤醒（而非用户发消息）的触发来源。 */
export type AssistantWakeSource = "reminder" | "worker" | "dream";

/** Prompt 结束原因 */
export type StopReason = "end_turn" | "max_tokens" | "max_turn_requests" | "refusal" | "cancelled";

/**
 * Skill 的基本信息
 */
export interface SkillInfo {
  /** Skill 作用域来源 */
  scope: "agents" | "claude" | "fello";
  /** 安装级别：用户级 / 项目级 */
  level: "user" | "project";
  /** Skill 显示名称 */
  name: string;
  /** Skill 描述信息 */
  description: string;
  /** Skill 唯一标识符 */
  id: string;
}

// ── Automation Types ─────────────────────────────────────────────────

/**
 * 调度（Schedule）：一个自动化的配置项，包含 cron/once 触发规则和 agent prompt
 */
export interface Schedule {
  /** 调度的唯一标识符 */
  id: string;
  /** 调度显示名称 */
  name: string;
  /** 使用的 Agent ID */
  agentId: string;
  /** 使用的模型 ID（可选，留空则使用 Agent 默认模型） */
  modelId?: string;
  /** Agent 执行的 Prompt 内容 */
  prompt: string;
  /** 调度配置 */
  cron: {
    /** 调度类型：cron 周期 / once 单次 / manual 仅手动 */
    type: "cron" | "once" | "manual";
    /** 5 段式 cron 表达式（分 时 日 月 周），仅在 type='cron' 时有效 */
    expr?: string;
    /** 单次触发的绝对时间（epoch 毫秒），仅在 type='once' 时有效 */
    at?: number;
  };
  /** 创建时间（毫秒时间戳） */
  createdAt: number;
  /** 更新时间（毫秒时间戳） */
  updatedAt: number;
  /** 上次触发时间（毫秒时间戳）：自动与手动触发都写，成功与失败都写 */
  lastRunAt: number | null;
  /**
   * 剩余可执行次数：
   * - `null`：不限次数，按 cron 一直执行（仅周期计划）
   * - 周期计划：数字，自动触发时自减 1，减到 0 后停止自动调度（手动触发不消耗次数，仍可执行）
   * - 单次计划：作为「是否已执行」标记，配置时固定为 1（待执行），执行后归 0（已执行）
   */
  remainingRuns: number | null;
  /** 下次执行时间（运行时计算，不持久化） */
  nextRunAt?: number | null;
  /** 启用的 feature 列表（ask_user 在 automation 中始终为 false） */
  features: Feature[];
  /** 使用的 MCP 服务器 ID 列表 */
  mcpServers: string[];
}

/**
 * 任务（Task）：调度每次触发产生的一次执行记录
 */
export interface Task {
  /** 任务的唯一标识（基于时间戳） */
  id: string;
  /** 所属调度 ID */
  scheduleId: string;
  /** 任务开始时间（毫秒时间戳） */
  startedAt: number;
  /** 任务完成时间（毫秒时间戳） */
  completedAt: number | null;
  /** 任务状态 */
  status: "running" | "success" | "error";
  /** 错误信息（可选） */
  error?: string;
  /**
   * Agent 最后一段输出的单行摘要（自动生成，仅用于列表展示）。
   * 旧任务可能没有该字段。
   */
  summary?: string;
  /**
   * 最近一次打开查看的时间（毫秒时间戳）：
   * - `null`：未读
   * - `undefined`：旧数据，按已读处理
   */
  readAt?: number | null;
}

/**
 * 数据根的解析来源。
 * - `env`：环境变量 `FELLO_DATA_ROOT`
 * - `rc`：`~/.fellorc`
 * - `default`：内置默认 `~/.fello`
 */
export type DataRootSource = "env" | "rc" | "default";

/**
 * 数据根的当前状态。
 *
 * `current` 是本进程实际使用的目录；`configured` 是环境变量 / 配置文件里的值。
 * 两者不同表示「重启后生效」。
 */
export interface DataRootState {
  /** 本进程正在使用的数据根。 */
  current: string;
  /** 环境变量 / 配置文件中配置的数据根；`null` 表示使用默认。 */
  configured: string | null;
  /** `configured` 的来源。 */
  source: DataRootSource;
  /** 内置默认数据根（`~/.fello`）。 */
  defaultPath: string;
  /** `~/.fellorc` 的绝对路径（文件可能不存在）。 */
  rcPath: string;
  /** `~/.fellorc` 当前是否存在。 */
  rcExists: boolean;
  /** 配置在本进程启动后发生了变化，需要重启才能生效。 */
  restartRequired: boolean;
  /** 配置的数据根当前不可用（不存在 / 不是目录 / 配置文件损坏）。 */
  problem: string | null;
}

/** 拒绝写入数据根的原因。渲染层据此本地化提示文案。 */
export type DataRootProblemCode =
  | "empty"
  | "relative"
  | "missing"
  | "not-directory"
  | "unreadable"
  | "same"
  | "filesystem-root"
  | "home-directory"
  | "inside-current"
  | "contains-current"
  | "not-writable"
  | "not-empty"
  | "env-locked";

export interface DataRootProblem {
  code: DataRootProblemCode;
  /** 相关路径（`missing` / `not-directory` 等）。 */
  path?: string;
}

/** `setDataRoot` 的结果。校验失败不算异常，用 `ok: false` 返回。 */
export interface DataRootSetResult {
  ok: boolean;
  changed: boolean;
  path: string;
  problem?: DataRootProblem;
}

/**
 * 排障用的运行时诊断信息（只读，不参与业务逻辑）。
 *
 * `memoryBytes` 在 Electron 下是全部应用进程（Browser / Renderer / GPU …）工作集之和，
 * 在 headless server 下是当前进程的 RSS；`memoryScope` 标明是哪一种。
 */
export interface DiagnosticsInfo {
  nodeVersion: string;
  platform: string;
  arch: string;
  /** Electron 版本；WebUI / headless server 下为 null。 */
  electronVersion: string | null;
  /** Chromium 版本；WebUI / headless server 下为 null。 */
  chromeVersion: string | null;
  /** 是否打包后的应用；WebUI / headless server 下为 null。 */
  packaged: boolean | null;
  /** 主进程启动至今的秒数。 */
  uptimeSeconds: number;
  /** 内存占用（字节），含义见 `memoryScope`。 */
  memoryBytes: number;
  memoryScope: "app" | "process";
  timezone: string;
  /** 数据根所在卷的可用空间（字节）；取不到时为 null。 */
  freeSpaceBytes: number | null;
  /** 崩溃日志路径；headless server 下为 null。 */
  crashLogPath: string | null;
  crashLogExists: boolean;
}

/** 只有 Electron 主进程能提供的诊断字段；headless server 不提供。 */
export type ElectronDiagnostics = Pick<
  DiagnosticsInfo,
  | "electronVersion"
  | "chromeVersion"
  | "packaged"
  | "memoryBytes"
  | "crashLogPath"
  | "crashLogExists"
>;

/**
 * 进程间通信（IPC）的请求定义
 * 包含从前端（Renderer/Web）发送到后端（Main）的所有方法及其参数和返回值类型
 */
export type FelloIPCRequests = {
  /** 获取全局设置 */
  getSettings: { params: void; response: SettingsInfo };
  /** 更新全局设置 */
  updateSettings: { params: Partial<SettingsInfo>; response: void };

  /** 读取所有 OAuth MCP Server 的授权状态（不含凭证） */
  getMcpOAuthStatuses: { params: void; response: Record<string, McpOAuthStatusInfo> };
  /** 读取进行中的 OAuth 授权流程（含授权页地址），渲染层重载后恢复「粘贴回调」对话框 */
  getPendingMcpOAuthFlows: { params: void; response: McpOAuthPendingFlowInfo[] };
  /** 开始某个 MCP Server 的 OAuth 授权流程（通过事件让渲染层弹出授权对话框，用户点击后打开浏览器） */
  startMcpOAuth: { params: { serverId: string }; response: McpOAuthStatusInfo };
  /** 提交用户在 OAuth 回调页复制的回调地址，完成换 token */
  submitMcpOAuthCallback: {
    params: { serverId: string; callbackInput: string };
    response: McpOAuthStatusInfo;
  };
  /** 清除某个 MCP Server 已保存的 OAuth 凭证 */
  clearMcpOAuth: { params: { serverId: string }; response: void };

  /**
   * 读取数据根状态（只读）。
   * 写入走同一个通道，但只接受桌面端（`transport === "ipc"`）的调用。
   */
  getDataRoot: { params: void; response: DataRootState };
  /**
   * 修改数据根（写入 `~/.fellorc`）。
   * 只允许桌面渲染层调用；通过 WebUI / WS 到达的请求会被后端拒绝。
   */
  setDataRoot: { params: { target: string | null }; response: DataRootSetResult };
  /** 读取运行时诊断信息（版本 / 运行时长 / 内存 / 时区 / 可用空间 / 崩溃日志）。 */
  getDiagnostics: { params: void; response: DiagnosticsInfo };

  /** 启动 Web UI 服务 */
  startWebUIServer: { params: { port?: number; token?: string }; response: WebUIStatus };
  /** 停止 Web UI 服务 */
  stopWebUIServer: { params: void; response: WebUIStatus };
  /** 获取当前 Web UI 服务的状态 */
  getWebUIStatus: { params: void; response: WebUIStatus };

  /** 获取公网隧道状态及可用提供方（检测本机是否安装 devtunnel / ngrok） */
  getTunnelStatus: { params: { refresh?: boolean }; response: TunnelInfo };
  /** 通过指定提供方为当前 WebUI 端口开启公网隧道 */
  startTunnel: { params: { provider: TunnelProvider }; response: TunnelStatus };
  /** 关闭指定提供方的公网隧道（其它提供方不受影响） */
  stopTunnel: { params: { provider: TunnelProvider }; response: TunnelStatus };
  /** 把文本渲染为二维码（SVG data URL），供设置页扫码打开访问地址 */
  generateQrCode: { params: { text: string }; response: { dataUrl: string } };

  /** 获取所有已安装的 Skills */
  getSkillsCatalog: {
    params: { all?: boolean; projectId?: string };
    response: SkillInfo[];
  };
  /** 读取 Skill 文件内容 */
  readSkillFile: { params: { skillId: string; projectId?: string }; response: string };
  /** 获取 Skill 的本地文件系统路径 */
  getSkillFileSystemFilePath: { params: { skillId: string; projectId?: string }; response: string };
  /** 卸载 Skill */
  uninstallSkill: { params: { skillId: string; projectId?: string }; response: void };
  /** 搜索在线 Skills */
  searchSkillsFromSkillsSh: {
    params: { query: string };
    response: Array<{ name: string; source: string; installs: number; skillId: string }>;
  };
  /** 下载并安装 Skill */
  installSkillFromSkillsSh: { params: { source: string; slug: string }; response: void };
  /** 搜索 SkillHub 市场 */
  searchSkillsFromSkillhub: {
    params: { query: string };
    response: Array<{
      skillId: string;
      name: string;
      description: string;
      author: string;
      downloads: number;
    }>;
  };
  /** 从 SkillHub 下载并安装 Skill */
  installSkillFromSkillhub: { params: { slug: string }; response: void };

  /** 获取所有会话列表 */
  listSessions: { params: void; response: SessionInfo[] };
  /** 获取所有项目列表 */
  listProjects: { params: void; response: ProjectInfo[] };
  /** 添加新项目（通常通过选择目录）。`cwd` 必须存在且为目录，否则抛错（`Not a directory: <cwd>`） */
  addProject: { params: string; response: ProjectInfo };
  /** 重命名项目 */
  renameProject: { params: { projectId: string; title: string }; response: void };
  /** 删除项目 */
  deleteProject: { params: string; response: void };

  /** 创建新会话 */
  newSession: {
    params: {
      projectId: string;
      agentId: string;
      mcpServers?: string[];
      features?: Feature[];
      permissionMode?: "ask" | "allow-all";
    };
    response: {
      /** Fello 侧的会话唯一标识 */
      sessionId: string;
      /** 代理的初始化信息（如支持的能力、名称、版本等） */
      initializeInfo: InitializeResponse | null;
      /** 该会话当前可用的模型状态（列表及选中项） */
      models: SessionModelState | null;
      /** 该会话当前可用的模式状态（列表及选中项） */
      modes: SessionModeState | null;
      /** 该会话当前可用的思考级别状态 */
      thoughtLevels: SessionThoughtLevelState | null;
    };
  };
  /** 加载已有会话 */
  loadSession: {
    params: { sessionId: string; force?: boolean };
    response: {
      /** Fello 侧的会话唯一标识 */
      sessionId: string;
      /** 代理的初始化信息（如支持的能力、名称、版本等） */
      initializeInfo: InitializeResponse | null;
      /** 该会话当前可用的模型状态（列表及选中项） */
      models: SessionModelState | null;
      /** 该会话当前可用的模式状态（列表及选中项） */
      modes: SessionModeState | null;
      /** 该会话当前可用的思考级别状态 */
      thoughtLevels: SessionThoughtLevelState | null;
    };
  };
  /** 获取会话历史分段 */
  getSessionHistorySegment: {
    params: { sessionId: string; segmentId?: number };
    response: {
      segmentId: number;
      previousSegmentId?: number;
      messages: SessionNotificationFelloExt[];
    };
  };
  /** 获取会话 token 使用记录（Fello 自己的 api-agent 每轮写入 token-usage.jsonl）。 */
  getSessionTokenUsage: {
    params: { sessionId: string };
    response: {
      records: SessionTokenUsage[];
    };
  };
  /** 导出会话的序列化 JSON，供渲染层触发下载。 */
  exportSession: {
    params: { sessionId: string };
    response: { filename: string; json: string };
  };
  /** 获取所有个人助理的配置列表（按创建时间升序）。 */
  listAssistants: { params: void; response: AssistantConfig[] };
  /** 创建一个个人助理，并返回它的配置。 */
  createAssistant: {
    params: { name?: string; sourceAgentId: string; mcpServers: string[] };
    response: AssistantConfig;
  };
  /** 立即更新名称 / disabled（仅这两个字段立即生效）。 */
  updateAssistantConfig: {
    params: { assistantId: string; patch: { name?: string; disabled?: boolean } };
    response: AssistantConfig;
  };
  /** 删除个人助理及其全部数据目录。 */
  deleteAssistant: { params: { assistantId: string }; response: void };
  /** 获取指定个人助理的状态。 */
  getAssistantStatus: { params: { assistantId: string }; response: AssistantStatus };
  /** 关闭助理当前的 Dream 失败提示（清空 status.dreamError 并广播）。 */
  dismissAssistantDreamError: { params: { assistantId: string }; response: void };
  /** 立即手动执行一次 Dream（记忆沉淀）；返回是否已启动以及未启动的原因。 */
  runAssistantDream: {
    params: { assistantId: string };
    response: AssistantDreamStartResult;
  };
  /**
   * 取消正在执行的 Dream；返回是否确实中止了一个在跑的 Dream。
   * `pausePendingPrompts` 供输入区停止按钮使用：与取消回合一致，先暂停待发送队列。
   */
  cancelAssistantDream: {
    params: { assistantId: string; pausePendingPrompts?: boolean };
    response: boolean;
  };
  /** 获取助理数据目录（config.json / agent / diary / session）的绝对路径。 */
  getAssistantDataSystemPath: { params: { assistantId: string }; response: string };
  /** 获取助理当前的所有 worker 及其状态。 */
  listAssistantWorkers: { params: { assistantId: string }; response: AssistantWorkerInfo[] };
  /** 获取某个 worker 的只读历史分段（原始 ACP 通知，供详情页回放）。 */
  getAssistantWorkerHistorySegment: {
    params: { assistantId: string; workerId: string; segmentId?: number };
    response: AssistantWorkerHistorySegment;
  };
  /** 获取个人助理的全部提醒（含已停用）。 */
  listAssistantReminders: { params: { assistantId: string }; response: AssistantReminderList };
  /** 获取个人助理的全部日记条目（新的在前）。 */
  listAssistantDiaries: { params: { assistantId: string }; response: AssistantDiary[] };
  /** 读取一篇日记的原始 Markdown。 */
  readAssistantDiary: {
    params: { assistantId: string; file: string };
    response: { file: string; content: string; truncated: boolean };
  };
  /** 读取助理长期记忆 memory.md 的原始 Markdown；文件不存在时返回空字符串。 */
  readAssistantMemory: {
    params: { assistantId: string };
    response: { content: string };
  };
  /**
   * 写入新的配置并重启个人助理 bridge。
   * 这是 header 配置（来源 Agent / MCP / Dream）唯一的生效入口；不调用则改动只存在于 UI。
   */
  restartAssistant: {
    params: {
      assistantId: string;
      config?: Pick<AssistantConfig, "sourceAgentId" | "mcpServers" | "dream">;
    };
    response: AssistantConfig;
  };
  /** 向会话发送用户 Prompt */
  sendPrompt: {
    params: {
      sessionId: string;
      contents: ContentBlock[];
    };
    /**
     * `error`（可选）：agent 在正常响应里报告失败原因时由适配器提取，
     * 例如 CodeBuddy 的 `stopReason: "refusal"` + `_meta["codebuddy.ai/errorMessage"]`。
     * `queued`：这一轮没有开始，消息已进入待发送队列（助理 Dream 竞态）；
     * 渲染层据此撤掉乐观消息，不要当成错误提示。
     */
    response: {
      stopReason: string;
      error?: string;
      queued?: boolean;
    };
  };
  /** 取消当前正在生成的回答/任务 */
  cancelPrompt: { params: { sessionId: string }; response: void };
  /**
   * 流式生成期间把 Prompt 暂存到 backend 内存；autoSend=true 时由正常 end_turn 自动续发，
   * 取消 / 报错 / iLink 接管会暂停。返回队列状态，渲染层直接据此刷新待发送区。
   */
  enqueuePendingPrompt: {
    params: { sessionId: string; contents: ContentBlock[] };
    response: PendingPromptsState;
  };
  /** 读取 backend 内存中的待发送 Prompt 列表（窗口重连 / 重开后恢复）。 */
  listPendingPrompts: { params: { sessionId: string }; response: PendingPromptsState };
  /** 取消一条待发送 Prompt。 */
  cancelPendingPrompt: {
    params: { sessionId: string; id: string };
    response: PendingPromptsState;
  };
  /** 登记立即发送一条待发送 Prompt；是否可执行由 backend flush 判断（streaming / Dream / wake），剩余项在该轮正常结束后继续 FIFO。 */
  sendPendingPromptNow: { params: { sessionId: string; id: string }; response: void };

  /** 开始一次实时语音识别会话 */
  startRealtimeAsr: {
    params: { clientId: string; asrSessionId: string };
    response: { ok: boolean };
  };
  /** 发送一帧 Base64 编码的 16-bit PCM 音频 */
  sendRealtimeAsrFrame: {
    params: { clientId: string; asrSessionId: string; audioB64: string };
    response: void;
  };
  /** 停止一次实时语音识别会话 */
  stopRealtimeAsr: {
    params: { clientId: string; asrSessionId: string };
    response: void;
  };

  /** 开始一次语音合成会话（使用启用中的 TTS Provider） */
  startTts: {
    params: { ttsSessionId: string };
    response: { ok: boolean };
  };
  /**
   * 向语音合成会话提交**一句话**。
   *
   * 文本整理（markdown 净化 + 分句）在渲染层完成，主进程保持无状态：
   * 收到即 `sendText` + `flush`，把音频分片通过 `tts-audio` 推回渲染层播放。
   */
  speakTts: {
    params: { ttsSessionId: string; text: string };
    response: void;
  };
  /** 结束一次语音合成会话（补发尾部未成句文本后关闭） */
  endTts: {
    params: { ttsSessionId: string };
    response: void;
  };

  /** 响应通用 askUser 请求（支持自定义选项） */
  respondAskUser: {
    params: { sessionId: string; askUserId: string; value: string | null; reason?: string };
    response: void;
  };
  /** 获取指定 session 中所有 pending 的 askUser 请求（用于窗口重连后恢复） */
  getPendingAskUserRequests: {
    params: { sessionId: string };
    response: AskUserRequest[];
  };
  /** 响应 ACP elicitation（url 模式）请求 */
  respondElicitation: {
    params: { elicitationId: string; action: ElicitationAction };
    response: void;
  };
  /** 获取所有 pending 的 elicitation（url 模式）请求（用于窗口重连后恢复） */
  getPendingElicitations: {
    params: void;
    response: ElicitationRequest[];
  };
  /**
   * 更新会话属性（用户标题 / mcpServers / features / permissionMode 等）。
   * `userTitle` 属于「用户手动改名」：写入后 Agent 的标题变更不再生效；
   * 传 `null` 或空串表示清除用户标题，回落到 Agent 标题。
   */
  updateSession: {
    params: { sessionId: string } & Partial<
      Pick<SessionInfo, "userTitle" | "mcpServers" | "features" | "permissionMode">
    >;
    response: void;
  };
  /** 更改会话的工作目录 */
  changeWorkDir: {
    params: { sessionId: string };
    response: { ok: boolean; cwd: string | null };
  };
  /** 将文件复制到当前会话的工作目录 */
  copyFileToWorkspace: {
    params: { projectId: string; sourcePath: string; destDir?: string };
    response: { success: boolean; destPath: string };
  };
  /** 读取 URL (本地文件或 http 链接) 并转换为 Base64 (Data URL) */
  readUrlAsDataUrl: {
    params: { url: string; mimeType?: string };
    response: string;
  };
  /** 关闭会话及其 Agent bridge，但保留本地会话和历史记录 */
  closeSession: { params: { sessionId: string }; response: void };
  /** 删除会话 */
  deleteSession: { params: string; response: void };
  /** 获取会话存储目录的绝对路径 */
  getSessionDataSystemPath: { params: { sessionId: string }; response: string | null };
  /** 重置 Agent：关闭其所有会话并清理 bridge，不删除持久化数据 */
  resetAgent: { params: { agentId: string }; response: void };
  /** 清理 Agent 的所有会话（关闭 bridge 会话 + 删除本地数据 + 停 socket 服务），不删除 Agent 配置 */
  clearAgentSessions: { params: { agentId: string }; response: { deletedSessionIds: string[] } };
  /**
   * 获取系统文件路径
   * 该接口专门用于获取底层操作系统真实的路径（包含原生路径分隔符如 `\` 或 `/`）。
   * 其他涉及项目内文件的相对路径接口（如 searchFiles, readDir 等）均统一返回 POSIX 风格路径（`/`）。
   */
  getSystemFilePath: {
    params: { projectId: string; path: string; isAbsolute?: boolean };
    response: string;
  };

  /** 获取当前会话可用的模型状态 */
  getModels: {
    params: { sessionId: string };
    response: SessionModelState | null;
  };
  /** 设置当前会话使用的模型 */
  setModel: { params: { sessionId: string; modelId: string }; response: void };

  /**
   * 获取某个 Agent 的模型候选，用于表单里的模型输入提示。
   * API agent 实时请求 `/models`；stdio agent 读取最近一次会话缓存的模型列表。
   * 属于 best-effort 提示数据：拿不到时返回空数组，不影响表单可自由输入。
   */
  listAgentModels: { params: { agentId: string }; response: ModelInfo[] };

  /** 获取当前会话可用的模式状态 */
  getModes: {
    params: { sessionId: string };
    response: SessionModeState | null;
  };
  /** 设置当前会话使用的工作模式 */
  setMode: { params: { sessionId: string; modeId: string }; response: void };

  /** 获取当前会话可用的思考级别状态 */
  getThoughtLevels: {
    params: { sessionId: string };
    response: SessionThoughtLevelState | null;
  };
  /** 设置当前会话使用的思考级别 */
  setThoughtLevel: { params: { sessionId: string; thoughtLevelId: string }; response: void };

  /**
   * 搜索项目中的文件
   * 注意：为了保证跨平台的稳定匹配，前端发送的 `query` 在底层会被标准化为 POSIX 路径（`/` 分隔）。
   * 返回的 `id` 统一为 POSIX 相对路径，用于组件间传递及 API 调用。
   * 返回的 `filename` 保持原生操作系统的相对路径分隔符，专门用于 UI 展示。
   */
  searchFiles: {
    /** `limit` caps the returned results (default 10, max 100). */
    params: { projectId: string; query?: string; limit?: number };
    response: Array<{
      id: string;
      filename: string;
      isFolder: boolean;
      /** Fuse 匹配区间（闭区间，索引对应 POSIX `id`）；空 query 不返回。 */
      matches?: Array<[number, number]>;
    }>;
  };
  /**
   * 读取目录内容
   * 返回的节点 `id` 统一为 POSIX 风格的相对路径，用于保证多平台的一致性。
   * 每个节点带 `ignored` 标记：被 .gitignore 排除时为 true（前端用于置灰展示）。
   */
  readDir: {
    params: { projectId: string; relativePath?: string };
    response: { id: string; name: string; isFolder: boolean; ignored: boolean }[];
  };
  /** 创建新文件或文件夹 */
  createFile: {
    params: {
      projectId: string;
      relativePath: string;
      isFolder: boolean;
      /** External folder import may merge into an existing directory. */
      allowExistingFolder?: boolean;
    };
    response: void;
  };
  /** 删除文件或文件夹 */
  deleteFile: { params: { projectId: string; relativePath: string }; response: void };
  /** 获取当前操作系统平台（如 'win32', 'darwin', 'linux'） */
  getPlatform: { params: void; response: string };
  /** 重命名文件或文件夹 */
  renameFile: {
    params: { projectId: string; oldRelativePath: string; newRelativePath: string };
    response: void;
  };
  /** 移动文件或文件夹 */
  moveFile: {
    params: { projectId: string; oldRelativePath: string; newRelativePath: string };
    response: void;
  };
  /** 读取文件内容 */
  readFile: {
    params: { projectId: string; relativePath: string; encoding?: "utf8" | "base64" };
    response: string;
  };
  /** 写入文件内容（UTF-8 文本） */
  writeFile: {
    params: { projectId: string; relativePath: string; content: string };
    response: void;
  };
  /** 获取文件元信息（大小、是否为文件、是否为二进制等） */
  getFileInfo: {
    params: { projectId: string; relativePath: string };
    response: { size: number; isFile: boolean; isBinary: boolean } | null;
  };
  /** 写入外部文件到项目中 */
  writeExternalFile: {
    params: { projectId: string; fileName: string; base64: string; destRelativeDir?: string };
    response: void;
  };

  /** 注册客户端 */
  registerClient: { params: { clientId: string }; response: void };

  /**
   * Web Push：取 VAPID 公钥，并按 endpoint 核对当前浏览器的订阅在服务端是否还有记录。
   * 仅 WebUI 使用。
   */
  getWebPushState: {
    params: { endpoint?: string };
    response: { publicKey: string; registered: boolean };
  };
  /** Web Push：保存当前浏览器的订阅。 */
  subscribeWebPush: {
    params: { subscription: { endpoint: string; keys: { p256dh: string; auth: string } } };
    response: void;
  };
  /** Web Push：删除指定 endpoint 的订阅。 */
  unsubscribeWebPush: { params: { endpoint: string }; response: void };
  /** Web Push：列出服务端保存的订阅（含 endpoint 与创建时间，不含推送密钥）。 */
  listWebPushSubscriptions: {
    params: void;
    response: { endpoint: string; createdAt: number }[];
  };
  /** Web Push：给指定订阅发送一条测试通知；订阅已失效（404/410）时会移除并返回 gone。 */
  testWebPush: {
    params: { endpoint: string };
    response: { ok: boolean; gone?: boolean; statusCode?: number };
  };

  /** 创建终端实例 */
  createTerminal: {
    params: { projectId: string; cwd?: string; cols?: number; rows?: number; clientId?: string };
    response: { terminalId: string };
  };
  /** 向终端写入数据（如用户输入） */
  writeTerminal: {
    params: { terminalId: string; data: string };
    response: { ok: boolean };
  };
  /** 根据客户端 ID 批量销毁其创建的所有终端 */
  killTerminalsByClient: {
    params: { clientId: string };
    response: { terminalIds: string[] };
  };
  /** 终止并销毁终端 */
  killTerminal: {
    params: { terminalId: string };
    response: { terminalId?: string };
  };
  /** 调整终端尺寸 */
  resizeTerminal: {
    params: { terminalId: string; cols: number; rows: number };
    response: { ok: boolean };
  };
  /** 获取代理专属终端的输出内容 */
  getAgentTerminalOutput: { params: { sessionId: string; terminalId: string }; response: string };
  /** 终止指定的代理专属终端（SIGTERM），用于停止卡住的 Shell 工具调用 */
  killAgentTerminal: { params: { sessionId: string; terminalId: string }; response: void };

  /**
   * 获取项目目录下的 Git 状态（当前分支、文件变更等）
   * 返回的 `files` 对象的 key 均为统一转换为 POSIX 风格的相对路径。
   */
  getGitStatus: {
    params: { projectId: string; cwd?: string };
    response: { branch: string; files: Record<string, string> } | null;
  };
  /** iLink: 获取连接状态 */
  getIlinkStatus: {
    params: void;
    response: {
      connected: boolean;
      userId?: string;
      accountId?: string;
      qrcodeUrl?: string;
      error?: string;
    };
  };
  /** iLink: 开始登录流程，返回二维码 */
  startIlinkLogin: {
    params: void;
    response: { qrcode: string; qrcodeImgUrl: string };
  };
  /** iLink: 轮询扫码状态 */
  pollIlinkQrcode: {
    params: { qrcode: string };
    response: { status: IlinkQrcodeState };
  };
  /** iLink: 断开连接 */
  stopIlink: {
    params: { logout: boolean };
    response: void;
  };
  /** iLink: 设置活跃 session（传空字符串清除） */
  setActiveIlinkSession: {
    params: { sessionId: string };
    response: void;
  };
  /** iLink: 获取当前活跃 session ID */
  getActiveIlinkSession: {
    params: void;
    response: { sessionId: string | null };
  };

  // ── Automation IPC ────────────────────────────────────────────────

  /** 获取服务端时区 */
  getServerTimezone: {
    params: void;
    response: string;
  };
  /** 获取所有调度列表 */
  listSchedules: {
    params: void;
    response: Schedule[];
  };
  /** 创建调度 */
  createSchedule: {
    params: {
      name: string;
      agentId: string;
      modelId?: string;
      prompt: string;
      cron: { type: "cron" | "once" | "manual"; expr?: string; at?: number };
      /** 剩余执行次数，null / 不传表示不限次数 */
      remainingRuns?: number | null;
      features?: Feature[];
      mcpServers?: string[];
    };
    response: Schedule;
  };
  /** 更新调度 */
  updateSchedule: {
    params: { scheduleId: string; updates: Partial<Omit<Schedule, "id" | "createdAt">> };
    response: Schedule;
  };
  /** 删除调度 */
  deleteSchedule: {
    params: { scheduleId: string };
    response: void;
  };
  /** 手动立即触发调度 */
  triggerSchedule: {
    params: { scheduleId: string };
    response: Task;
  };
  /** 获取调度的任务历史 */
  getTasks: {
    params: { scheduleId: string };
    response: Task[];
  };
  /** 任务产物目录对应的虚拟 project（id + cwd），供共享文件面板使用。 */
  getTaskProject: {
    params: { scheduleId: string; taskId: string };
    response: { projectId: string; cwd: string };
  };
  /** 删除调度某次任务及其文件 */
  deleteTask: {
    params: { scheduleId: string; taskId: string };
    response: void;
  };
  /** 设置任务已读/未读状态（批量操作由前端逐条调用，不要求原子性） */
  setTaskRead: {
    params: { scheduleId: string; taskId: string; read: boolean };
    response: Task;
  };

  /** 获取 shareToUser 文件的系统绝对路径 */
  getShareFileSystemPath: {
    params: { sessionId: string; sharePath: string };
    response: string;
  };

  // ── Memory ─────────────────────────────────────────────────────────
  /** 获取指定项目的记忆条目 */
  getMemory: {
    params: { projectId: string };
    response: {
      version: number;
      entries: Array<{ id: string; weight: number; text: string; date: string; tags: string[] }>;
    } | null;
  };
  /** 删除指定项目的单条记忆条目（按运行时派生的条目 ID） */
  deleteMemoryEntry: {
    params: { projectId: string; entryId: string };
    response: boolean;
  };
  /** 清除指定项目的记忆（删除 memory.json） */
  clearMemory: {
    params: { projectId: string };
    response: void;
  };
  /** 获取指定项目 memory.json 的系统文件路径 */
  getMemorySystemFilePath: {
    params: { projectId: string };
    response: string | null;
  };
};

/**
 * 进程间通信（IPC）的事件定义
 * 包含从后端（Main）推送到前端（Renderer/Web）的所有事件及其载荷类型
 */
export type FelloIPCEvents = {
  /** 个人助理列表或配置（名称 / disabled / 删除）发生变更。 */
  "assistants-changed": AssistantConfig[];
  /** 某个个人助理的连接、模型和流式状态变更。 */
  "assistant-status-changed": { assistantId: string; status: AssistantStatus };
  /** 个人助理提醒的任何变更后推送完整列表。 */
  "assistant-reminders-changed": { assistantId: string } & AssistantReminderList;
  /** 个人助理 worker 列表或状态变更后推送完整列表。 */
  "assistant-workers-changed": { assistantId: string; workers: AssistantWorkerInfo[] };
  /** 某个 worker 的实时 ACP 通知（只读详情页使用）。 */
  "assistant-worker-update": {
    assistantId: string;
    workerId: string;
    notification: SessionNotificationFelloExt;
  };
  /** 单个会话配置或元数据发生变更时触发（如改名、切换模型），用于前端进行原子级 UI 更新 */
  "session-changed": { session: SessionInfo };
  /**
   * 会话状态更新的事件（如消息流、状态变更等）。
   * 个人助理是伪会话，同样走这里：`sessionId` 即 `assistantId`。
   */
  "session-update": { sessionId: string; notification: SessionNotificationFelloExt };
  /** 通用 askUser 请求事件（替换 permission-request） */
  "ask-user-request": AskUserRequest;
  /** 通用 askUser 响应事件（替换 permission-resolved） */
  "ask-user-response": AskUserResponse;
  /** ACP elicitation（url 模式）请求：需要用户确认后去浏览器完成站外操作 */
  "elicitation-request": ElicitationRequest;
  /** ACP elicitation（url 模式）已响应（或已超时/被取消），渲染层据此收起卡片 */
  "elicitation-response": { elicitationId: string; action: ElicitationAction };
  /** Electron 原生通知点击后，请求 renderer 打开对应 session */
  "open-session-requested": { sessionId: string };
  /** 点击提醒的系统通知后，请求前端打开对应的个人助理页面。 */
  "open-assistant-requested": { assistantId: string };
  /** 点击自动化任务结束的系统通知后，请求前端打开对应任务详情页。 */
  "open-automation-task-requested": { scheduleId: string; taskId: string };
  /**
   * MCP OAuth 流程要求渲染层弹出授权对话框（提示该 server 需要登录，用户点击后打开授权页并粘贴回调）。
   * `resumeAtPaste` 为 true 表示用户已通过 ACP elicitation 确认并打开过授权页，直接进入粘贴回调步骤。
   */
  "mcp-oauth-open-url": { serverId: string; url: string; resumeAtPaste?: boolean };
  /** 某个 MCP Server 的 OAuth 授权状态发生变化 */
  "mcp-oauth-status-changed": McpOAuthStatusInfo;
  /** 个人助理提醒到点时发出，由主进程决定是否显示系统通知。 */
  "assistant-reminder-due": {
    assistantId: string;
    /** Assistant display name, used as the native notification title. */
    name: string;
    id: string;
    text: string;
    dueAt: number;
  };
  /** 终端输出数据的事件 */
  "terminal-output": { terminalId: string; data: string };
  /** 终端退出的事件 */
  "terminal-exit": { terminalId: string; exitCode: number | null };
  /** 代理专属终端输出数据的事件 */
  "agent-terminal-output": { sessionId: string; terminalId: string; data: string };
  /** Web UI 服务状态变更的事件 */
  "webui-status-changed": { status: WebUIStatus };
  /** 公网隧道状态变更的事件（启动中 / 已就绪 / 出错 / 已停止） */
  "tunnel-status-changed": { status: TunnelStatus };
  /** iLink 连接状态变更的事件 */
  "ilink-status-changed": { status: ILinkStatus };
  /** iLink 活跃 session 变更的事件 */
  "ilink-active-session-changed": { sessionId: string | null };
  /**
   * 项目列表发生变更的事件（新增/删除/重命名等）
   * 用于让所有客户端（包含 WebUI）刷新 `listProjects()` 的结果。
   */
  "projects-changed": void;
  /**
   * 会话列表发生变更的事件（新增/删除/重命名等）
   * 用于让所有客户端（包含 WebUI）刷新 `listSessions()` 的结果。
   */
  "sessions-changed": void;
  /**
   * 文件系统发生变更的事件（如文件被增删改）
   * 载荷中的 `changes` 列表，在从后端发送到前端前，已被统一转换为 POSIX 风格的相对路径。
   * `selfChanges` 为可选字段：由应用自身写入（如编辑器保存）触发的变更子集，前端可按需忽略。
   */
  "fs-changed": { projectId: string; changes: string[]; selfChanges?: string[] };
  /**
   * 项目的 git 状态可能已变化（暂存、提交、切换分支等只改 `.git` 的操作）。
   * 工作区文件本身的变化走 `fs-changed`；本事件只覆盖 `.git` 内 index / HEAD 的变化。
   */
  "git-changed": { projectId: string };
  /** Prompt 开始处理（个人助理的轮次也走这里，`sessionId` 即 `assistantId`） */
  "prompt-start": { sessionId: string };
  /** Prompt 处理结束（个人助理的轮次也走这里，`sessionId` 即 `assistantId`） */
  "prompt-end": {
    sessionId: string;
    stopReason?: StopReason;
    error?: string;
    /** 仅个人助理的轮次携带：助理名称，用于系统通知标题。 */
    name?: string;
    /** 仅个人助理由系统唤醒的轮次携带，表示触发来源；用户主动发起的轮次缺省。 */
    source?: AssistantWakeSource;
    /** 本轮 Agent 最后一段回复的纯文本摘要，用于系统通知正文；没有文本时缺省。 */
    summary?: string;
  };
  /** 待发送 Prompt 列表或自动发送状态变更（入队 / 取消 / 暂停 / 自动发送后）。 */
  "pending-prompts-changed": { sessionId: string } & PendingPromptsState;
  /** 待发送 Prompt 自动发送失败；该条已从队列移除，不会自动重试。 */
  "pending-prompt-failed": { sessionId: string; error?: string; stopReason?: string };

  // ── Automation Events ─────────────────────────────────────────────

  /** 调度列表发生变更（新增/删除/更新） */
  "schedules-changed": void;
  /** 任务状态更新 */
  "task-update": { scheduleId: string; task: Task };
  /** 自动化任务执行结束（成功或失败）时发出，由主进程决定是否显示系统通知。 */
  "automation-task-finished": {
    scheduleId: string;
    /** 计划名称，用作系统通知标题。 */
    scheduleName: string;
    taskId: string;
    status: "success" | "error";
    /** 成功时 Agent 最后一段输出的单行摘要；没有文本输出时缺省。 */
    summary?: string;
  };
  /** 任务列表发生结构性变更（如删除），前端据此重新拉取列表 */
  "tasks-changed": { scheduleId: string };
  /** 实时 ASR 的 partial/final 结果 */
  "asr-transcript": {
    clientId: string;
    asrSessionId: string;
    text: string;
    isFinal: boolean;
    id?: string;
    index?: number;
    speaker?: string;
  };
  /** 实时 ASR 错误 */
  "asr-error": { clientId: string; asrSessionId: string; message: string };
  /** 实时 ASR 连接关闭 */
  "asr-closed": {
    clientId: string;
    asrSessionId: string;
    code?: number;
    reason?: string;
  };
  /** 语音合成音频分片（主进程 → 渲染层播放，默认 PCM） */
  "tts-audio": {
    ttsSessionId: string;
    audioB64: string;
    format: "pcm" | "wav" | "mp3" | "opus" | "aac" | "flac";
    sampleRate?: number;
    channels?: number;
    isFinal: boolean;
    index?: number;
  };
  /** 语音合成错误 */
  "tts-error": { ttsSessionId: string; message: string };
  /** 语音合成会话关闭 */
  "tts-closed": {
    ttsSessionId: string;
    code?: number;
    reason?: string;
  };

  // ── 外设事件（仅 Electron：WebUI 不装载外设运行时，因此不会收到） ──

  /** 外设运行时状态（连接进度、HID 权限、错误等），供设置页与运行时消费 */
  "peripheral-status": PeripheralStatus;
  /** 外设按键事件（目前只有 HID 通道需要送到渲染层；键盘通道由系统直接派发） */
  "peripheral-key": {
    peripheralId: string;
    keyId: string;
    action: "down" | "up";
    /** 需要注入的系统按键（如 Escape）；缺省表示按键已由系统派发 */
    systemKey?: string;
  };
  /**
   * 外设音频帧（已完成 ADPCM 解码的 16k/16bit/mono PCM，base64）。
   *
   * `captureId` 来自 `peripheralVoiceStart` 的返回值：收尾 flush 期间的帧仍带**上一次**
   * 采集的 id，渲染层据此丢弃不属于当前语音会话的迟到帧（否则会喂给还在 connecting
   * 的 ASR 客户端，触发 "Not connected" 错误）。
   */
  "peripheral-audio": {
    peripheralId: string;
    captureId: number;
    audioB64: string;
  };
  /** 外设音频采集开始 / 结束（含采集标识与结束原因），用于面板收尾与诊断 */
  "peripheral-audio-state": {
    peripheralId: string;
    state: "started" | "stopped";
    /** 与音频帧同一套编号：`started` 带上它，可据此判断「到底有没有开始采集」。 */
    captureId: number;
    reason?: string;
  };
};

/**
 * 完整的 Fello IPC 协议 Schema
 * 组合了所有的请求和事件定义，用于前后端类型约束和接口生成
 */
export type FelloIPCSchema = {
  /** 所有的请求-响应定义 */
  requests: FelloIPCRequests;
  /** 所有的推送事件定义 */
  events: FelloIPCEvents;
};
