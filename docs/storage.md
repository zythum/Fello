# 数据存储设计与结构

Fello 的所有用户数据均持久化存储在用户主目录下的 `.fello` 文件夹中（例如 macOS/Linux 下的 `~/.fello`）。数据以纯文本（JSON / NDJSON）格式保存，无需依赖额外的数据库服务。这种设计保证了数据的透明性、便携性以及低维护成本。

## 数据根的位置

数据根在**进程启动时解析一次**，修改后需要重启（桌面端在设置里修改会提示重启）。完整的路径规则、`.fellorc` 格式与切换流程见 [数据根（Data Root）](./data-root.md)。

1. 环境变量 `FELLO_DATA_ROOT`（优先；适合调试与 headless server；必须是绝对路径）
2. 用户配置文件 `~/.fellorc`（dotenv 格式；留空表示使用默认目录；可写绝对路径，或相对于该文件所在目录的相对路径）
3. 默认 `~/.fello`

**不做任何展开**：`~`、`$VAR`、`%VAR%` 一律按字面量处理。所以 `FELLO_DATA_ROOT=~/fello` 会被当成相对路径 `<home>/~/fello`，启动时因为目录不存在而报错——想在 home 下放数据，请直接写相对路径：

```ini
FELLO_DATA_ROOT=.fello-data
```

被配置的数据根**不会被自动创建**：移动盘未挂载或目录不存在时，桌面端弹出恢复对话框（重试 / 本次用默认目录 / 重命名配置文件 / 退出），headless server 打印错误并以 `1` 退出。

崩溃日志固定写到 `~/.fello-crash.log`，与数据根解耦——配置本身坏掉时仍然需要它。

## 平台差异

| | macOS / Linux | Windows |
| --- | --- | --- |
| 默认数据根 | `~/.fello` | `%USERPROFILE%\.fello` |
| 配置文件 | `~/.fellorc` | `%USERPROFILE%\.fellorc` |
| 路径写法 | `/Volumes/SSD/fello`、`.fello-data`（相对 `.fellorc`） | `D:\fello`、`.fello-data`（正斜杠也接受） |
| `.fellorc` 权限 | 0600 生效 | `chmod` 只影响只读位 |
| 目录 `fsync` | 可用（APFS 上 `fsync` 不等于 `F_FULLFSYNC`） | 不可用，已忽略 |
| 原子替换 | `rename` 原子 | `rename` 原子；被杀毒 / 独占句柄挡住时重试 3 次 |
| 路径长度 | 无 260 限制 | 超过 260 字符需要系统开启长路径支持 |

路径比较按平台处理：Windows 大小写不敏感（并先用 `realpath` 归一短名 / junction），POSIX 按字面比较（两边都存在时先 `realpath`）。

`.fellorc` 的值**不要用双引号包裹**：.env 格式会把双引号内的 `\n` / `\r` 当换行处理，`C:\new\...` 这类路径会被破坏。含 `#` 或首尾空格时，Fello 写入时会自动改用单引号。

`.fellorc` 里的引号由 .env 解析器处理；环境变量的值请直接写路径（不要带引号）。`~`、`%USERPROFILE%` 不会被展开：环境变量请写绝对路径；`.fellorc` 里也可以写相对路径。

网络漫游目录 / UNC 共享上，`rename` 的原子性和 `O_EXCL` 互斥都不保证，建议把数据根放在本地磁盘。

## 目录结构

```text
~/.fello/
├── settings.json                  # 全局设置（代理配置、MCP 服务器、主题、语言等）
├── mcp-oauth/                     # MCP OAuth 凭证；每个 server 一个 <mcp_id>.json（权限 0o600）
├── sockets/                       # Unix-like 系统的 MCP IPC socket 文件
├── temp/                          # 临时文件目录：每个 API Agent 会话 `<session_id>/`、助理 `assistant-<id>/`，以及各模块的短生命周期文件；由 temp 清理器按时间与大小清理（见下）
├── projects/                      # 项目工作区数据（Stdio Agent 会话）
│   └── <project_id>/              # 每个项目一个独立文件夹，<project_id> 是项目路径 cwd 的 SHA1 哈希值
│       ├── project.json           # 该项目的元数据
│       ├── memory.json            # 该项目跨会话共享的持久记忆
│       └── sessions/              # 该项目下的所有会话记录
│           └── <session_id>/      # 每个会话一个独立文件夹，<session_id> 格式为 `<agent_id>:<resume_id>`
│               ├── session.json   # 该会话的元数据
│               ├── messages.jsonl                # 历史事件 segment 0 (NDJSON)
│               ├── messages-000001.jsonl         # 后续完整 user-group segment（按需存在）
│               ├── messages-000002.jsonl
│               └── terminals/                    # 终端输出日志
│                   └── <terminal_id>.log
├── api-agents/                    # API Agent 会话数据
│   └── <agent_id>/                # 每个 API Agent 一个独立文件夹
│       └── sessions/
│           └── <session_id>/      # 每个会话独立文件夹（UUID）
│               ├── session.json   # 会话状态（modelId, allowedToolKinds, contextUsedTokens）
│               └── history.jsonl  # 对话历史 (NDJSON ModelMessage)
├── assistants/                    # 个人助理数据
│   └── <assistant_id>/
│       ├── config.json            # 助理配置
│       ├── session/               # 助理自身模型会话
│       │   ├── state.json         # 运行时状态（模型、思考等级、Dream 调度）
│       │   ├── history.jsonl      # 模型可见对话历史 (NDJSON ModelMessage)
│       │   ├── notes.json         # 待沉淀的笔记
│       │   └── dream-txn/         # Dream 提交日志（事务恢复，正常为空）
│       ├── chat/                  # UI 聊天记录
│       │   └── messages*.jsonl    # UI 通知流分段
│       ├── memory/                # 长期记忆（Dream 产物）
│       │   ├── memory.md          # 压缩后的长期记忆
│       │   └── diary/             # 按时间段的日记
│       ├── reminders/             # 用户提醒
│       │   └── reminders.json
│       └── workers/               # 委派出去的子代理
│           └── <worker_id>/
│               ├── session.json   # 子代理记录
│               ├── messages*.jsonl  # 子代理通知流
│               └── turns.jsonl    # 轮次元数据
├── workspaces/                    # 虚拟 project 工作区
│   └── __assistant__<assistant_id>__/  # 个人助理 workspace（目录名即虚拟 project id）
├── automations/                   # 自动化任务数据
│   └── <schedule_id>/
│       ├── schedule.json          # 计划配置
│       └── tasks/
│           └── <task_id>/
│               ├── task.json      # 任务元数据（状态、时间、错误信息）
│               └── ...            # 任务产出文件（Agent 执行生成）
└── ilink/                         # 微信 iLink 数据
    ├── credentials.json           # 登录凭证（权限 0o600）
    ├── cursor.json                # 消息轮询游标
    └── active-session.json        # 当前活跃会话 ID
```

## 临时目录（`temp/`）的清理

`src/backend/temp-cleaner.ts` 只看修改时间和大小，不关心里面是什么文件：

- **过期：** 修改时间超过 24 小时的文件删除；空目录的修改时间同样超过 24 小时才删，所以刚建好、准备写入的目录不会被误删。
- **超限：** 删完过期的之后，总大小仍超过 2 GB 时，按修改时间从旧到新继续删。
- **时机：** 每次启动异步扫一次（不阻塞启动），之后每小时一次。**退出时不清理**，崩溃或退出残留的文件在下次启动时处理，所以不再打开 Fello 时，未过期的部分会留在磁盘上。
- **安全：** 用 `lstat` 遍历，不跟随符号链接（过期的链接只删链接本身）；单个条目删除失败（例如 Windows 上文件被占用）留到下一次。
- **修改时间不会因读取而刷新**，所以这里的“最久”是最久没写入，不是最久没使用。

API Agent 与助理每一轮开始时对自己的目录做一次 `mkdir -p` 并刷新修改时间（`ensureTempDir`），并在系统提示词里告诉模型：临时文件放这里，过期自动清理，要保留的复制到项目里。MCP 工具返回的图片、音频和 blob 也存到这个目录。上限数值在 `src/shared/node/temp-dir.ts`，提示词文案由它生成，两者不会不一致。

## 数据文件及字段详解

### 1. 全局设置 (`settings.json`)
保存用户的全局偏好设置。文件不存在时，读取逻辑返回默认配置；首次调用 `updateSettings()` 后写入该文件。

| 字段 | 类型 | 说明 |
| :--- | :--- | :--- |
| `agents` | `Record<string, AgentMeta>` | 以 Agent ID 为键的配置对象；读取到 IPC `SettingsInfo` 时转换为数组 |
| ↳ StdioAgentMeta | `object` | `type: "stdio"` |
| &nbsp;&nbsp;↳ `command` | `string` | 启动该代理的命令（如 `"kiro-cli"`） |
| &nbsp;&nbsp;↳ `args` | `string[]` | 启动参数列表（如 `["acp"]`） |
| &nbsp;&nbsp;↳ `env` | `Record<string, string>` | 运行时所需环境变量 |
| &nbsp;&nbsp;↳ `disabled` | `boolean` | 是否停用该代理 |
| &nbsp;&nbsp;↳ `order` | `number` | Agent 在设置列表中的顺序 |
| ↳ ApiAgentMeta | `object` | `type: "api"` |
| &nbsp;&nbsp;↳ `provider` | `string` | API 协议标识：`"openai-compatible"`（Chat Completions）或 `"open-responses"`（Responses） |
| &nbsp;&nbsp;↳ `baseUrl` | `string` | API 服务基础地址 |
| &nbsp;&nbsp;↳ `apiKey` | `string` | API 鉴权密钥 |
| &nbsp;&nbsp;↳ `headers` | `Record<string, string>` | 额外请求头 |
| &nbsp;&nbsp;↳ `disabled` | `boolean` | 是否停用该代理 |
| &nbsp;&nbsp;↳ `order` | `number` | Agent 在设置列表中的顺序 |
| &nbsp;&nbsp;↳ `contextWindowTokens` | `number?` | 可选的模型上下文窗口 token 数 |
| &nbsp;&nbsp;↳ `modelIdTemplate` | `string?` | 可选的模型 ID 模板 |
| &nbsp;&nbsp;↳ `models` | `string[]?` | 可选的手动模型 ID 列表；存在时不调用 `/models` |
| `mcpServers` | `Record<string, McpServerMeta>` | 以 MCP Server ID 为键的配置对象；读取到 IPC `SettingsInfo` 时转换为数组 |
| ↳ StdioMcpServerMeta | `object` | `type: "stdio"` |
| &nbsp;&nbsp;↳ `command` | `string` | 启动该 MCP Server 的命令 |
| &nbsp;&nbsp;↳ `args` | `string[]` | 启动参数列表 |
| &nbsp;&nbsp;↳ `env` | `Record<string, string>` | 运行时所需环境变量 |
| &nbsp;&nbsp;↳ `disabled` | `boolean` | 是否停用该 MCP Server |
| &nbsp;&nbsp;↳ `order` | `number` | MCP Server 在设置列表中的顺序 |
| ↳ HttpMcpServerMeta / SseMcpServerMeta | `object` | `type: "http"` 或 `type: "sse"` |
| &nbsp;&nbsp;↳ `url` | `string` | MCP Server 的 HTTP(S) 或 SSE 端点 |
| &nbsp;&nbsp;↳ `headers` | `Record<string, string>` | 请求或连接时附加的请求头 |
| &nbsp;&nbsp;↳ `auth` | `"none" \| "oauth"` | 认证方式，默认 `none`；`oauth` 时使用 MCP OAuth 2.1 并在 `mcp-oauth/<id>.json` 存凭证 |
| &nbsp;&nbsp;↳ `disabled` | `boolean` | 是否停用该 MCP Server |
| &nbsp;&nbsp;↳ `order` | `number` | MCP Server 在设置列表中的顺序 |
| `theme` | `Object` | 主题设置。 |
| ↳ `theme_mode` | `"light" \| "dark" \| "system"` | UI 主题模式。 |
| `i18n` | `Object` | 国际化设置。 |
| ↳ `language` | `string` | 当前使用的语言代码（如 `"en"`, `"zh-CN"`）。 |
| `fileWatcher` | `Object` | 文件监听设置。 |
| ↳ `enabled` | `boolean` | 是否启用自动监听项目文件变更。 |
| `ilink` | `Object` | iLink 相关设置。 |
| ↳ `useOriginalImage` | `boolean` | 是否使用原图（默认 false，使用缩略图以节省 token）。 |
| `editor` | `Object` | 编辑器设置。 |
| ↳ `name` | `string` | 编辑器标识（传给 launch-editor 的值），如 `'code'`、`'cursor'`、`'zed'`、`'webstorm'` 等。 |
| `sound` | `Object` | 音效设置。 |
| ↳ `volume` | `number` | 音量 0-100。 |
| ↳ `muted` | `boolean` | 是否静音。 |
| ↳ `theme` | `"soft" \| "crisp"` | 音效风格。 |
| `snippets` | `Array?` | 用户自定义的文本片段列表。 |
| ↳ `id` | `string` | Snippet 的唯一标识符。 |
| ↳ `title` | `string` | Snippet 的显示标题。 |
| ↳ `content` | `string` | Snippet 的文本内容。 |
| `imageGeneration` | `Array?` | 图片生成 Provider 列表。 |
| ↳ `id` | `string` | Provider 的唯一标识符。 |
| ↳ `name` | `string` | 用户自定义名称（如 `"OpenAI GPT-Image"`）。 |
| ↳ `provider` | `string` | Provider 类型（目前仅 `"openai-compatible"`）。 |
| ↳ `baseUrl` | `string` | API 基础地址。 |
| ↳ `apiKey` | `string` | API 鉴权密钥。 |
| ↳ `headers` | `Record<string, string>?` | 可选额外请求头。 |
| ↳ `extraBody` | `Record<string, unknown>?` | 可选额外请求体参数（如 quality 等厂商特有参数）。 |
| ↳ `model` | `string` | 模型标识（如 `"gpt-image-2"`）。 |
| ↳ `active` | `boolean` | 是否激活。 |

### 1.1 MCP OAuth 凭证 (`mcp-oauth/<mcp_id>.json`)

MCP Server 在设置里开启 `auth: "oauth"` 时，OAuth 客户端信息与 token 单独存放在该目录，不写入 `settings.json`，也不经 IPC 下发给渲染层。文件权限为 `0o600`，采用临时文件 + rename 原子替换。

| 字段 | 类型 | 说明 |
| :--- | :--- | :--- |
| `version` | `number` | 当前为 `1`。 |
| `serverId` | `string` | MCP Server ID（与 settings 中的 key 一致）。 |
| `url` | `string` | 保存凭证时对应的 MCP Server URL；URL 变化后旧凭证视为失效。 |
| `clientInformation` | `object?` | OAuth 客户端注册信息（`client_id` 等，保留 SDK 返回的 `issuer` 绑定字段）。 |
| `clientInformationSource` | `"dynamic" \| "static"` | 是否通过动态客户端注册（DCR）获得。 |
| `tokens` | `object?` | `access_token` / `refresh_token` / `expires_in` / `scope` / `issuer` 等，原样保存 SDK 返回值。 |
| `authorizationServerInformation` | `object?` | 授权服务器 `issuer` / `authorizationServerUrl` / `tokenEndpoint` 绑定信息。 |
| `updatedAt` | `number` | 最后写入时间（毫秒时间戳）。 |

`codeVerifier`、`state` 等授权流程中间态只保存在 backend 内存，不落盘。回调地址固定为 GitHub Pages 上的回调页 `https://zythum.github.io/Fello/mcp/oauth/callback.html`（DCR 注册的 `redirect_uris` 依赖该地址；页面只展示回调参数，用户复制回 Fello 粘贴完成授权）。

凭证文件由 backend 在保存设置时按差异清理：server 被删除、不再是 oauth、改为 stdio 或 URL 变化时删除对应文件；设置页「清除授权」也会删除。流程与状态详见 [mcp-oauth.md](./mcp-oauth.md)。

### 2. 项目元数据 (`projects/<project_id>/project.json`)
管理用户添加的各个本地代码仓库或工作区。

| 字段 | 类型 | 说明 |
| :--- | :--- | :--- |
| `id` | `string` | 项目的唯一标识符。生成规则：`SHA1(cwd)`。 |
| `title` | `string` | 项目的显示名称。默认取 `cwd` 目录的 basename（如 `"fello"`）。 |
| `cwd` | `string` | 项目的绝对路径。 |
| `created_at` | `number` | 项目的创建时间（**毫秒级**时间戳，如 `Date.now()`）。 |

### 3. 项目记忆 (`projects/<project_id>/memory.json`)
保存该项目跨 Agent、跨会话共享的持久记忆。`entries` 是唯一事实来源，文件不持久化 entry ID 或派生 summary。

| 字段 | 类型 | 说明 |
| :--- | :--- | :--- |
| `version` | `number` | 当前为 `1`，用于未来兼容迁移。 |
| `entries` | `MemoryEntry[]` | 项目记忆条目；写入时按 weight、date 排序。 |
| `entries[].weight` | `1 \| 2 \| 3` | 未来工作影响：背景、稳定知识、必须遵守的行为约束。 |
| `entries[].text` | `string` | 简洁、自包含的事实。 |
| `entries[].date` | `YYYY-MM-DD` | 记录、更新或最近使用的 UTC 日期。 |
| `entries[].tags` | `string[]` | 开放语义检索关键词。 |

完整的查询、事务、运行时 ID、关键约束注入和容量整理设计见 [Memory — 项目级持久记忆](./memory.md)。

### 4. 会话元数据 (`projects/<project_id>/sessions/<session_id>/session.json`)
记录用户在特定项目中与特定 Agent 的对话历史元数据。

| 字段 | 类型 | 说明 |
| :--- | :--- | :--- |
| `id` | `string` | Fello 侧的会话唯一标识。生成规则：`<agent_id>:<resume_id>`。 |
| `title` | `string` | Agent / 自动标题。初始为空，首次发消息时先用首条消息兜底；API Agent 会用模型生成标题，此后 Agent 也可随时通过 `session_info_update` 改写它。 |
| `user_title` | `string?` | 用户手动设置的标题。存在时优先生效，并冻结 Agent 的标题变更；删除该字段即回落到 `title`。`SessionInfo` 分别暴露 `title`（对应本文件的 `title`）与 `userTitle`，展示方统一用 `resolveSessionTitle()` 取「用户标题优先」的结果。 |
| `agent_id` | `string` | 该会话使用的代理 ID（关联 `settings.json` 中的 Agent）。 |
| `resume_id` | `string` | **[关键]** Agent 侧（如 ACP 协议底层）的真实会话 ID，用于向 Agent 恢复历史上下文。 |
| `project_id` | `string` | 该会话所属的项目 ID。 |
| `cwd` | `string` | 会话的当前工作目录。 |
| `created_at` | `number` | 会话的创建时间（**毫秒级**时间戳）。 |
| `updated_at` | `number` | 会话的最后更新时间（**毫秒级**时间戳）。用户发消息、手动改标题时更新；**Agent 改标题不更新**（重命名不算会话活动，否则会话会被顶到侧边栏最前）。 |
| `mcp_servers` | `string[]` | 该会话启用的 MCP Server ID 列表。 |
| `features` | `Feature[]` | 该会话启用的 feature 列表（如 `"skills"`、`"search"`、`"memory"`、`"image_generation"`、`"ask_user"`、`"share_to_user"`）。 |
| `permission_mode` | `"ask" \| "allow-all"` | 权限模式：每次询问或默认全部允许。 |
| `models` | `SessionModelState \| null` | 会话的模型配置缓存，包含可用模型及当前选中的模型 ID。 |
| `modes` | `SessionModeState \| null` | 会话的模式配置缓存（仅 Stdio Agent）。 |
| `thought_levels` | `SessionThoughtLevelState \| null` | 会话的思考级别配置缓存。 |
| `initialize_info` | `InitializeResponse \| null` | 代理的初始化信息缓存（包括代理能力、名称、版本等）。 |

> **⚠️ 关于 `id` 与 `resume_id` 的防混淆提示**：
> 在 Fello 的后端逻辑中，`session.id` 仅用于 Fello 自身管理 UI 侧的路由和列表。
> 当需要与底层的 ACP 服务（Agent 进程）通信时（例如 `loadSession` 或 `prompt`），必须传入 `session.resume_id`，绝不能传入 `session.id`。

### 5. API Agent 会话状态 (`api-agents/<agent_id>/sessions/<session_id>/session.json`)
存储 API Agent 会话的运行时状态，由 `ApiAgent` 管理。

| 字段 | 类型 | 说明 |
| :--- | :--- | :--- |
| `modelId` | `string \| null` | 当前选中的模型 ID。 |
| `allowedToolKinds` | `string[]` | 被"始终允许"的工具权限种类列表。 |
| `contextUsedTokens` | `number \| undefined` | 上下文窗口已用 Token 数（可选，持久化后恢复用）。 |

### 6. 个人助理数据 (`assistants/<assistant_id>/`)

个人助理是单会话，但数据按域拆成 `session/`、`chat/`、`memory/`、`workers/` 和 `reminders/`：

| 路径 | 说明 |
| :--- | :--- |
| `config.json` | 助理身份与配置（来源 Agent、MCP、Dream 设置等） |
| `session/state.json` | 助理自身运行时状态：模型、思考等级、token 用量、Dream 调度 |
| `session/history.jsonl` | 模型可见的 `ModelMessage` 历史，用于恢复助理自己的上下文 |
| `session/notes.json` | 助理的笔记，Dream 并入记忆和日记后清空 |
| `chat/messages*.jsonl` | UI 通知流分段，用于渲染聊天界面 |
| `memory/memory.md` | Dream 压缩后的长期记忆，注入助理 system prompt |
| `memory/diary/` | Dream 生成的日记条目，供日历与 `diary_query` 使用 |
| `reminders/reminders.json` | 用户提醒配置与触发状态 |
| `workers/<worker_id>/` | 委派出去的 ACP 子代理记录、通知流与轮次元数据 |

`config.json` 字段：

| 字段 | 类型 | 说明 |
| :--- | :--- | :--- |
| `id` | `string` | `pa_` + 8 位十六进制；同时是伪 session id，不能包含 `:` |
| `name` | `string` | 展示名称 |
| `disabled` | `boolean` | 停用后保留数据，但不启动 bridge / 提醒 / worker |
| `createdAt` | `number` | 创建时间（毫秒） |
| `sourceAgentId` | `string \| null` | 来源 API Agent id；必须是已启用的 OpenAI-compatible API Agent |
| `mcpServers` | `string[]` | 该助理可用的全局 MCP Server id |
| `dream.maxContextTokens` | `number` | Dream 硬上限，默认 `96_000`，不能超过来源 Agent 的上下文窗口 |
| `dream.preferredTime` | `string` | 每日 Dream 时间 `HH:mm`，默认 `02:00` |

`session/state.json` 字段：

| 字段 | 类型 | 说明 |
| :--- | :--- | :--- |
| `modelId` | `string \| null` | 当前模型 |
| `thoughtLevel` | `string` | `auto` / `max` / `high` / `low` |
| `contextUsedTokens` | `number` | 最近一轮 input + output token 数 |
| `lastDreamAt` | `string \| null` | 上次 Dream 结束时间 |
| `historyStartedAt` | `string \| null` | 当前 Dream 周期起点；Dream 后清空 |
| `historyTokens` | `number` | 新消息序列化后的 token 数（不含保留的旧消息） |
| `consolidatedMessages` | `number` | 历史开头已被上次 Dream 整理、只作上下文保留的消息条数 |
| `needsDream` | `boolean` | 是否需要 Dream |
| `dreamUrgency` | `"none" \| "scheduled" \| "required"` | 触发级别 |
| `dreamScheduledFor` | `string \| null` | 已武装的下一次 Dream 目标时刻 |

`session/history.jsonl` 与 `chat/messages*.jsonl` 是两套不同的数据：前者给模型恢复上下文，Dream 之后只保留最近两轮的纯文本；后者给界面重放通知，不会被 Dream 删除，不能互相替代。

个人助理的完整机制（Dream 调度、提醒投递、worker 生命周期、事件协议）见 [Personal Assistant — 个人助理](./assistant.md)。

### 7. 历史会话流事件 (`messages*.jsonl` / `history.jsonl`)

**Stdio Agent (`messages.jsonl`、`messages-000001.jsonl`...)**：存储由 ACP 协议产生的会话状态增量更新日志（Event Stream）。`messages.jsonl` 是兼容旧数据的 segment 0；后续 segment 使用 6 位递增编号。

| 特性 | 说明 |
| :--- | :--- |
| **格式** | **NDJSON** (Newline Delimited JSON)，每行是一个完整的 `SessionNotificationFelloExt` 对象。 |
| **分段规则** | 在一次主 `sendPrompt` 开始时选择目标 segment。单个 segment 最多容纳 20 个完整 user group，或在下一次 prompt 开始前已达到 16 MiB；同一 prompt 的全部 content block、后续 agent 与工具事件不会跨 segment。 |
| **持久化机制** | 主进程拦截 `session-update` 事件，追加到当前最大编号的 segment。 |
| **读取与恢复** | 初次打开读取最新 segment；若它不足 20 个 user group 且有前驱，会合并一个前驱以避免首屏过短。前端按 `previousSegmentId` 继续请求更早 segment，并将已加载通知交给同一 Reducer 重放。 |

**API Agent (`history.jsonl`)**：由 `ApiAgent` 直接管理，存储 AI SDK 的 `ModelMessage` 数组。

| 特性 | 说明 |
| :--- | :--- |
| **格式** | **NDJSON**，每行是一个 `ModelMessage` 对象（含 `role` 和 `content`）。 |
| **持久化机制** | 每次 `prompt` 完成后追加用户消息和助手响应。 |
| **读取与恢复** | 在 `resumeSession` 时按行解析，恢复完整的对话历史到 `session.history`。 |

### 8. 终端日志 (`terminals/<terminal_id>.log`)

存储 Agent 在运行过程中通过终端输出的日志内容。终端日志被持久化到当前会话的 `terminals` 目录下，确保会话休眠后或重启应用时终端输出不丢失。

### 9. iLink 数据 (`ilink/`)

| 文件 | 说明 |
| :--- | :--- |
| `credentials.json` | 微信 iLink 登录凭证（token、userId、accountId 等），权限 0o600 |
| `cursor.json` | 消息轮询游标，用于增量获取新消息 |
| `active-session.json` | 当前 iLink 活跃的 Fello 会话 ID，用于将微信消息路由到特定会话 |

---

- **纯同步操作**：后端在部分场景（如 API Agent session.json 的写入/删除）使用了 Node.js `fs` 模块的同步方法。考虑到配置文件均为小型 JSON，这避免了复杂的异步处理，同时内存占用和 IO 开销极小。
- **自动容错与降级**：在读取文件时采用了 `try/catch` 包裹，并在必要字段使用类型回退（Fallback）。如果 JSON 解析失败、字段结构变更或文件缺失，会返回默认对象或 `null`，确保整个后端不至于崩溃。
- **时间单位统一**：项目元数据存储的时间戳为毫秒级（`Date.now()`），与前端保持一致。
