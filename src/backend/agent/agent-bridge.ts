import { appendFileSync } from "fs";
import { randomUUID } from "crypto";
import type { ReminderService } from "../../assistant/reminders/service";
import type { AskUserFn } from "../../assistant/ask-user-tool";
import type { SearchFns } from "../../assistant/search-tool";
import { normalizeAcpError } from "../../shared/acp-error";
import type { ShareToUserFn } from "../../assistant/share-to-user-tool";
import {
  FS_EDIT_TEXT_FILE_METHOD,
  fsEditTextFileRequestSchema,
  type FilesystemModule,
} from "../../shared/filesystem";
import type { AssistantStorage } from "../../assistant/storage";
import type { DreamStatusUpdate } from "../../assistant/assistant-agent";
import type { WorkerService } from "../../assistant/worker/types";
import type { McpServer } from "@agentclientprotocol/sdk";
import {
  ndJsonStream,
  client,
  methods,
  PROTOCOL_VERSION,
  RequestError,
  type ClientConnection,
} from "@agentclientprotocol/sdk";
import type {
  SessionNotification,
  CompleteElicitationNotification,
  CreateElicitationRequest,
  CreateElicitationResponse,
  InitializeResponse,
  NewSessionRequest,
  NewSessionResponse,
  ResumeSessionRequest,
  ResumeSessionResponse,
  SetSessionModeRequest,
  SetSessionModeResponse,
  PromptRequest,
  PromptResponse,
  CancelNotification,
  SessionConfigOption,
  RequestPermissionRequest,
  RequestPermissionResponse,
} from "@agentclientprotocol/sdk";
import type {
  AgentInfo,
  ApiAgentInfo,
  AssistantDreamStartResult,
  SessionModelState,
  SessionModeState,
  SessionThoughtLevelState,
  SessionTokenUsageData,
} from "../../shared/schema";
import { type AgentProcess } from "./base-agent";
import { spawnStdioAgent } from "./stdio-agent";
import { spawnApiAgent } from "./api-agent";
import { spawnAssistantAgent } from "./assistant-agent";
import { AgentTerminalManager } from "./agent-terminal-manager";

// Set to true to enable ACP message logging
const ACP_VERBOSE_LOG: string | boolean = false;

export interface SetSessionModelRequest {
  sessionId: string;
  modelId: string;
}
export type SetSessionModelResponse = Record<string, never>;

export type SessionConnection = {
  sessionId: string;
};

export type SessionConnectCallback = (connection: SessionConnection) => void;
export type SessionUpdateCallback = (update: SessionNotification) => void;
export type SessionExtNotificationCallback = (method: string, params: unknown) => void;
export type PermissionRequestCallback = (
  params: RequestPermissionRequest,
) => Promise<RequestPermissionResponse>;
export type AgentTerminalOutputCallback = (
  sessionId: string,
  terminalId: string,
  data: string,
) => void;

export type PromptSendCallback = (
  sessionId: string,
  request: PromptRequest,
) => null | undefined | Promise<PromptResponse>;
export type PromptCancelCallback = (sessionId: string) => null | undefined | Promise<void>;
/**
 * Fired when a prompt round completes, with the full PromptResponse.
 * Protocol-specific interpretation lives in the adapter
 * (handlePromptCompleted): it may extract a turn-boundary timestamp and/or
 * return a human-readable error message for failures the agent reported
 * inside a successful response (e.g. CodeBuddy's refusal + errorMessage).
 */
export type PromptCompletedCallback = (
  sessionId: string,
  response: PromptResponse,
) => string | null | void;

/**
 * PromptResponse plus Fello-side extensions. `error` is set only when an
 * adapter recovered a failure reason from the agent's own metadata.
 */
export interface PromptResult extends PromptResponse {
  error?: string;
}

/**
 * Declares an agent-specific ext notification for ACPBridge to register on
 * the ACP client. The `parse` function is called by the SDK before the
 * handler runs, providing a hook for type validation/narrowing.
 */
export interface ExtNotificationSpec {
  method: string;
  parse: (params: unknown) => unknown;
}

/**
 * Declares an agent-specific ext request (agent → client) for ACPBridge to
 * register on the ACP client. Mirrors {@link ExtNotificationSpec}; the handler
 * lives on the adapter (`AcpAdapter.handleExtRequest`).
 */
export interface ExtRequestSpec {
  method: string;
  parse: (params: unknown) => unknown;
}

export type AssistantAgentInfo = {
  id: string;
  type: "assistant";
  /** Pseudo session id of this assistant (also the assistant id). */
  sessionId: string;
  storage: AssistantStorage;
  sourceAgent: ApiAgentInfo;
  getMcpServers: () => McpServer[];
  getDream: () => { maxContextTokens: number; preferredTime: string };
  getName: () => string;
  reminders: ReminderService;
  worker: WorkerService;
  askUser: AskUserFn;
  shareToUser: ShareToUserFn;
  search: SearchFns;
  onDreamStatus?: (status: DreamStatusUpdate) => void;
};

export type ACPBridgeAgentInfo = AgentInfo | AssistantAgentInfo;

export interface ACPBridgeOptions {
  agentInfo: ACPBridgeAgentInfo;
  cwd: string;
  /** Serves the agent's file requests (read, write, edit) and enforces the write protection. */
  filesystem: FilesystemModule;
  onSessionConnect: SessionConnectCallback;
  onSessionUpdate: SessionUpdateCallback;
  onExtNotification: SessionExtNotificationCallback;
  onPermissionRequest: PermissionRequestCallback;
  /**
   * ACP elicitation（url 模式，`elicitation/create`）：需要用户确认后去浏览器完成站外操作。
   * 不提供时一律回 decline（该 bridge 没有可用的 UI 通道）。
   */
  onElicitationRequest?: (params: CreateElicitationRequest) => Promise<CreateElicitationResponse>;
  /** ACP elicitation 完成通知（`elicitation/complete`）：撤掉仍在等待的卡片。 */
  onElicitationComplete?: (params: CompleteElicitationNotification) => void;
  onAgentTerminalOutput: AgentTerminalOutputCallback;

  onPromptSend?: PromptSendCallback;
  onPromptCancel?: PromptCancelCallback;
  /** Fired when a prompt round completes, with the agent's protocol-clock
   * timestamp (PromptResponse._meta.timestamp, epoch ms). Adapters use it as
   * a turn-boundary for replay detection. Optional. */
  onPromptCompleted?: PromptCompletedCallback;
  /** Ext notification specs to register on the ACP client. Declared by
   * adapters (acp-adapters/adapters.ts) — keeps method names co-located
   * with the handler logic, out of this file. */
  extNotificationSpecs: ExtNotificationSpec[];
  /** Ext request specs to register on the ACP client (agent → client requests, e.g.
   * `_kiro/openExternalUrl`). Declared by adapters. */
  extRequestSpecs?: ExtRequestSpec[];
  /** Handler for registered ext requests. Returns the JSON-RPC result; null/undefined →
   * method-not-found 错误。 */
  onExtRequest?: (method: string, params: unknown) => unknown | Promise<unknown>;
  /** Extra fields merged into `clientCapabilities` in initialize (adapter contributions,
   * e.g. `_meta.kiro.openExternalUrl`). */
  clientCapabilitiesExtra?: Record<string, unknown>;
  /** Agent env vars to inject when spawning the stdio process. Declared by
   * adapters (acp-adapters/adapters.ts) — keeps protocol-specific env
   * co-located with the adapter that owns it. */
  agentEnv: Record<string, string>;
  /**
   * 进程内 API Agent 的每轮 token 用量（含本地 breakdown）。
   * 这是 Fello 私有旁路，不走 ACP 协议：api-agent 与 backend 同进程，直接回调，
   * 后端据此写 token-usage.jsonl 供「查看明细」；stdio 第三方 agent 永远不会触发它。
   */
  onTokenUsage?: (sessionId: string, usage: SessionTokenUsageData) => void;
}

/**
 * ACPBridge
 * 该类是对 Agent Client Protocol (ACP) SDK 及其底层子进程的纯粹封装。
 *
 * ⚠️ 关键警告：
 * 在 ACPBridge 的所有 API（如 newSession、loadSession、sendPrompt 等）中，
 * 它们所接收或返回的 `sessionId` 参数，在业务语义上均对应于
 * `src/shared/schema.ts` 中定义的 `SessionInfo.resumeId`。
 *
 * 绝对不要混淆传入 Fello 自身的 `SessionInfo.id`，否则会导致底层 Agent 无法识别会话。
 */
export class ACPBridge {
  private process: AgentProcess | null = null;
  private connection: ClientConnection | null = null;

  public onSessionConnect: SessionConnectCallback;
  public onSessionUpdate: SessionUpdateCallback;
  public onExtNotification: SessionExtNotificationCallback;
  public onPermissionRequest: PermissionRequestCallback;

  private _isConnected = false;
  private _initializeInfo: InitializeResponse | null = null;
  private _modelStates = new Map<string, SessionModelState>();
  private _modeStates = new Map<string, SessionModeState>();
  private _thoughtLevelStates = new Map<string, SessionThoughtLevelState>();
  private _loadedSessions = new Set<string>();
  private _sessionsCwdMap = new Map<string, string>();
  private _configOptions = new Map<string, SessionConfigOption[]>();

  public terminalManager: AgentTerminalManager;

  constructor(
    public id: string,
    private options: ACPBridgeOptions,
  ) {
    this.onSessionConnect = options.onSessionConnect;
    this.onSessionUpdate = options.onSessionUpdate;
    this.onExtNotification = options.onExtNotification;
    this.onPermissionRequest = options.onPermissionRequest;
    this.terminalManager = new AgentTerminalManager(options.onAgentTerminalOutput);
  }

  get isConnected() {
    return this._isConnected;
  }

  get initializeInfo() {
    return this._initializeInfo;
  }

  isSessionLoaded(sessionId: string): boolean {
    return this._loadedSessions.has(sessionId);
  }

  /**
   * ⚠️ 获取指定会话的模型状态
   * @param sessionId ACP 侧的会话标识（即 Fello 业务中的 SessionInfo.resumeId）
   */
  getModelState(sessionId: string): SessionModelState | null {
    return this._modelStates.get(sessionId) ?? null;
  }

  /**
   * ⚠️ 获取指定会话的模式状态
   * @param sessionId ACP 侧的会话标识（即 Fello 业务中的 SessionInfo.resumeId）
   */
  getModeState(sessionId: string): SessionModeState | null {
    return this._modeStates.get(sessionId) ?? null;
  }

  /**
   * ⚠️ 获取指定会话的思考级别状态
   * @param sessionId ACP 侧的会话标识（即 Fello 业务中的 SessionInfo.resumeId）
   */
  getThoughtLevelState(sessionId: string): SessionThoughtLevelState | null {
    return this._thoughtLevelStates.get(sessionId) ?? null;
  }

  private normalizeSelectOptions(
    options:
      | Array<{ value: string; name: string; description?: string | undefined | null }>
      | Array<{
          options: Array<{ value: string; name: string; description?: string | undefined | null }>;
        }>,
  ): Array<{ value: string; name: string; description?: string | undefined | null }> {
    if (!Array.isArray(options) || options.length === 0) return [];
    const first = options[0] as { value?: unknown; options?: unknown };
    if (typeof first?.value === "string") {
      return (
        options as Array<{ value: string; name: string; description?: string | undefined | null }>
      ).map((item) => ({
        value: item.value,
        name: item.name,
        description: item.description,
      }));
    }
    return (
      options as Array<{
        options: Array<{ value: string; name: string; description?: string | undefined | null }>;
      }>
    ).flatMap((group) =>
      group.options.map((item) => ({
        value: item.value,
        name: item.name,
        description: item.description,
      })),
    );
  }

  private applyConfigOptions(
    sessionId: string,
    configOptions: SessionConfigOption[] | null | undefined,
  ): void {
    if (!configOptions) return;
    this._configOptions.set(sessionId, configOptions);

    // configOptions is a full set, so a missing category means the capability
    // is gone (e.g. thought_level disappears when switching to a model without
    // effort support) — clear it rather than leaving stale state behind.
    const modelOption = configOptions.find(
      (option) => option.type === "select" && option.category === "model",
    );
    if (modelOption) {
      const selectOption = modelOption as Extract<SessionConfigOption, { type: "select" }>;
      const availableModels = this.normalizeSelectOptions(selectOption.options).map((item) => ({
        modelId: item.value,
        name: item.name,
        description: item.description,
      }));
      this._modelStates.set(sessionId, {
        currentModelId: selectOption.currentValue,
        availableModels,
      });
    } else {
      this._modelStates.delete(sessionId);
    }

    const modeOption = configOptions.find(
      (option) => option.type === "select" && option.category === "mode",
    );
    if (modeOption) {
      const selectOption = modeOption as Extract<SessionConfigOption, { type: "select" }>;
      const availableModes = this.normalizeSelectOptions(selectOption.options).map((item) => ({
        id: item.value,
        name: item.name,
        description: item.description,
      }));
      this._modeStates.set(sessionId, {
        currentModeId: selectOption.currentValue,
        availableModes,
      });
    } else {
      this._modeStates.delete(sessionId);
    }

    const thoughtLevelOption = configOptions.find(
      (option) => option.type === "select" && option.category === "thought_level",
    );
    if (thoughtLevelOption) {
      const selectOption = thoughtLevelOption as Extract<SessionConfigOption, { type: "select" }>;
      const availableThoughtLevels = this.normalizeSelectOptions(selectOption.options).map(
        (item) => ({
          id: item.value,
          name: item.name,
          description: item.description,
        }),
      );
      this._thoughtLevelStates.set(sessionId, {
        currentThoughtLevelId: selectOption.currentValue,
        availableThoughtLevels,
      });
    } else {
      this._thoughtLevelStates.delete(sessionId);
    }
  }

  private getConfigOptionId(
    sessionId: string,
    category: "model" | "mode" | "thought_level",
  ): string | null {
    const options = this._configOptions.get(sessionId);
    if (!options) return null;
    const found = options.find(
      (option) => option.category === category && option.type === "select",
    );
    return found?.id ?? null;
  }

  async connect(): Promise<InitializeResponse> {
    const acpId = this.id;
    const proc =
      this.options.agentInfo.type === "assistant"
        ? spawnAssistantAgent({
            sessionId: this.options.agentInfo.sessionId,
            storage: this.options.agentInfo.storage,
            agentInfo: this.options.agentInfo.sourceAgent,
            workspace: this.options.cwd,
            getMcpServers: this.options.agentInfo.getMcpServers,
            getDream: this.options.agentInfo.getDream,
            getName: this.options.agentInfo.getName,
            reminders: this.options.agentInfo.reminders,
            worker: this.options.agentInfo.worker,
            askUser: this.options.agentInfo.askUser,
            shareToUser: this.options.agentInfo.shareToUser,
            filesystem: this.options.filesystem,
            search: this.options.agentInfo.search,
            onDreamStatus: this.options.agentInfo.onDreamStatus,
          })
        : this.options.agentInfo.type === "stdio"
          ? spawnStdioAgent({
              ...this.options.agentInfo,
              cwd: this.options.cwd,
              env: {
                ...this.options.agentEnv,
                ...this.options.agentInfo.env,
              },
            })
          : // 具体协议（openai-compatible / open-responses）由 spawnApiAgent 按 provider 分派，
            // 不认识的 provider 会在 agent 构造函数里报错。
            spawnApiAgent(this.options.agentInfo, { onTokenUsage: this.options.onTokenUsage });
    this.process = proc;

    const rawStream = ndJsonStream(proc.input, proc.output);
    let stream: { readable: ReadableStream; writable: WritableStream };

    if (ACP_VERBOSE_LOG && process.env.NODE_ENV === "development") {
      const logReadable = rawStream.readable.pipeThrough(
        new TransformStream({
          transform(msg, controller) {
            const logMessage = `[ACP:${acpId} ←] ${JSON.stringify(msg)}`;
            console.log(logMessage);
            if (typeof ACP_VERBOSE_LOG === "string") {
              appendFileSync(ACP_VERBOSE_LOG, logMessage + "\n", "utf8");
            }
            controller.enqueue(msg);
          },
        }),
      );
      const rawWriter = rawStream.writable.getWriter();
      const logWritable = new WritableStream({
        async write(msg) {
          const logMessage = `[ACP:${acpId} →] ${JSON.stringify(msg)}`;
          console.log(logMessage);
          if (typeof ACP_VERBOSE_LOG === "string") {
            appendFileSync(ACP_VERBOSE_LOG, logMessage + "\n", "utf8");
          }
          try {
            await rawWriter.write(msg);
          } catch {}
        },
        async close() {
          try {
            rawWriter.releaseLock();
          } catch {}
        },
      });
      stream = { readable: logReadable, writable: logWritable };
    } else {
      stream = rawStream;
    }

    const onPermission = this.onPermissionRequest;
    const onUpdate = this.onSessionUpdate;
    const onExtNotification = this.onExtNotification;
    const onExtRequest = this.options.onExtRequest;
    const applyConfigOptions = this.applyConfigOptions.bind(this);
    const terminalManager = this.terminalManager;
    const sessionsCwdMap = this._sessionsCwdMap;
    const filesystem = this.options.filesystem;

    let clientApp = client({ name: "Fello" })
      .onRequest(methods.client.session.requestPermission, (ctx) => {
        return onPermission(ctx.params);
      })
      .onNotification(methods.client.session.update, (ctx) => {
        const params = ctx.params;
        if (params.update.sessionUpdate === "config_option_update") {
          applyConfigOptions(params.sessionId, params.update.configOptions);
        }
        onUpdate(params);
      })
      // ACP elicitation（url 模式）：agent 请 client 把用户送到一个站外地址（如 OAuth 授权页）。
      // 只声明了 url 能力，收到其它 mode 按协议回 -32602（Invalid params）。
      .onRequest(methods.client.elicitation.create, (ctx) => {
        const params = ctx.params;
        if (params.mode !== "url") {
          throw RequestError.invalidParams(
            undefined,
            "Unsupported elicitation mode: " + String(params.mode),
          );
        }
        const onElicitationRequest = this.options.onElicitationRequest;
        if (!onElicitationRequest) {
          return { action: "decline" } satisfies CreateElicitationResponse;
        }
        return onElicitationRequest(params);
      })
      .onNotification(methods.client.elicitation.complete, (ctx) => {
        this.options.onElicitationComplete?.(ctx.params);
      })
      .onRequest(methods.client.fs.writeTextFile, async (ctx) => {
        await filesystem.writeText({ path: ctx.params.path, content: ctx.params.content });
        return {};
      })
      .onRequest(methods.client.fs.readTextFile, async (ctx) => {
        const { path, line, limit } = ctx.params;
        const { content } = await filesystem.readText({
          path,
          line: line ?? undefined,
          limit: limit ?? undefined,
        });
        return { content };
      })
      // Fello extension, sent only by the in-process API agent (ACP has no edit method).
      .onRequest(FS_EDIT_TEXT_FILE_METHOD, fsEditTextFileRequestSchema, (ctx) =>
        filesystem.editText({
          path: ctx.params.path,
          oldText: ctx.params.oldText,
          newText: ctx.params.newText,
          replaceAll: ctx.params.replaceAll,
        }),
      )
      .onRequest(methods.client.terminal.create, (ctx) => {
        const params = ctx.params;
        const id = terminalManager.create(
          params.sessionId,
          params.command,
          params.args || [],
          params.cwd || sessionsCwdMap.get(params.sessionId) || process.cwd(),
          params.env?.reduce((acc, envVar) => ({ ...acc, [envVar.name]: envVar.value }), {}) || {},
          params.outputByteLimit || 1048576,
        );
        return { terminalId: id };
      })
      .onRequest(methods.client.terminal.output, (ctx) => {
        const params = ctx.params;
        const { output, truncated } = terminalManager.getOutput(params.terminalId);
        const term = terminalManager.getTerminal(params.terminalId);
        return {
          output,
          truncated,
          ...(term?.isFinished
            ? { exitStatus: { exitCode: term.exitCode, signal: term.signal } }
            : {}),
        };
      })
      .onRequest(methods.client.terminal.waitForExit, async (ctx) => {
        const { exitCode, signal } = await terminalManager.waitForExit(ctx.params.terminalId);
        return { exitCode: exitCode ?? undefined, signal: signal ?? undefined };
      })
      .onRequest(methods.client.terminal.kill, (ctx) => {
        terminalManager.kill(ctx.params.terminalId);
        return {};
      })
      .onRequest(methods.client.terminal.release, (ctx) => {
        terminalManager.release(ctx.params.terminalId);
        return {};
      });

    // Register ext notification specs declared by protocol adapters.
    // Method names and parse functions live in acp-adapters/, not here.
    for (const spec of this.options.extNotificationSpecs) {
      clientApp = clientApp.onNotification(spec.method, spec.parse, (ctx) => {
        onExtNotification(spec.method, ctx.params);
      });
    }

    // Register ext request specs (agent → client requests) declared by adapters.
    // Unknown/unhandled methods answer with method-not-found, per ACP guidance.
    for (const spec of this.options.extRequestSpecs ?? []) {
      clientApp = clientApp.onRequest(spec.method, spec.parse, async (ctx) => {
        const result = await onExtRequest?.(spec.method, ctx.params);
        if (result === null || result === undefined) {
          throw RequestError.methodNotFound(spec.method);
        }
        return result;
      });
    }

    this.connection = clientApp.connect(stream);

    const initResult = await this.connection.agent.request(methods.agent.initialize, {
      protocolVersion: PROTOCOL_VERSION,
      clientInfo: { name: "Fello", version: "0.1.0" },
      clientCapabilities: {
        fs: { readTextFile: true, writeTextFile: true },
        terminal: true,
        // ACP subagents 协议：允许 agent 用 subagent_update 暴露子会话，并用
        // session_message / session_message_chunk 报告父子会话之间的消息。
        subagents: {},
        // ACP elicitation：只支持 url 模式（把用户送到站外地址，如 OAuth 授权页）。
        // form 模式需要 schema 表单渲染器，暂不声明；未声明的模式 agent 不得请求。
        elicitation: { url: {} },
        // 适配器贡献的私有能力（例如 Kiro 的 `_meta.kiro.openExternalUrl`）。
        ...this.options.clientCapabilitiesExtra,
      },
    });
    this._isConnected = true;
    this._initializeInfo = initResult;
    return initResult;
  }

  parseSessionConfigOptions(configOptions: SessionConfigOption[]): {
    models: SessionModelState | null;
    modes: SessionModeState | null;
    thoughtLevels: SessionThoughtLevelState | null;
  } {
    let models: SessionModelState | null = null;
    let modes: SessionModeState | null = null;
    let thoughtLevels: SessionThoughtLevelState | null = null;

    const modelOption = configOptions.find(
      (option) => option.type === "select" && option.category === "model",
    );
    if (modelOption) {
      const selectOption = modelOption as Extract<SessionConfigOption, { type: "select" }>;
      models = {
        currentModelId: selectOption.currentValue,
        availableModels: this.normalizeSelectOptions(selectOption.options).map((item) => ({
          modelId: item.value,
          name: item.name,
          description: item.description,
        })),
      };
    }

    const modeOption = configOptions.find(
      (option) => option.type === "select" && option.category === "mode",
    );
    if (modeOption) {
      const selectOption = modeOption as Extract<SessionConfigOption, { type: "select" }>;
      modes = {
        currentModeId: selectOption.currentValue,
        availableModes: this.normalizeSelectOptions(selectOption.options).map((item) => ({
          id: item.value,
          name: item.name,
          description: item.description,
        })),
      };
    }

    const thoughtLevelOption = configOptions.find(
      (option) => option.type === "select" && option.category === "thought_level",
    );
    if (thoughtLevelOption) {
      const selectOption = thoughtLevelOption as Extract<SessionConfigOption, { type: "select" }>;
      thoughtLevels = {
        currentThoughtLevelId: selectOption.currentValue,
        availableThoughtLevels: this.normalizeSelectOptions(selectOption.options).map((item) => ({
          id: item.value,
          name: item.name,
          description: item.description,
        })),
      };
    }

    return { models, modes, thoughtLevels };
  }

  async newSession(params: NewSessionRequest): Promise<
    NewSessionResponse & {
      models: SessionModelState | null;
      thoughtLevels: SessionThoughtLevelState | null;
    }
  > {
    if (!this.connection) throw new Error("Not connected");
    const result = await this.connection.agent.request(methods.agent.session.new, params);
    const {
      models: configModels,
      modes: configModes,
      thoughtLevels: configThoughtLevels,
    } = result.configOptions
      ? this.parseSessionConfigOptions(result.configOptions)
      : { models: null, modes: null, thoughtLevels: null };
    const models =
      configModels ?? (result as unknown as { models: SessionModelState | null }).models ?? null;
    const modes = configModes ?? result.modes ?? null;
    const thoughtLevels = configThoughtLevels ?? null;
    if (models) this._modelStates.set(result.sessionId, models);
    if (modes) this._modeStates.set(result.sessionId, modes);
    if (thoughtLevels) this._thoughtLevelStates.set(result.sessionId, thoughtLevels);
    this.applyConfigOptions(result.sessionId, result.configOptions);
    this._loadedSessions.add(result.sessionId);
    this._sessionsCwdMap.set(result.sessionId, params.cwd);
    this.onSessionConnect({ sessionId: result.sessionId });
    return Object.assign(result, { models, modes, thoughtLevels });
  }

  async hack_setSessionModel(params: SetSessionModelRequest): Promise<SetSessionModelResponse> {
    if (!this.connection) throw new Error("Not connected");
    return this.connection.agent.request<SetSessionModelResponse>("session/set_model", params);
  }

  async setSessionModel(params: SetSessionModelRequest): Promise<SetSessionModelResponse> {
    if (!this.connection) throw new Error("Not connected");
    let result: SetSessionModelResponse;
    const configId = this.getConfigOptionId(params.sessionId, "model");
    if (configId) {
      try {
        const cfg = await this.connection.agent.request(methods.agent.session.setConfigOption, {
          sessionId: params.sessionId,
          configId,
          value: params.modelId,
        });
        this.applyConfigOptions(params.sessionId, cfg.configOptions);
        result = {};
      } catch {
        // Fallback to raw session/set_model for agents like kiro-cli that don't support set_config_option
        result = await this.hack_setSessionModel(params);
      }
    } else {
      // No configOptions available, use raw session/set_model (kiro-cli style)
      result = await this.hack_setSessionModel(params);
    }
    const state = this._modelStates.get(params.sessionId);
    if (state) {
      state.currentModelId = params.modelId;
    }
    return result;
  }

  /**
   * Close a session in the agent and clean up bridge cache.
   */
  async closeSession(sessionId: string): Promise<void> {
    if (this.connection) {
      try {
        await this.connection.agent
          .request(methods.agent.session.close, { sessionId })
          .catch(() => {});
      } catch {}
    }
    this._modelStates.delete(sessionId);
    this._modeStates.delete(sessionId);
    this._thoughtLevelStates.delete(sessionId);
    this._configOptions.delete(sessionId);
    this._loadedSessions.delete(sessionId);
    this._sessionsCwdMap.delete(sessionId);
  }

  /**
   * Delete a session's persisted data via the ACP session/delete protocol.
   * The agent will remove the session directory (~/.fello/api-agents/...).
   * Deleted/non-existent sessions are handled gracefully.
   */
  async deleteSession(sessionId: string): Promise<void> {
    if (!this.connection) return;
    try {
      await this.connection.agent.request(methods.agent.session.delete, { sessionId });
    } catch {}
    this._modelStates.delete(sessionId);
    this._modeStates.delete(sessionId);
    this._thoughtLevelStates.delete(sessionId);
    this._configOptions.delete(sessionId);
    this._loadedSessions.delete(sessionId);
    this._sessionsCwdMap.delete(sessionId);
  }

  async loadSession(params: ResumeSessionRequest): Promise<
    ResumeSessionResponse & {
      models: SessionModelState | null;
      thoughtLevels: SessionThoughtLevelState | null;
    }
  > {
    if (!this.connection) throw new Error("Not connected");

    // If already loaded, return cached state without calling agent
    if (this._loadedSessions.has(params.sessionId)) {
      return {
        models: this._modelStates.get(params.sessionId) ?? null,
        modes: this._modeStates.get(params.sessionId) ?? null,
        thoughtLevels: this._thoughtLevelStates.get(params.sessionId) ?? null,
        configOptions: this._configOptions.get(params.sessionId) ?? null,
      };
    }

    let result: ResumeSessionResponse;
    try {
      result = await this.connection.agent.request(methods.agent.session.resume, params);
    } catch {
      result = await this.connection.agent.request(methods.agent.session.load, {
        ...params,
        mcpServers: params.mcpServers ?? [],
      });
    }
    const {
      models: configModels,
      modes: configModes,
      thoughtLevels: configThoughtLevels,
    } = result.configOptions
      ? this.parseSessionConfigOptions(result.configOptions)
      : { models: null, modes: null, thoughtLevels: null };
    const models =
      configModels ?? (result as unknown as { models: SessionModelState | null }).models ?? null;
    const modes = configModes ?? result.modes ?? null;
    const thoughtLevels = configThoughtLevels ?? null;
    if (models) this._modelStates.set(params.sessionId, models);
    if (modes) this._modeStates.set(params.sessionId, modes);
    if (thoughtLevels) this._thoughtLevelStates.set(params.sessionId, thoughtLevels);
    this.applyConfigOptions(params.sessionId, result.configOptions);
    this._loadedSessions.add(params.sessionId);
    this._sessionsCwdMap.set(params.sessionId, params.cwd);
    this.onSessionConnect({ sessionId: params.sessionId });
    return Object.assign(result, { models, modes, thoughtLevels });
  }

  async setSessionMode(params: SetSessionModeRequest): Promise<SetSessionModeResponse> {
    if (!this.connection) throw new Error("Not connected");
    let result: SetSessionModeResponse;
    const configId = this.getConfigOptionId(params.sessionId, "mode");
    if (configId) {
      try {
        const cfg = await this.connection.agent.request(methods.agent.session.setConfigOption, {
          sessionId: params.sessionId,
          configId,
          value: params.modeId,
        });
        this.applyConfigOptions(params.sessionId, cfg.configOptions);
        result = {};
      } catch {
        result = await this.connection.agent.request(methods.agent.session.setMode, params);
      }
    } else {
      result = await this.connection.agent.request(methods.agent.session.setMode, params);
    }
    const state = this._modeStates.get(params.sessionId);
    if (state) {
      state.currentModeId = params.modeId;
    }
    return result;
  }

  async setThoughtLevel(params: { sessionId: string; thoughtLevelId: string }): Promise<void> {
    if (!this.connection) throw new Error("Not connected");
    const configId = this.getConfigOptionId(params.sessionId, "thought_level");
    if (configId) {
      const cfg = await this.connection.agent.request(methods.agent.session.setConfigOption, {
        sessionId: params.sessionId,
        configId,
        value: params.thoughtLevelId,
      });
      this.applyConfigOptions(params.sessionId, cfg.configOptions);
    }
    const state = this._thoughtLevelStates.get(params.sessionId);
    if (state) {
      state.currentThoughtLevelId = params.thoughtLevelId;
    }
  }

  /**
   * 请用户在浏览器打开一个站外地址：复用 ACP elicitation（url 模式）的确认卡片
   * （ElicitationUrlDialog），用户点「打开链接」才真正打开浏览器。
   * 用于适配 agent 私有协议里的授权 URL（Kiro v2/v3、CodeBuddy 等，不走标准
   * `elicitation/create`）。返回用户的选择；没有可用的 UI 通道时按 decline。
   */
  async presentUrlElicitation(params: {
    sessionId: string;
    message: string;
    url: string;
    elicitationId?: string;
  }): Promise<CreateElicitationResponse> {
    const handler = this.options.onElicitationRequest;
    if (!handler) return { action: "decline" };
    const request = {
      mode: "url",
      sessionId: params.sessionId,
      elicitationId: params.elicitationId ?? randomUUID(),
      message: params.message,
      url: params.url,
    } as CreateElicitationRequest;
    return handler(request);
  }

  async execMethod(method: string, params: unknown) {
    if (!this.connection) throw new Error("Not connected");
    return this.connection.agent.request(method, params);
  }

  async sendPrompt(params: PromptRequest): Promise<PromptResult> {
    if (!this.connection) throw new Error("Not connected");
    let resPromise: null | undefined | Promise<PromptResponse> = null;
    if (this.options.onPromptSend) {
      resPromise = this.options.onPromptSend(params.sessionId, params);
    }
    if (!resPromise) {
      resPromise = this.connection.agent.request(methods.agent.session.prompt, params);
    }
    let res: PromptResponse;
    try {
      res = await resPromise;
    } catch (err) {
      // ACP wraps agent-side exceptions as -32603 with the real text in
      // data.details; surface that text to promptError / UI / iLink.
      throw normalizeAcpError(err);
    }
    // Hand the completed PromptResponse to adapters: they freeze their
    // turn-boundary from the agent's own protocol clock and may recover an
    // error message the agent folded into the response metadata. The bridge
    // does no protocol parsing itself.
    const error = this.options.onPromptCompleted?.(params.sessionId, res) || undefined;
    return error ? { ...res, error } : res;
  }

  /**
   * 个人助理专用：立即触发一次 Dream（记忆沉淀）。
   * 立即返回是否已启动；Dream 在助理进程内后台执行并通过状态事件广播进度。
   */
  async runDreamNow(): Promise<AssistantDreamStartResult> {
    const process = this.process;
    if (!process?.runDreamNow) return { started: false, reason: "not-connected" };
    return process.runDreamNow();
  }

  /**
   * 个人助理专用：取消正在执行的 Dream（记忆沉淀）。
   * 返回是否确实中止了一个在跑的 Dream；Dream 结束仍通过状态事件广播。
   */
  cancelDream(): boolean {
    return this.process?.cancelDream?.() ?? false;
  }

  async cancel(params: CancelNotification): Promise<void> {
    if (!this.connection) return;
    let resPromise: null | undefined | Promise<void> = null;
    if (this.options.onPromptCancel) {
      resPromise = this.options.onPromptCancel(params.sessionId);
    }
    if (!resPromise) {
      await this.connection.agent.notify(methods.agent.session.cancel, params);
    }
  }

  async kill(): Promise<void> {
    if (this.connection && this._isConnected) {
      const sessionIds = new Set([...this._modelStates.keys(), ...this._modeStates.keys()]);
      for (const sid of sessionIds) {
        try {
          await this.connection.agent
            .request(methods.agent.session.close, { sessionId: sid })
            .catch(() => {});
        } catch {}
      }
    }

    this._isConnected = false;
    this._modelStates.clear();
    this._modeStates.clear();
    this._thoughtLevelStates.clear();
    this._configOptions.clear();
    this._loadedSessions.clear();
    this._sessionsCwdMap.clear();
    this.connection = null;

    if (this.process) {
      const proc = this.process;
      this.process = null;
      await proc.close();
    }
    if (process.env.NODE_ENV === "development") {
      console.log(`[ACP:${this.id} x]`);
    }
  }
}
