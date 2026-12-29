# 架构设计

## 整体架构

```
┌───────────────────────────────────────────────────────────────────────────────┐
│                              Electron Desktop App                             │
│                                                                               │
│  ┌─────────────────────────────┐              ┌─────────────────────────────┐ │
│  │ Renderer (Electron)         │    IPC       │ Main Process (Node.js)      │ │
│  │ - Sidebar / Chat / Panel    │ ◄──────────► │ - IPC handlers              │ │
│  │ - FileTree / TerminalDetail │              │ - ACPBridge                 │ │
│  │ - Skills / Settings UI      │              │ - WebUI Server (ws)         │ │
│  │ - Zustand session store     │              │ - SocketServer (per session)│ │
│  │ - AskUserDialog             │              │ - iLink Bridge              │ │
│  │                             │              │ - Skills Catalog            │ │
│  └─────────────────────────────┘              └──────────┬──────────────────┘ │
│                                                          │                    │
│  ┌────────────────────────────────────────────┐          │                    │
│  │ Shared frontend code (App.tsx / backend.ts)│          │                    │
│  │ Electron: contextBridge → IPC              │          │                    │
│  │ WebUI:    WebSocket    → WebUI Server      │          │                    │
│  └────────────────────────────────────────────┘          │                    │
│                                                          │                    │
│  ┌─────────────────────────────┐                         │                    │
│  │ Remote Browser (WebUI)      │  WebSocket              │                    │
│  │ - Same App.tsx / backend.ts │─────────────────────────┘                    │
│  └─────────────────────────────┘                                              │
│                                                                               │
│                                                    ┌─────────────────────────┘│
│                                                    │  Main Process spawns     │
│                                                    │  Agent                   │
│                                                    ▼                          │
│                              ┌─────────────────────────────────────┐          │
│                              │ Agent Process (2 types)             │          │
│                              │                                     │          │
│                              │ Stdio: subprocess (kiro-cli acp)    │          │
│                              │ API:   in-process (@ai-sdk)         │          │
│                              │                                     │          │
│                              │  ┌─ MCP Client ────────────────┐    │          │
│                              │  │ spawns & manages subprocs   │    │          │
│                              │  │ stdio (MCP protocol)        │    │          │
│                              │  └──────┬──────────┬───────────┘    │          │
│                              └─────────┼──────────┼────────────────┘          │
│                                        │          │                           │
│                              stdio ────┘          │                           │
│                              (MCP)                │                           │
│                                        ┌──────────┘                           │
│                                        ▼                                      │
│  ┌──────────────────────────────────┐  ┌──────────────────────────────────┐    │
│  │ mcp-skills                       │  │ mcp-ask-user                     │    │
│  │ (ELECTRON_RUN_AS_NODE)           │  │ (ELECTRON_RUN_AS_NODE)           │    │
│  │ Skills MCP server                │  │ Ask User MCP server              │    │
│  │ stdio ↔ Agent                    │  │ stdio ↔ Agent                    │    │
│  │ Unix Socket → Main SocketServer  │  │ Unix Socket → Main SocketServer  │    │
│  └──────────────┬───────────────────┘  └──────────────┬───────────────────┘    │
│                 │ HTTP POST                           │ HTTP POST              │
│                 ▼                                     ▼                        │
│            (Main Process SocketServer)                                         │
└───────────────────────────────────────────────────────────────────────────────┘
```

## 进程与模块职责

### Main Process（`src/electron/` & `src/backend/`）

- **`src/electron/main.ts`**：主进程入口（薄壳）——装崩溃兜底、完成 `ready` 之前必须同步生效的注册（自定义 `fello://` scheme、`no-sandbox` 开关），然后动态 import `app.ts`
- **`src/electron/app.ts`**：主进程业务主体——窗口创建、应用菜单、Electron 原生 IPC 注册、系统对话框、全屏管理、自动更新
- **`src/electron/crash-log.ts`**：`~/.fello-crash.log` 崩溃留痕 + 启动失败原生弹窗（入口与 `app.ts` 共用；固定写用户主目录，不随数据根变化）
- **`src/scripts/electron-preload/preload.ts`**：通过 `contextBridge` 暴露类型安全的 `window.fello.invoke/on/off`
- **`src/backend/backend.ts`**：IPC 总入口，创建 BackendContext 与事件总线，按层级实例化各工厂模块，组装统一的 `backendHandlers` 对象并返回 `{ backendHandlers, closeBackend }`
- **`src/backend/types.ts`**：共享类型定义（`BackendContext`、`SendEventFn`、`EventListener`、`BackendRequestContext`）
- **`src/backend/session/index.ts`**：会话生命周期管理（new/load/sendPrompt/cancel/delete）、Socket Server 生命周期
- **`src/backend/session/mcp-config.ts`**：会话 MCP Server 配置构建（接收 `FeatureModules`，按 features 注入内置 MCP：skills/search/memory/image-generation/ask-user/share-to-user + 始终加载 toolbox）
- **`src/backend/mcp-oauth/`**：远程 MCP Server 的 OAuth 授权（DCR + PKCE、GitHub Pages 回调页 + 粘贴回调、凭证存储、授权状态与事件）。通过 `McpOAuthAdapter`（`src/shared/node/mcp-oauth-adapter.ts`）注入给 `agents/` 与 `assistant/` 的 MCP 工具层，二者不直接依赖 backend；会话内工具调用（`executeWithOAuth`）与会话连接阶段（`authorize`）提供的 `presentUrl` 让「打开授权页」的确认走 ACP elicitation（url 模式）；设置页授权仍走 `mcp-oauth-open-url` 事件；详见 [mcp-oauth.md](./mcp-oauth.md)
- **`src/backend/session/notifications.ts`**：通知合并、广播、iLink 转发与 tool_call 状态追踪
- **`src/backend/assistant/index.ts`**：个人助理管理器（`AssistantManager` + 每助理 runtime），负责启动 / 重启 / 删除、状态广播、通知持久化、提醒与 Worker 唤醒队列、iLink 转发
- **`src/backend/assistant/worker/manager.ts`**：Worker 管理器（ACP 子会话、轮次、权限请求、只读转写、崩溃后 `interrupted` 标记）
- **`src/backend/bridge-connect.ts`**：Agent Bridge 连接管理（`ensureBridge`/`rekeyBridge`/`killBridge`/`killBridgesByAgent`/`clearAll`/`setBroadcast`），会话级 Bridge 生命周期、连接状态广播、权限路由
- **`src/backend/ask-user.ts`**：askUser 通用请求/响应机制、超时管理、Socket 路由注册
- **`src/backend/elicitation.ts`**：ACP elicitation（仅声明并实现 url 模式）请求/响应机制、超时管理（`elicitation-request` / `elicitation-response` 事件 + `respondElicitation` / `getPendingElicitations` 请求）。Agent 通过 `elicitation/create` 请用户去浏览器完成站外交互（如 OAuth），客户端只负责展示完整链接 + 域名高亮、取得同意后用系统浏览器打开；不预取 URL、不回传任何凭据（凭据全程在 Agent 侧）；form 模式未声明，收到按协议回 `-32602`
- **`src/backend/filesystem.ts`**：`FilesystemModule`，文件读写编辑移动删除的唯一实现，并负责助理运行时目录的写保护（`protectedRoots` 构造时必填）。助理的 `fs_*` 工具、ACP 客户端的 `fs/read_text_file` / `fs/write_text_file`、API agent 的 `EditFile`（扩展请求 `_fello/fs/edit_text_file`）和 WorkerManager 的 cwd 检查都用它
- **`src/backend/feature-modules.ts`**：`FeatureModules`，与 `Feature` 标志一一对应的内置模块实例（skills / askUser / shareToUser / search / memory / imageGeneration，另有始终加载的 toolbox），供会话与助理（含 worker）组装 MCP Server 与 Socket 路由
- **`src/backend/share-to-user.ts`**：shareToUser 文件分享机制、iLink 媒体队列
- **`src/backend/terminal.ts`**：PTY 终端管理（创建/销毁/resize/输入输出）
- **`src/backend/ilink/index.ts`**：iLink 微信集成（连接管理、状态、命令路由、消息转发），通过 `setHandlers` 延迟绑定解决与 session 的循环依赖
- **`src/backend/project/index.ts`**：项目 CRUD 操作，组合 filesystem 与 git 子模块
- **`src/backend/project/filesystem.ts`**：文件系统操作（搜索/读写/目录遍历/文件信息）
- **`src/backend/project/git.ts`**：Git 状态查询与 HEAD 文件读取
- **`src/backend/inference.ts`**：无头一次性推理原语（spawn 临时 Agent session → prompt → 收集结果 → 销毁），供 automation 使用
- **`src/backend/search/index.ts`**：搜索模块入口（ripgrep + file-outline），Socket 路由注册（`search/grep`、`search/glob`、`search/file_outline`）与 MCP Server 构建；同时提供进程内的 `grep` / `glob` / `fileOutline`，供助理的搜索工具直接调用
- **`src/backend/search/ripgrep.ts`**：基于 ripgrep worker 子进程的代码搜索
- **`src/backend/search/file-outline.ts`**：基于 tree-sitter WASM 的文件大纲提取
- **`src/backend/serve-file.ts`**：安全文件服务（路径穿越防护、MIME 检测、index.html fallback、单段 `Range` 解析 → 206 分片流式返回 / 416；音视频拖动进度条与大文件播放依赖它）
- **`src/backend/proxy.ts`**：HTTP/HTTPS 代理配置模块（基于 undici + proxy-agent），为 Agent API 请求和图片生成提供代理支持
- **`src/backend/watcher.ts`**：文件外部修改监听（基于 @parcel/watcher），检测工作区文件变更并广播 `fs-changed` 事件；另用 `fs.watch` 非递归监听 git 目录的 `index`、`HEAD`、`logs/HEAD`（固定 2 个监听，与分支数、`.git` 内目录数无关），广播 `git-changed` 事件
- **`src/backend/i18n.ts`**：后端国际化模块，提供主进程侧的翻译能力
- **`src/backend/agent/agent-bridge.ts`**：Agent 进程生命周期管理，根据 Agent 类型（Stdio/API）路由到对应的 spawner
- **`src/backend/agent/agent-terminal-manager.ts`**：管理 Agent 请求创建的独立终端进程
- **`src/backend/agent/resolve-agent-info.ts`**：Agent 配置解析（Stdio/API 类型校验，被 backend 和 automation 共享）
- **`src/backend/webui.ts`**：WebUI 模式下的 WebSocket 及 HTTP 静态服务
- **`src/backend/skills.ts`**：Skills 目录扫描、解析、skills.sh 与 SkillHub 市场搜索与安装、Socket 路由注册（`registerSkillsRoute`/`buildSkillsMcpServer`）
- **`src/backend/memory.ts`**：项目级持久记忆模块（语义查询/存储 + memo 事务管理），Socket 路由注册（`memory/query`、`memory/store`、`memo/read`、`memo/touch`、`memo/add`、`memo/delete`、`memo/set-weight`）
- **`src/backend/image-generation.ts`**：图片生成模块，调用 OpenAI 兼容 API 生成图片，Socket 路由注册（`image-generation/generate`）
- **`src/backend/temp-cleaner.ts`**：`temp/` 清理器。只看修改时间与大小，24 小时过期、总量超 2 GB 时从旧到新删；启动时异步扫一次，之后每小时一次，退出不清理
- **`src/backend/toolbox.ts`**：通用工具箱模块（编码/哈希/时间/UUID/随机数/图片处理/QR 码生成/音频文件转写/文字转语音），Socket 路由注册（`toolbox/*`）
- **`src/backend/speech/`**：语音模块（识别 + 合成）。`asr-manager.ts` 管理实时语音输入会话；`asr-config.ts` 把 Provider 配置映射为 `unified-realtime-asr` 的 `ASRConfig`（实时输入与文件转写共用）；`tts-manager.ts` 无状态转发合成句子（每句 `sendText` + `flush`）、`tts-config.ts` 映射为 `TTSConfig`；`util.ts` 是两个方向共用的凭证读取与报错工具；`ffmpeg.ts` 定位系统 ffmpeg（解码音频文件、编码 mp3）；`transcribe.ts` 实现音频文件转文字（供 toolbox 的 `audio_transcribe` 工具调用）；`synthesize.ts` 实现文字转语音落盘（供 toolbox 的 `text_to_speech` 工具调用）
- **`src/backend/agent/stdio-agent.ts`**：Stdio Agent 进程 spawn（child_process），进程组管理
- **`src/backend/agent/api-agent.ts`**：API Agent 进程内启动，通过 ndJsonStream 桥接
- **`src/backend/agent/base-agent.ts`**：AgentProcess 统一接口（input/output streams + close）
- **`src/backend/ilink/ilink-bridge.ts`**：微信 iLink 连接管理、QR 登录、长轮询、消息收发
- **`src/backend/ilink/ilink-client.ts`**：iLink REST API 客户端
- **`src/backend/ilink/ilink-crypto.ts`**：iLink 加密工具
- **`src/backend/storage/index.ts`**：持久化统一入口，组合设置与项目/会话 CRUD，提供消息日志（`appendSessionMessage`/`readSessionMessages`）与终端日志（`appendTerminalOutput`/`readTerminalOutput`）
- **`src/backend/config/config.ts`**：配置层统一出口。只导出懒解析模块，导入它不会在模块加载期解析数据根（启动门禁依赖这一点）
- **`src/backend/config/data-root.ts`**：数据根解析、切换校验与写入（`FELLO_DATA_ROOT` > `~/.fellorc` > `~/.fello`），配置不可用时 fail-closed
- **`src/backend/config/fello-rc.ts`**：`~/.fellorc` 的解析、模板渲染与原子写入
- **`src/backend/storage/constant.ts`**：共享常量（`FELLO_DIR`、`SOCKETS_DIR`、`PROJECTS_DIR`、`TEMP_DIR`，由解析后的数据根派生）；唯一在**模块加载期**解析数据根的地方，因此不在 `config` 入口里
- **`src/backend/storage/settings.ts`**：全局设置读写（`getSettings`/`updateSettings`），含 Agent、MCP Server、主题、语言、iLink、snippets 等完整配置管理
- **`src/backend/storage/project-session.ts`**：项目与会话元数据 CRUD（`addProject`/`createSession`/`listProjects`/`listSessions`/`getSession`/`updateSession`/`deleteProject`/`deleteSession`），含内存缓存与磁盘持久化
- **`src/backend/file-routes.ts`**：统一文件 URL 路由解析与执行（`parseFileRoute`/`serveRoute`），支持项目文件、会话共享文件、自动化任务文件三种路由类型，同时服务于 Electron 自定义协议（`fello://web/`）和 WebUI HTTP 请求；请求的 `Range` 头透传给 `serveFile`，媒体分片由两个入口各自流式回传
- **`src/backend/socket-server.ts`**：Unix Domain Socket HTTP 服务器 + `generateSocketPath()` 路径生成，用于 MCP 子进程与主进程间的 IPC（每个 session 独立实例）。详见 [`docs/socket-server.md`](./socket-server.md)
- **`src/shared/schema.ts`**：主进程与渲染进程请求/事件的统一契约
- **`src/shared/filesystem.ts`**：`FilesystemModule` 的接口、选项与结果类型，以及 EditFile 的 ACP 扩展请求（`_fello/fs/edit_text_file`）
- **`src/shared/acp-error.ts`**：`normalizeAcpError`，还原 SDK 包装成 "Internal error" 的真实错误文本
- **`src/shared/node/path-utils.ts`**：依赖 Node 的共享路径工具（`resolveUserPath`、`isInsidePath`、`resolveSafePath`、`samePath`、`realpathOrSelf`、`toPosixPath`）。`shared/node/` 只放依赖 Node 的代码，渲染端不得导入
- **`src/shared/node/image-vision.ts`**：读图共用逻辑（`sharp` 解码缩放、批量预算、视觉能力探测、工具输入 schema 与说明文字），API Agent 的 `ImageRead` / `ImageAnalysis` 与助理的 `image_read` / `image_analysis` 共用
- **`src/shared/node/mcp-media.ts`**：`saveMcpMedia`，把 MCP 工具结果里的 image / audio / blob 存成 temp 目录下的文件并换成路径说明，存盘成功的 image 通过 `onImage` 交给收件箱，助理与 API Agent 的 MCP 包装共用
- **`src/shared/node/temp-dir.ts`**：`ensureTempDir`（`mkdir -p` 并刷新修改时间，每轮开始调用）、清理上限常量与系统提示词里的临时目录说明
- **`src/shared/node/mcp-image-inbox.ts`**：`McpImageInbox`，MCP 工具（会话级）与图片工具（单轮级）之间的收件箱，下一个 step 的 `prepareStep` 取出并附给模型
- **`src/shared/node/tool-title.ts`**：工具调用标题的通用函数（`formatPurposeTitle`、`clipTitleText`、`purposeLine`）。模型写的 `purpose` 是不可信文本，只取首行并截断到 80 字符；没有 `purpose` 时回退到由真实参数生成的标题
- **`src/shared/node/shell-title.ts`**：Shell / PowerShell 的标题格式化（命令行标题用于权限请求，`purpose` 优先用于聊天标题）
- **`src/shared/zod/tool-purpose-schema.ts`**：可选参数 `purpose` 的 schema 与给模型的说明，分 `shellPurposeSchema`、`filePurposeSchema`（ReadFile / WriteFile / EditFile 与助理的 `fs_*`）、`searchPurposeSchema`（grep / glob）。只用于聊天标题，权限请求仍显示真实命令或路径
- **`src/shared/zod/mcp-ask-user-schema.ts`**：Shared Zod schema，用于校验 MCP ask-user 请求与响应的数据结构
- **`src/shared/zod/mcp-skills-schema.ts`**：Shared Zod schema，用于校验 Skills MCP 工具的请求与响应数据结构
- **`src/shared/zod/mcp-search-schema.ts`**：Search MCP 工具请求与响应数据结构、工具描述，以及 grep / glob 结果文本的格式化函数（Search MCP 与助理的搜索工具共用）
- **`src/shared/zod/mcp-share-to-user-schema.ts`**：Share-to-User MCP 工具请求与响应数据结构
- **`src/shared/zod/mcp-memory-schema.ts`**：Memory MCP 工具请求与响应数据结构
- **`src/shared/zod/mcp-memo-schema.ts`**：Memo MCP 工具请求与响应数据结构
- **`src/shared/zod/mcp-image-generation-schema.ts`**：Image Generation MCP 工具请求与响应数据结构
- **`src/shared/zod/mcp-toolbox-schema.ts`**：Toolbox MCP 工具请求与响应数据结构
- **`src/shared/zod/worker-ripgrep-schema.ts`**：Ripgrep Worker 子进程 IPC 通信数据结构
- **`src/shared/zod/worker-file-outline-schema.ts`**：File Outline Worker 子进程 IPC 通信数据结构

### Agent Session Logic（`src/agents/`）

此目录是框架无关的 Agent 会话逻辑，同时被 backend（主进程）使用：

- **`api-agent.ts`**：实现 ACP Agent 接口的共享基类（`ApiAgent`），使用 Vercel AI SDK（`streamText`/`generateText`）驱动 LLM：会话/历史/工具/Token 统计、流式文本、推理（reasoning）、文件内容、工具调用、会话持久化、首轮自动生成标题，以及运行中通过 `SetSessionTitle` 改标题。每轮生成结束后通过 `result.usage` 采集 Token 用量：只按 ACP 发 `usage_update`（stable 的 `used/size`，即上下文窗口占用）；每轮用量与本地 `tokenBreakdown` 走进程内回调（`tokenUsageReporter`，不走 ACP）交给 backend 写进 `token-usage.jsonl`，只服务 Fello 自己的 api-agent 的「查看明细」
- **`openai-compatible-agent.ts`** / **`open-responses-agent.ts`**：两种协议的子类，只实现模型工厂与 providerOptions——`openai-compatible` 走 Chat Completions（`@ai-sdk/openai-compatible`），`open-responses` 走 Responses（`@ai-sdk/open-responses`，端点 `{baseUrl}/responses`，适用于 xAI Grok 等厂商）
- **`api-language-model.ts`**：API Agent 模型实例类型别名（`Exclude<LanguageModel, string>`）
- **`session-state.ts`**：创建会话状态（SessionState），组装 ACP client tools + MCP session tools + 权限记忆。新增 `contextUsedTokens` 字段追踪当前上下文窗口已用 Token 数
- **`storage.ts`**：API Agent 会话持久化（session.json + history.jsonl），存储于 `~/.fello/api-agents/`。session.json 新增 `contextUsedTokens` 字段，支持跨会话持久化上下文用量
- **`acp-client-tools.ts`**：创建 ACP 客户端工具集（文件读写、终端、搜索等）
- **`mcp-tools.ts`**：创建 MCP 会话工具集（动态加载 MCP Server 提供的工具）；返回模型的结果经 `saveMcpMedia` 把 image / audio / blob 存成会话 temp 目录（`temp/<session_id>/`）下的文件，界面仍显示原始结果
- **`agent-client-proxy.ts`**：将 ACP Client 能力代理为 API Agent 可调用的客户端接口
- **`subagent-tool.ts`**：API Agent 的子代理工具与执行协调。走 ACP 标准 subagents 协议：父会话上用 `subagent_update` 通告子会话并上报 foreground state（pending 无对应状态 → 省略 `state`，完成 → `idle + end_turn`，失败 → `idle + error`，取消 → `idle + cancelled`），任务 prompt 用子会话上的 `session_message` 发（先于子会话的输出）；客户端在 `initialize` 声明 `clientCapabilities.subagents`。状态与 Fello 的 `SubagentStatus` 的映射统一在 `shared/subagent.ts`
- **`image-tools.ts`**：API Agent 的 `ImageRead` / `ImageAnalysis`（加载与缩放逻辑在 `shared/node/image-vision.ts`）
- **`session-title-tool.ts`**：API Agent 的会话标题工具（`SetSessionTitle`）及其 system prompt 片段，通过标准 ACP `session_info_update` 申请改标题
- **`permission.ts`**：权限记忆系统，支持"始终允许"（Always Allow），持久化到会话状态
- **`system-prompts.ts`**：基础系统提示词
- **`utils.ts`**：ContentBlock 与 AI SDK Part 之间的转换工具

### Personal Assistant Runtime（`src/assistant/`）

个人助理是常驻的单会话助手，运行在主进程内，不走普通会话的 `src/agents/` 路径：

- **`assistant-agent.ts`**：实现 ACP Agent 接口，使用 AI SDK `streamText` 驱动来源 API Agent；管理模型 / 思考等级、系统提示词、工具集与 Dream 调度
- **`storage.ts` / `config.ts`**：每助理的 `config.json`、`session/`、`chat/`、`memory/` 持久化与配置管理
- **`dream.ts`**：结构化输出日记与长期记忆，随后只保留最近两轮模型可见历史
- **`filesystem-tool.ts`、`search-tool.ts`、`reminders/`、`worker/`、`diary-query.ts`**：文件工具、搜索工具、提醒服务、Worker 工具与日记检索子代理。文件访问与写保护由后端 `FilesystemModule` 统一实现
- **`mcp-tools.ts`**：按助理配置懒连接 MCP Server；结果里的 image / audio / blob 经 `saveMcpMedia` 存成 temp 目录（`temp/assistant-<id>/`）下的文件
- **`image-tool.ts`**：`image_read` / `image_analysis`，读图逻辑来自 `shared/node/image-vision.ts`

完整机制见 [`docs/assistant.md`](./assistant.md)。

### Renderer（`src/mainview/`）

- `App.tsx`：全局事件订阅、MessageProvider (全局对话框与 Toast 提示管理)、挂载基于 `react-router-dom` 的应用路由（HashRouter）
- `router.tsx`：使用 `react-router-dom` 定义路由拓扑（`/` 欢迎页、`/assistant/:assistantId` 个人助理页、`/session-view/:sessionId` 会话页、`/settings/*` 嵌套设置页、`/skills/*` Skills 管理页、`/automation` 自动化页）
- `store.ts`：Zustand 全局 store，按 session 维护聊天状态与 UI 状态，包含 askUserRequests 队列、iLink 状态、全屏状态
- `lib/session-state-reducer.ts`：ACP 事件归一处理（消息、tool、usage、subagent_update / session_message 子代理与跨会话消息）+ 流式收尾
- `lib/session-selectors.ts`：Zustand 细粒度选择器 Hooks（`useSessionMessages`/`useSessionActiveToolCalls`/`useSessionIsLoading` 等），使用 `useShallow` 避免不必要的重渲染
- `lib/mention-suggestions.ts`：react-mentions 建议数据源的公共 Hooks（`useFileSuggestions` / `useAtSuggestions`），统一 `#` 文件搜索与 `@` 技能 / MCP 的防抖、缓存与竞态保护
- `lib/file-url.ts`：`resolveFileUrl(pathname)` 工具函数，根据 Electron/WebUI 环境将路径名解析为完整文件 URL
- `lib/viewport.ts`：窄屏断点判断（`max-width: 767.98px`，与 Tailwind `md` 对齐），提供同步判断 `isNarrowViewport()` 与订阅 Hook `useIsNarrowViewport()`
- `lib/sidebar-layout.ts`：`useSidebarInlineOpen()`，仅在桌面端且 `sidebarOpen` 时返回 true；窄屏抽屉不占布局宽度，各页面头部按此决定红绿灯 / 开关按钮避让
- `backend.ts`：IPC 客户端封装，支持在 Electron 环境下使用 `bridge.invoke`，在 WebUI 环境下通过 WebSocket 连接到主进程
- `electron.ts`：纯客户端专属原生系统交互 API 封装（如 `showOpenDialog`、`revealInFinder` 等），在 WebUI 模式下会自动降级或屏蔽
- 组件层：
  - `sidebar.tsx`：项目分组会话列表、会话切换、项目/会话重命名与删除；宽度窄于 768px 时由 `router.tsx` 改用左侧 Sheet 抽屉渲染（独立 `sidebarDrawerOpen` 状态，导航或路由变化后自动收起，抽屉模式下禁用 hoverCard）
  - `session/session.tsx`：主工作区布局，使用 `ResizablePanelGroup` 三栏结构（左：Chat + 可选详情，右：标签面板），并自动监听宽度切换紧凑模式
  - `session/chat/chat.tsx`：聊天区容器（含 ChatHeader + AskUserDialog）
  - `chat/chat-ask-user-dialog.tsx`：Ask User 对话框，支持选项选择与自定义输入、排队动画（会话与个人助理共用）
  - `chat/chat-area.tsx`：消息流渲染、滚动控制与朗读（会话、个人助理与 worker 详情共用 `ChatAreaView`）
  - `chat/chat-textarea.tsx`：chat-input 与 Ask User 共用的输入区（`ChatTextarea` = 盒子 + 输入框 + 工具栏）：盒子（边框 / focus ring / 拖拽高亮 / 右键菜单高亮 / 拖放 / 粘贴）、MentionsInput 与 `#`/`@` 建议面板、尺寸与工具栏布局预设（variant）、Enter 提交策略、附件预览、文件选择入口、工具簇与语音按钮；差异通过 variant / className / topSlot（输入框边框内的上方插槽，待发送列表用）/ leftSlot / rightSlot / primaryAction / `attachmentAccepts`（认可为图片附件的 MIME 白名单，同时决定是否渲染回形针附件按钮；`[]` = 有按钮但一律走 mention）/ `attachments` + `onAttachmentChange`（受控附件列表）表达；file-panel 树节点拖拽（追加 mention 文本）已内置
  - `session/chat/chat-header.tsx`：会话头部（Agent Badge、标题、项目路径、MCP 服务器切换菜单、刷新、用量按钮）
  - `chat-bubbles/`：各类消息气泡（agent、subagent、user、system、tool、thinking、plan、message、base）
  - `session/panel/panel.tsx`：带标签的右侧面板（Files / Terminal 两个标签页切换）
  - `files/`：文件浏览相关共享组件（会话、个人助理与自动化任务共用）——`panel/file-panel.tsx`（文件树状态与文件操作、重命名、拖拽移动、外部文件夹导入）、`tree/`（文件树展示层：树容器、行组件、git 标记、拖拽工具）、`detail/`（文件详情入口，按类型分发到 code / image / media / markdown / html / pdf / docx / xlsx / pptx / fallback / conversation 子目录，并监听 `fs-changed` 检测外部修改）
  - `assistant/`：个人助理页——`assistant.tsx`（状态订阅、详情 / 面板布局、初始化遮罩）、`chat/`（header / 输入区 / 消息流与 Ask User，对应 `session/chat/`）、`detail/`（日记、记忆、worker 详情与参数面板）、`panel/`（日历 / 文件 / worker 面板）；详见 [`docs/assistant.md`](./assistant.md)
  - `session/panel/terminal-panel/terminal-panel.tsx`：垂直终端列表、创建/删除/切换终端
  - `session/detail/detail.tsx`：详情视图容器，根据类型渲染文件预览或终端详情
  - `session/detail/terminal/terminal-detail.tsx`：终端详情展示（xterm.js，含 ResizeObserver 自适应）
  - `settings/`：设置页面（general、advanced、assistant、agents、MCP、WebUI、iLink、snippets、memory、image-generation）；`advanced` 用分隔线与其它设置项隔开，排在列表末尾
  - `skills/`：Skills 管理页面（已安装列表 + skills.sh / SkillHub 市场）

### MCP 子进程

Agent 启动时可以挂载多个 MCP Server，作为独立子进程运行（`ELECTRON_RUN_AS_NODE=1`），通过 stdio 与 Agent 通信：

- **`src/scripts/mcp-skills/server.ts`**：Skills MCP server，提供 `list_skills` 和 `activate_skill` 工具。通过 Unix Domain Socket 回调主进程的 `SocketServer`（路由 `/skills/catalog`、`/skills/detail`）。Skills 本身是会话级 feature flag，可以通过 `features` 参数开关
- **`src/scripts/mcp-ask-user/server.ts`**：Ask User MCP server，提供 `ask_user` 工具。通过 Unix Domain Socket 回调主进程的 `SocketServer`（路由 `/ask-user/ask`），将 Agent 的询问请求转发到 `askUser()` 函数
- **`src/scripts/mcp-search/server.ts`**：Search MCP server，提供 `grep`、`glob` 和 `file_outline` 工具。通过 Unix Domain Socket 回调主进程的 `SocketServer`（路由 `/search/grep`、`/search/glob`、`/search/file_outline`）
- **`src/scripts/mcp-share-to-user/server.ts`**：Share-to-User MCP server，提供 `share_to_user` 工具。通过 Unix Domain Socket 回调主进程的 `SocketServer`（路由 `/share-to-user/share`），将 Agent 的文件分享请求转发到 `shareToUser()` 函数
- **`src/scripts/mcp-memory/server.ts`**：Memory MCP server，提供 `memory_query` 和 `memory_store` 工具。通过 Unix Domain Socket 回调主进程的 `SocketServer`（路由 `/memory/query`、`/memory/store`），用于项目级持久记忆的语义检索与存储
- **`src/scripts/mcp-memo/server.ts`**：Memo MCP server，提供 `memo_get_current`、`memo_touch`、`memo_add`、`memo_delete`、`memo_set_weight` 工具。通过 Unix Domain Socket 回调主进程的 `SocketServer`（路由 `/memo/read`、`/memo/touch`、`/memo/add`、`/memo/delete`、`/memo/set-weight`），用于项目记忆条目的事务性管理
- **`src/scripts/mcp-image-generation/server.ts`**：Image Generation MCP server，提供 `image_generation` 工具。通过 Unix Domain Socket 回调主进程的 `SocketServer`（路由 `/image-generation/generate`），用于文本生成图片
- **`src/scripts/mcp-toolbox/server.ts`**：Toolbox MCP server，提供编码解码（base64/url）、哈希、时间、UUID/短 ID、随机数、图片处理（metadata/thumbnail/resize/convert）、QR 码生成、音频文件转写（`audio_transcribe`）、文字转语音（`text_to_speech`）等工具集。通过 Unix Domain Socket 回调主进程的 `SocketServer`（路由 `toolbox/*`）。始终加载，不受 feature flag 控制；工具本身也始终注册，未配置语音识别 / 合成时在执行阶段返回带指引的错误

Skills、ask-user、search、share-to-user、memory 和 image-generation 的 MCP Server 是否启动由会话的 `features` 配置控制（`ALL_FEATURES` 默认为 `["skills", "search", "image_generation", "memory", "ask_user", "share_to_user"]`），通过 `session/mcp-config.ts` 中的 `buildMcpServersConfig()` 按需注入。此外，toolbox MCP Server 始终加载，不受 feature flag 控制。

MCP 子进程的构建入口在 `electron.vite.config.ts` 中配置，输出到 `out/scripts/`。

### Worker 子进程（非 MCP）

以下 Worker 子进程不是 MCP Server，它们是普通工作子进程，通过 stdin/stdout JSON 消息与后端搜索模块通信：

- **`src/scripts/worker-ripgrep/worker.ts`**：Ripgrep 搜索 Worker，由 `src/backend/search/ripgrep.ts` 以子进程方式启动，通过 stdin/stdout JSON 通信执行文件内容搜索
- **`src/scripts/worker-file-outline/worker.ts`**：File Outline Worker，由 `src/backend/search/file-outline.ts` 以子进程方式启动，使用 tree-sitter WASM 解析文件结构大纲

### Agent 进程（两种类型）

**Stdio Agent**：通过 `child_process.spawn` 启动，使用 ACP SDK 的 NDJSON stdio 通信

**API Agent**：进程内运行 `ApiAgent` 子类实例（`OpenaiCompatibleAgent` / `OpenResponsesAgent`），通过 ACP SDK 的 `ndJsonStream` 和 `AgentSideConnection` 桥接——对外表现为标准 ACP Agent

## 核心设计决策

### 1) Agent 类型多态

Fello 支持两种 Agent 类型，通过 `src/shared/schema.ts` 中的 `AgentInfo` 判别联合类型区分：

```typescript
type AgentInfo = StdioAgentInfo | ApiAgentInfo
```

- **StdioAgentInfo**：`type: "stdio"`, `command`, `args`, `env`
- **ApiAgentInfo**：`type: "api"`, `provider: "openai-compatible" | "open-responses"`, `baseUrl`, `apiKey`, `headers`，以及可选的 `contextWindowTokens`（默认 128000）、`modelIdTemplate`、`models`

`ACPBridge` 根据 `AgentInfo.type` 路由到对应的 spawner（`spawnStdioAgent` 或 `spawnApiAgent`），两者都实现统一的 `AgentProcess` 接口。

### 2) Session 级 Bridge 生命周期

`createBridgeConnectModule()` 使用 `Map<sessionKey, Promise<ACPBridge>>` 管理连接。常规会话各自以 Fello `session.id` 作为 key 持有 Bridge；创建会话时先使用临时 key，取得 Agent `resumeId` 并持久化后再通过 `rekeyBridge()` 切换到正式 key。

- 新建会话：`ACPBridge.newSession()`
- 恢复会话：`ACPBridge.loadSession()`
- 发送消息：`ACPBridge.sendPrompt()`
- 取消生成：`ACPBridge.cancel()`
- 关闭与清理：`killBridge()` / `killBridgesByAgent()` / `clearAll()`

每个 `ACPBridge` 封装对应的 Agent 连接/进程，并按 ACP `resumeId` 缓存模型、模式、思考级别、配置选项和已加载会话状态。

### 3) 事件驱动的 UI 渲染

所有 ACP 增量事件统一经过同一链路进入 Zustand，再由 React 渲染：

```
ACPBridge.onSessionUpdate
  → bridge-connect.broadcastAndSaveSessionUpdate()
  → session/notifications.ts 持久化并调用 sendEvent("session-update")
  → Electron IPC / WebUI WebSocket 传输
  → mainview/backend.ts emit()
  → App.tsx handleSessionUpdate()
  → reduceSessionNotification(sessionId, currentState, notification)
  → useAppStore(sessionStates)
  → ChatArea / Bubble 组件更新
```

这种设计保证了实时流式更新与历史重放的处理逻辑一致。

### 4) 会话隔离与全局多态状态

`store.ts` 使用 `Map<sessionId, SessionState>` 管理每个会话隔离的：

- messages (`ChatMessage[]` 多态数组)
- `usage`: 上下文窗口用量（ACP `usage_update` 事件更新，stable 字段 `used/size/cost`）
- permission 请求队列
- activeToolCalls

所有的消息通过 `src/mainview/lib/chat-message.ts` 中的 `StreamableMessage` 等接口实现了多态结构（基于 `ContentBlock` 数组），并且依靠 Zustand 的 Immutable 更新保证 React 流式渲染性能。

全局共享状态则直接挂载于 store 根层级：

- `configuredAgents`：用户在设置中自定义的可用 Agent 及启动配置
- `configuredMcpServers`：用户在设置中自定义的可用 MCP 服务器配置
- `theme`：UI 主题配置（深色、浅色、跟随系统）
- `i18n`：应用语言配置（英语、简体中文）
- `snippets`：用户自定义的 Snippets 列表
- `webUIStatus`：WebUI 服务状态
- `ilinkStatus`：微信 iLink 连接状态
- `activeIlinkSessionId`：当前 iLink 活跃会话 ID
- `isMacApp` / `isFullScreen`：平台与窗口状态

此外，模型、模式、思考级别（`models` / `modes` / `thoughtLevels`）以及 Agent 初始化信息（`initializeInfo`）现在作为 `SessionInfo` 的一部分直接与每个独立的会话元数据绑定，前端会根据当前会话的 `SessionInfo` 直接渲染，避免了全局状态同步带来的界面闪烁问题。

### 5) 主进程统一托管系统能力

敏感或系统相关能力全部由主进程执行：

- 文件树读取、创建、删除、重命名、移动
- 系统对话框（选择目录）
- 原生右键菜单
- Finder 定位
- PTY 终端创建/输入/销毁/resize
- iLink 微信连接与消息收发
- Skills 目录扫描与安装

渲染层只发起受限 RPC，不直接接触 Node API。

### 6) 个人助理是伪会话

助理没有 `ProjectInfo` / `SessionInfo` 记录，也不进入侧边栏的项目会话列表；`assistantId` 直接充当伪 session id：

- 会话层以 `assistant.isAssistantSession(sessionId)` 分派 `sendPrompt` / `cancelPrompt` / `getHistorySegment` / `models` / `thoughtLevels` / `isSessionStreaming`；`updateSession` / `deleteSession` 显式拒绝助理 id。
- 每个助理有自己的 `ACPBridge`，由 `src/backend/assistant/index.ts` 统一富化通知、写入 `chat/messages*.jsonl` 并广播 `session-update`（助理是伪会话，`sessionId` 即 `assistantId`）。
- 前端复用 `reduceSessionNotification`、`ChatArea`、气泡与用量条；助理自己的模型历史与 UI 通知流分开存储，Dream 只裁剪前者（保留最近两轮）。

完整架构、Dream、提醒、Worker 与数据布局见 [`docs/assistant.md`](./assistant.md)。

## 关键数据流

### A. 新建会话

```
Renderer: addProject(pickWorkDir)
  → Main: storage.addProject(project.json)
  → Renderer: 在项目下触发 newSession(projectId, agentId, mcpServers, permissionMode)
  → Main: ensureBridge(tempKey, agentId, cwd) → spawn Agent process (Stdio or API)
  → Agent: newSession
  → Main: storage.createSession(session.json)
  → Main: rekeyBridge(tempKey, session.id) + 创建 Session Socket Server
  → Renderer: 刷新 sessions + 进入 active session
```

### B. 恢复会话

```
Renderer: resetSessionState(sessionId)
  → Main: loadSession(sessionId)
  → Agent: loadSession/resumeSession (服务端重放历史或从本地 history.jsonl 恢复)
  → session-update 持续推送
  → reduceSessionNotification 重建消息/工具/usage 状态
```

### C. 发送消息（流式）

```
ChatInput submit
  → 立即写入本地 user message + isStreaming=true
  → Main: sendPrompt
  → Agent: sendPrompt
  → session-update chunk 持续到达（text-delta / reasoning-delta / file / tool-call / tool-result）
  → reduceSessionNotification / calculateToolCallUpdate
  → 生成结束: Agent 通过 result.usage 采集 Token 用量
    → 发 sessionUpdate("usage_update", { used, size }) 更新上下文窗口进度（stable 协议字段）
    → 若为进程内 api-agent：同时经 tokenUsageReporter 回调（不走 ACP）把本轮 usage + 本地
      tokenBreakdown 交给 backend，写入会话目录的 token-usage.jsonl（供「查看明细」）
  → prompt 只返回 { stopReason }（PromptResponse 已无 usage 字段）
  → reduceFlushStreaming 收尾，结束 streaming 状态

「查看明细」只对 api-agent 会话出现（usage-button 按 configuredAgents 里的 type === "api" 判断）：
明细页调 getSessionTokenUsage 读 token-usage.jsonl；stdio 第三方 agent 没有这份数据，
用量面板只显示上下文窗口与 cost。
```

#### 流式期间的待发送队列

- 触发：输入框或外设语音面板提交时，会话 / 助理正处于 streaming；助理处于 Dream 时也走同一队列，等 Dream / wake 结束后的 onChatIdle 再发送。
- Renderer 构造 ContentBlock[]（同一 display_id，不带 optimistic_id），调用 enqueuePendingPrompt；Main 存入 backend 内存 Map 并广播 pending-prompts-changed。autoSend=true 时入队会立即尝试一次，忙时等 onChatIdle。
- 队列带一个 autoSend 标记：只有当前回合正常 end_turn 且 autoSend=true 时，Main 才自动 FIFO 调用 sendPrompt 发送。
- 非正常 end_turn（取消 / 报错 / 达到上限）、用户点停止（cancelPrompt）或 iLink 接管会把 autoSend 置 false；手动发送某一条或队列清空后恢复 true。
- 非 streaming 且连接正常时，待发送列表每行都显示「发送」按钮，调用 sendPendingPromptNow（把该条移到队首、恢复 autoSend 后走统一 flush）；autoSend=false 时额外显示「已暂停」。用户在输入框直接发送新消息也会解除暂停，该轮正常结束后继续 FIFO。
- 助理的活跃 wake（提醒 / worker 事件）优先于待发送队列：flush 会等活跃 wake 清空且助理空闲后再发送；用户手动点「发送」也遵守该顺序。投递失败进入 60 秒退避的 wake 不算活跃，不会阻塞队列。
- session 与 assistant 共用 onChatIdle：session 回合结束、assistant 用户回合结束、活跃 wake 清空、Dream 结束都会通知；pending 在这个事件上尝试发送，入队 / 手动发送也会立即尝试一次，不再轮询。
- assistant 的「空闲」包含已连接、非 streaming、非 Dream、没有活跃 wake（draining 或 failedAttempts=0 的队列项）；Dream / wake 结束时 assistant 先 drainWakes，再通知 session。暂停中的队列仍等用户点「发送」。
- 自动发送消息的多个 content block 在 reducer 中按 _meta.display_id 合并为一条用户消息。
- ChatTextarea 的 topSlot 渲染待发送列表，cancelPendingPrompt 可随时取消。
- 队列只存在 backend 内存：关闭/重开窗口不丢，backend 进程退出才清空；关闭/删除会话、删除/禁用助理时清空。
- 流式期间键盘与语音提交都入队，不再 cancelPrompt 打断当前回合；自动发送失败发 pending-prompt-failed，该条已出队且不会自动重试，渲染层弹 toast。事件只带原始 error / stopReason，不携带 backend 本地化文案。
- 忙信号不跨 IPC 当文案匹配：`AssistantBusyError` 与 `isAssistantBusyError` 在 `backend/assistant/errors.ts`，同进程的会话层用 `instanceof` 识别；`sendAssistantPrompt` 遇到它（非 iLink）直接入队并返回 `{ stopReason: "cancelled", queued: true }`，`finishPromptTurn` 按 queued 继续队列。渲染层只看 `result.queued`，不再匹配 `ASSISTANT_BUSY_MESSAGE` 字符串。
- iLink 普通消息 / snippet 以 source=ilink 调用 sendPrompt：先把 autoSend 置 false（保留已写好的队列，避免自动续发抢先）；助理正在 Dream 时先 cancelDream，再 waitForDream 等它收尾，最后取消当前回合并发送 —— 手机端消息不陪 Dream 等待。桌面端排队内容保留为暂停状态，等用户手动继续。iLink `!` 命令同样会先取消当前回合，因此也会暂停桌面队列（cancelPrompt 恒定暂停）；命令本身不取消 Dream。
- iLink 错误只回推 source=ilink 的轮次；桌面 / 待发送轮次的失败只走前端 toast（含 pending-prompt-failed），技术错误不原样透传到微信。iLink 轮次的技术错误也统一回落为 errorProcessing，已知 stopReason 用各自的友好文案。
- 会话与助理共用 preparePromptTurn / finishPromptTurn：前者处理队列暂停恢复与上一轮 ask-user 清理，后者处理 iLink 收尾与正常结束后的 autoSend 状态迁移；差异只在执行器本身（ACP session vs 助理 agent）。

### D. 权限请求（通过 askUser 通用通道）

```
Agent requestPermission
  → Main: 通过 askUser() 统一通道
  → Renderer: 显示 AskUserDialog（选项含 danger 标记）
  → 用户选择 optionId
  → Main: resolve pending permission
  → Agent 继续执行 tool
  → 若选择"始终允许"，持久化到 session state
```

### E. 终端输出链路

```
Renderer: createTerminal(sessionId, cwd)
  → Main: node-pty spawn shell
  → Main event: terminal-output / terminal-exit (同时持久化到 sessionDir/terminals/ 下)
  → Renderer subscribe 更新 xterm 实例 (或通过 AgentTerminalOutput 渲染)
  → 用户输入 onData → writeTerminal 回传 PTY
```

### F. iLink 微信消息流

```
用户微信 → iLink Server → Main: ILinkBridge.poll() → onMessage callback
  → Main emit "ilink-status-changed" / 转发消息到活跃 session
  → Renderer store 更新 ilinkStatus
  → Agent 处理消息并回复
  → Main: ILinkBridge.sendTextReply() → iLink Server → 用户微信
```

### G. Ask User / Skills（Agent 通过 MCP 与主进程交互）

#### Ask User

```
正向：Agent → 用户
  Agent 调用 ask_user MCP tool
    → MCP ask-user server: HTTP POST /ask-user/ask over Unix Socket
    → Main SocketServer: askUserAskRequestSchema 校验
    → Main askUser(): 生成 askUserId, sendEvent("ask-user-request")
    → Renderer store: 追加到 askUserRequests 队列
    → AskUserDialog: 展示选项或输入框

反向：用户 → Agent
  用户点击选项 / 提交输入
    → Renderer: backend.request.respondAskUser({ sessionId, askUserId, value })
    → Main: resolve pendingAskUserRequests Promise
    → SocketServer: 返回 { value, reason } 给 MCP server
    → MCP server: 格式化为 MCP 文本响应
    → Agent: 收到 tool call 结果
```

#### Skills

```
Agent 调用 list_skills / activate_skill MCP tool
  → MCP skills server: HTTP POST /skills/catalog 或 /skills/detail over Unix Socket
  → Main SocketServer: 查询 Skills 目录或读取指定 Skill 详情
  → 返回结果给 MCP server
  → Agent: 收到 tool call 结果
```

#### Search

```
Agent 调用 grep / glob / file_outline MCP tool
  → MCP search server: HTTP POST over Unix Socket（/search/grep、/search/glob、/search/file_outline）
  → Main SocketServer: 查询 ripgrep worker 或 file-outline worker
  → 返回结果给 MCP server
  → Agent: 收到 tool call 结果
```

#### Share-to-User

```
Agent 调用 share_to_user MCP tool
  → MCP share-to-user server: HTTP POST /share-to-user/share over Unix Socket
  → Main SocketServer: 执行文件分享逻辑（shareToUser()）
  → 返回确认给 MCP server
  → Agent: 收到 tool call 结果
```

## 生命周期与退出策略

- 启动：`app.whenReady()` 后设置菜单、Dock 图标、创建主窗口，尝试恢复 iLink 会话
- 开发模式：附加 renderer console 与 did-fail-load 诊断日志
- macOS 行为：关闭窗口不退出进程，`activate` 时重建窗口
- 退出：`before-quit` 同步清理 Agent 进程组、iLink 连接与所有 PTY 终端

## 持久化边界

- 客户端本地保存项目元数据、会话元数据（`session.json`）
- Stdio Agent 会话的聊天历史通过主进程进行落盘拦截：`messages.jsonl` 为兼容旧数据的 segment 0，后续完整 user group 写入 `messages-000001.jsonl` 等 NDJSON segment；前端按 segment 懒加载
- API Agent 会话的聊天历史在 `ApiAgent` 内部直接写入 `history.jsonl`
- API Agent 会话状态（modelId、allowedToolKinds、contextUsedTokens）持久化到 `session.json`
- 删除项目时删除对应 `~/.fello/projects/<project-id>/` 目录（包含其所有会话和日志）
- iLink 凭证和游标持久化到 `~/.fello/ilink/`
