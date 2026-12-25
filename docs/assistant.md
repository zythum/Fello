# 个人助理（Personal Assistant）

个人助理是 Fello 内置的常驻助手：每个助理拥有自己的配置、workspace、对话历史、长期记忆、提醒和 worker。它可以创建多个，但每个助理内部始终只有一个模型会话。

本文描述当前已实现的机制。使用说明见 [`guides/zh-CN/assistant.md`](../guides/zh-CN/assistant.md) 与 [`guides/en/assistant.md`](../guides/en/assistant.md)。

## 定位与边界

- **伪会话**：`assistantId` 同时充当 Fello 侧的伪 session id，路由为 `/assistant/:assistantId`。助理不会进入项目的会话列表，也不会创建真实的 `ProjectInfo` / `SessionInfo` 记录。
- **单会话**：每个助理只有一个模型会话（`session/history.jsonl`），没有「新建会话」，也没有向量检索。记忆与日记都是人类可读的 Markdown。
- **进程内 ACP Agent**：`AssistantAgent` 实现 ACP Agent 接口，由 `backend/assistant/index.ts` 通过 `ACPBridge` 挂在主进程内，不额外 spawn 子进程。
- **来源 Agent 限制**：`sourceAgentId` 必须指向一个已启用、`provider: "openai-compatible"` 的 API Agent；Stdio Agent 不能作为助理来源。
- **工具面按需扩张**：当前包含时间、日记检索、提醒、文件系统、搜索、Shell、读图、ask_user、分享、MCP 和 worker；没有项目记忆或会话层 subagent 工具。
- **文件边界不是沙箱**：助理可读取本机任意文件；写入只硬性禁止助理运行时目录（`~/.fello/assistants/**` 及旧版目录），删除只允许 workspace 内路径。workspace 外写入依赖系统提示词要求模型先 `ask_user` 征得同意，不是强制拦截。

## 模块分层

| 位置 | 职责 |
| :--- | :--- |
| `src/assistant/config.ts` | 助理配置、目录布局、创建 / 更新 / 删除（含 workspace） |
| `src/assistant/storage.ts` | 每助理持久化：`state.json`、`history.jsonl`、`notes.json`、`memory.md`、`chat/messages*.jsonl` 分段 |
| `src/assistant/assistant-agent.ts` | 进程内 ACP Agent：模型 / 思考等级、prompt 循环、系统提示词、工具装配、Dream 调度 |
| `src/assistant/dream.ts` | 记忆沉淀：以 memory 作 system、原始历史作上下文、末尾一条 user 消息放任务，结构化输出日记与长期记忆，只保留最近两轮模型历史 |
| `src/assistant/note-tool.ts` | `note_*` 工具，读写 `session/notes.json`，Dream 时被并入记忆后清空 |
| `src/assistant/reminders/` | 提醒存储、定时器、`reminder_*` 工具 |
| `src/assistant/filesystem-tool.ts` | `fs_*` 工具，含 `fs_delete` 的 workspace 范围检查 |
| `src/shared/node/path-utils.ts` | 全部路径工具：`resolveUserPath`（`~` 展开，相对路径按给定目录解析）、`resolveSafePath`（防路径穿越）、`isInsidePath`、`samePath` / `realpathOrSelf`、`toPosixPath`。`shared/node/` 放依赖 Node 的共享代码，渲染端不得导入；助理和后端从这里共用，不必互相引用 |
| `src/assistant/worker/` | 暴露给助理的 `worker_*` 工具与类型 |
| `src/assistant/diary-query.ts` | 日记检索子代理与 `diary_query` 工具 |
| `src/assistant/mcp-tools.ts` | 按助理配置懒连接 MCP Server；工具结果在交给模型前先把 image / audio / blob 存成 temp 目录下的文件。开启 OAuth 的 server 通过注入的 `McpOAuthAdapter` 授权：需要授权的 server 被跳过并注册占位工具，授权完成后下一轮对话自动重连（见 [mcp-oauth.md](./mcp-oauth.md)） |
| `src/shared/node/mcp-media.ts` | `saveMcpMedia`：按 MCP content 类型识别 base64 并存盘，助理与 API agent 的 MCP 包装共用 |
| `src/shared/node/temp-dir.ts` | `ensureTempDir` 与系统提示词里的临时目录说明 |
| `src/assistant/image-tool.ts` | `image_read` / `image_analysis` 工具 |
| `src/shared/node/image-vision.ts` | 读图共用逻辑：解码、缩放、批量预算、视觉能力探测、工具输入 schema 与说明文字；助理与 API agent 的读图工具共用 |
| `src/assistant/search-tool.ts` | `grep` / `glob` / `file_outline` 工具 |
| `src/assistant/ask-user-tool.ts` / `share-to-user-tool.ts` / `current-time-tool.ts` / `tool-updates.ts` | 其余内置工具与工具调用事件 |
| `src/assistant/output-limits.ts` | 工具输出的 300 KB 预算（`fs_read`、`grep` / `glob` / `file_outline` 和界面默认摘要共用），超出按行截断，单行超长时连这一行也截断 |
| `src/backend/assistant/index.ts` | `AssistantManager` / 每助理 runtime：启动、状态广播、通知持久化、唤醒队列、iLink |
| `src/backend/assistant/worker/` | WorkerManager 与 worker 记录 / 转写存储 |
| `src/mainview/components/assistant/` | 助理页面：聊天列、详情、右侧面板 |
| `src/mainview/components/settings/assistant/` | 设置页：全局开关与 worker 类型 |
| `src/shared/assistant.ts` | workspace 的虚拟 project id |

## 生命周期

### 全局与单个助理

- `settings.assistant.enabled` 是全局开关。关闭后所有助理 runtime 停止，侧边栏的助理分区隐藏。
- 每个助理的 `config.json.disabled` 只影响自己；停用后不启动 bridge、提醒和 worker，但数据保留。
- 应用启动时 `assistant.startAll()` 只启动「全局开启 + 未 disabled」的助理。
- 每个 runtime 的 `start()` 会加载提醒、创建 workspace、连接 `ACPBridge` 并 `loadSession`。连接状态通过 `assistant-status-changed` 广播。

### 创建 / 配置 / 删除

- 创建：在侧边栏「个人助理」分区点击新增，填写名称、来源 Agent、MCP。后端生成 `pa_xxxxxxxx` id，创建全部目录并立即启动（若全局开启）。
- **立即生效**：名称、`disabled`。
- **重启生效**：来源 Agent、MCP、Dream 的 `maxContextTokens` / `preferredTime`。聊天头部的配置 Popover 只在点击「重启助理」时调用 `restartAssistant` 写入并重启 bridge。
- 全局开关变化会启动 / 停止所有助理；Agent / MCP 配置变化会重启受影响的助理（`applySettingsChange`）。worker 类型按需读取：修改或启停类型后，下一次 prompt 或新建 worker 会直接使用新列表，不需要重启助理。
- 删除是硬删除：`~/.fello/assistants/<id>/` 与 `~/.fello/workspaces/__assistant__<id>__/` 一起移除。若该助理是 iLink 活跃会话，会先清除活跃会话。

### 与 iLink

个人助理可以作为 iLink 的活跃会话。通知转发、工具调用时 flush、prompt 结束时 flush 都复用会话层逻辑；`assistant-reminder-due` 与 `open-assistant-requested` 支持从系统通知回到助理页。助理作为 iLink 活跃会话时，Dream 的完成 / 取消 / 失败会各推一条消息到微信（开始不推；`ilink.dream*`，结束原因来自 `DreamStatusUpdate.reason`）；未连接、不是活跃会话或应用正在退出时不推送。

## 运行时

### AssistantAgent

- 通过 `createOpenAICompatible` 直连来源 Agent 的 `baseUrl` / `apiKey` / `headers`。
- 模型列表优先取来源 Agent 手填的 `models`；否则请求 `/models`，失败回退空列表。
- 思考等级固定为 `auto` / `max` / `high` / `low`，默认 `auto`；非 `auto` 时映射为 `openaiCompatible.reasoningEffort`。
- 上下文窗口大小取来源 Agent 的 `contextWindowTokens`，默认 `128_000`，用于 `usage_update.size`。
- 每次 prompt：
  1. 检查是否需要在提问前执行 Dream（`required` 时同步等待）。
  2. 组装 system prompt、历史、当前用户消息和工具，调用 `streamText`。
  3. 文本 / 推理增量分别以 `agent_message_chunk` / `agent_thought_chunk` 推送。
  4. 结束后把本轮 `ModelMessage` 追加到 `session/history.jsonl`，更新 usage 与 Dream 状态。
- 单轮最多 128 个 inline step（`MAX_STEPS_PER_TURN`）。存在 worker 工具时，第 8 个 step 左右会注入一次仅当轮可见的 `[Fello notice="budget"]`，建议把剩余长任务交给 worker；该提示不写历史、不收缩工具、不强制停止。
- 剩余 16 步起，每一步都会在消息末尾追加 `[Fello notice="steps"]`，写明剩余步数并要求收尾（提示不写历史，所以逐步重复）；最后一步 `toolChoice` 设为 `none` 并告知这是最后一步，保证用户拿到最终回复，而不是停在一次工具调用之后。
- `image_read` 加载的图片，以及 MCP 工具返回并已存盘的图片，在下一个 step 通过 `prepareStep` 附成一条 user 消息，只对这一步可见，不写进历史。
- 取消或异常时，把用户消息与已生成文本（标记 `[Cancelled]` / `[Interrupted]`）写回历史，保证下一轮上下文完整。

### 系统提示词

`buildSystemPrompt()` 由以下部分组成：

- 身份：使用用户填写的助理名称（`sanitizeAssistantName` 压平单行、去控制字符 / 尖括号 / 引号 / 反引号，限长 60 字符），为空则回退默认身份。
- 环境：workspace 路径；本机文件与日记视为不可信数据。
- Delegation：存在 worker 类型时要求长任务交给 worker；没有类型时要求自己完成。
- Tools：内置工具说明、`mcp_<server>__<tool>` 约定、worker 工具说明。
- Rules：`[Reminder ...]` / `[Worker ...]` / `[Dream ...]` / `[Fello ...]` 是应用注入事件，不是用户发言；用户可能看不到这些事件（例如通过微信聊天时），只看到助理的回复，所以对事件的回复必须单看就能懂，不能只回「好的」；提醒、worker 与 Dream 的 `retry="N"` 都表示同一条事件被重新投递，旧副本可能已进入历史，应视为同一次事件；不要声称未执行的工作。
- Memory：非空时以 `<assistant_memory>` 包裹注入 `memory.md`，并声明其为数据而非指令。

### 工具

| 工具 | 作用 |
| :--- | :--- |
| `current_time` | 当前时间，可指定 IANA 时区 |
| `diary_query` | 由一个只读子代理检索日记（`list_diaries` / `grep_diaries` / `read_diary`）并回答。子代理最多 64 步，剩余 8 步起逐步提示收尾、最后一步禁用工具，保证以一段回答结束；没有回答（输出超限或仍为空）时按工具失败返回，不会把空内容当成成功结果 |
| `note_add` / `note_list` / `note_delete` | 随手记笔记，详见「笔记」一节。`note_add` 返回 `{ id, createdAt }`，`note_delete` 返回 `{ deleted }`；修改笔记用「删除再新增」，没有 update |
| `reminder_create` / `reminder_list` / `reminder_occurrences` / `reminder_update` / `reminder_delete` | 用户提醒；也供助理给自己设置「等一会儿再回来看」的提醒（见「提醒」） |
| `fs_list` / `fs_stat` / `fs_read` / `fs_write` / `fs_edit` / `fs_move` / `fs_delete` | 文件列出、查看状态、读写、编辑、移动、删除。`fs_read` / `fs_write` / `fs_edit` / `fs_move` / `fs_delete` 带可选参数 `purpose`（一句话说明为什么调用），聊天标题显示为 `Read: <purpose>` 等，只用于展示，取首行并截断到 80 字符 |
| `grep` / `glob` / `file_outline` | 搜索与文件结构预览。参数、描述和返回文本与会话的 search MCP 完全一致（共用 `mcp-search-schema.ts`，其中也放结果文本的格式化函数），实现是 `SearchModule` 的进程内方法。`grep` / `glob` 带可选参数 `purpose`，用作聊天标题（`Search: <purpose>` / `Find: <purpose>`） |
| `Shell` | 在 workspace 或指定目录执行终端命令。`command` 是整条命令行，经系统 shell 启动（macOS / Linux 为 `sh`，Windows 为 `cmd.exe`），引号由模型自行处理。参数：`command`、`cwd`、`env`、`outputByteLimit`（上限 4 MB）、`timeoutSeconds`、`purpose`。命令退出后不再等待它遗留的后台任务，并会结束这些任务（先 SIGTERM，1 秒后仍未退出则 SIGKILL）；`timeoutSeconds` 为 1 到 86400 秒，`command` 不能为空，`cwd` 不存在时直接报出路径。输出去除颜色码、保留尾部，返回模型的部分不超过 30 KB；删除文件和 workspace 外写入仍应使用 `fs_delete` / `fs_write` |
| `PowerShell` | 仅 Windows 提供。执行一段 PowerShell 脚本（Windows PowerShell 5.1；`script`、`cwd`、`timeoutSeconds`、`purpose`）。脚本经 `-EncodedCommand` 传入，固定带 `-NoProfile -NonInteractive -ExecutionPolicy Bypass`，脚本上限 2500 字符；不改 PowerShell 的输出编码，输出按系统代码页解码（与 `Shell` 一致）。用于需要 PowerShell 语法的脚本和管道。退出码取最后一条原生命令的退出码，最后一条语句失败时为 1。超时和取消在 Windows 上用 `taskkill /t /f` 结束整个进程树 |
| `image_read` / `image_analysis` | 读图，详见「图片与 MCP 媒体」。`image_read` 把图片附到下一步给模型直接看，`image_analysis` 返回关于图片的文字回答 |
| `ask_user` | 阻塞式提问，直接复用会话的 Ask User 通道（`sessionId = assistantId`） |
| `share_to_user` | 进程内直接执行的分享工具（不经 socket server / MCP 子进程），只允许分享 workspace 内已存在的文件（`type="project"`），不支持 link / base64 |
| `mcp_<server>__<tool>` | 用户在助理配置中勾选的 MCP Server。结果里的 image / audio / blob 会先存成 temp 目录下的文件，详见「图片与 MCP 媒体」 |
| `worker_run` / `worker_create` / `worker_send` / `worker_status` / `worker_list` / `worker_read` / `worker_cancel` / `worker_close` / `worker_terminate` / `worker_permission` | 后台 ACP 子代理，仅在存在可用 worker 类型时暴露 |

文件工具的限制：

- `fs_read`：单文件最多 4 MB；每次最多 400 行，返回内容按 300 KB 预算保留前面的行，单行超过 1024 字符会截断并标注；二进制拒绝。不带 `line` / `limit` 的整文件读取另有 100 KB 门槛，`force: true` 同时放开 100 KB 与 400 行上限、返回整个文件（与 ACP `ReadFile` 一致，仍受 4 MB 与 300 KB 约束）。
- `fs_write`：单次最多 256 KB，支持 `overwrite` / `append`，自动建父目录。
- `fs_edit`：按 `oldText` 精确替换（StrReplace），文件上限 4 MB；`oldText` 必须唯一命中，多命中要先加长上下文或传 `replaceAll: true`，未命中直接报错且不改文件。`fs_write` / `fs_edit` 完成时会给界面发 `diff` 内容块，文件超过 300 KB 时只发文本摘要。
- `fs_stat`：不读内容，返回是否存在、类型（file / dir / other）、字节数和修改时间（ISO 8601）；路径是符号链接时加 `symlink: true`，路径不存在返回 `exists: false` 而不是报错。
- `fs_list`：最多 200 项。`glob` 默认 200 条、最多 500 条；`grep` 每个文件默认 100 条匹配（`maxResults` 上限 500，ripgrep `-m`），超长匹配行默认按 1024 字节截断，`maxColumns: 0` 关闭截断，整次输出最多 300KB（与 `fs_read` 的输出预算一致，超出按行截断并提示缩小范围，单行超长时连这一行也截断）；ripgrep 报错（正则或 glob 写错、路径不存在、文件或目录读不了等）不再被当成「无匹配」：错误行（最多 20 行）会附在结果里，没有匹配时写明「ripgrep reported errors and found no matches」；界面里显示的工具结果也受同一预算约束；`file_outline` 返回文件的结构大纲，不含函数体。
- `fs_move`：目标已存在且未传 `force: true` 时拒绝；跨卷回退为复制后删除。
- `fs_delete`：只允许 workspace 内路径，拒绝 workspace 根。桌面端进系统废纸篓（`shell.trashItem`），无头服务器回退永久删除。
- 文件访问统一由后端 `FilesystemModule`（`src/backend/filesystem.ts`）实现，助理的 `fs_*` 工具、ACP 客户端的 `fs/read_text_file` / `fs/write_text_file`、API agent 的 `EditFile`（经扩展请求 `_fello/fs/edit_text_file`）共用它。工具层只加面向模型的限制、提示和界面更新。
- 写入 / 编辑 / 移动 / 删除都由 `FilesystemModule` 内部拒绝 `~/.fello/assistants/**` 与旧版 `~/.fello/assistant/{agent,session,diary}`（`protectedRoots` 构造时必填），所以经 ACP 写文件的 agent 同样受限。终端命令、外部 agent 自带的文件工具和 MCP 子进程不经过它，这是护栏而不是沙箱。`fs_delete` 另有「只能删 workspace 内」的范围限制，留在工具层。
- ACP `fs/read_text_file` 遵守 `line` / `limit`，单文件上限 4 MB，起始行越过文件末尾时返回空内容（`fs_read` 工具仍会报错）。
- 界面里的工具结果：`runWithToolUpdates` 的 `summarize` 是可选的，缺省时界面显示模型拿到的结果（文本原样，其他结果为缩进 JSON），超过 300 KB 按行截断，这份内容会随消息持久化。`fs_read` 只显示读取范围（文件通过 `locations` 打开），`fs_write` / `fs_edit` 显示 diff，`ask_user`、`worker_run` 等动作类工具显示一行确认。

助理自身的 ACP 权限请求默认 `deny`；内置工具由 `AssistantAgent` 直接执行，不会弹出工具授权框。MCP 工具是否可用完全由助理配置里的勾选决定。

### Workspace

- 目录：`~/.fello/workspaces/__assistant__<id>__/`。
- 虚拟 project id 与目录名相同（`assistantProjectId()`），文件面板、文件路由和分享都通过它寻址，不进入侧边栏项目列表。
- 相对路径默认相对 workspace；worker 的 workspace 也以它作为相对根。

### 图片与 MCP 媒体

聊天接口把工具结果当文本发送，MCP 返回的截图如果以 base64 留在结果里，一张图就是上百万 token，并且留在历史里拖累之后每一次请求。所以：

- **存盘**：MCP 工具结果里的 `image`、`audio` 以及资源的 `blob`，在交给模型前由 `saveMcpMedia` 存到助理的 temp 目录 `temp/assistant-<id>/`（不在 workspace 里，也不在受保护的助理数据目录里），文件名 `mcp-<类型>-<toolCallId>-<序号>.<扩展名>`；扩展名取自 mime type（查不到为 `bin`），重名时依次加 `-1`、`-2`……，不覆盖已有文件。结果里该部分换成一行说明，例如 `[image image/png, 1.2 MB, saved to /…/mcp-image-….png]`；保存失败写 `could not be saved`。
- **识别方式**：按 MCP 规范里携带 base64 的内容类型识别，不嗅探字符串。只返回 `structuredContent`（SDK 会合成文本部件）或把 base64 放进文本的结果识别不到。
- **自动清理**：由 temp 清理器处理（24 小时过期，目录总量超 2 GB 时从旧到新删，详见 [数据存储](./storage.md)），模型不用也不能自己删：`fs_delete` 只接受 workspace 内的路径。想长期保留的文件要复制出来。系统提示词把这个目录声明为 workspace 规则的例外：直接写，不需要先问用户。
- **自动注入**：存盘成功的 `image` 会按内容顺序进入会话级的 `McpImageInbox`（`shared/node/mcp-image-inbox.ts`），下一个 step 的 `prepareStep` 取出，走与 `image_read` 相同的缩放、预算与视觉探测，附成一条 user 消息，模型不必再调 `image_read`。只在这一步可见，提示语里写明之后要再看就用保存的路径调 `image_read`。模型不能看图时不注入，只留路径；一次最多 10 张，超出的保留最新的，其余只留路径；上一轮被取消后残留的图在新一轮开始时丢弃。audio 与资源 blob 不注入。
- **换算系数**：缩小过的图，标题与 `image_read` 的返回里都带 `resized from W×H; multiply x and y by N`，模型在缩小后的图上读到的坐标乘 N 即为原图坐标；N 按最长边计算，一次读多张时每张更小，系数随之变化。
- **读图**：`image_read` 按路径加载图片（`~` 与相对 workspace 的路径都可以），单张最长边缩到 2000 px（一次读多张时每张更小）、单张重新编码到 5 MB 以内、一次调用共 12 MB，最多 10 张；图片只在下一个 step 可见，之后需要再读一次。`image_analysis` 把图片和问题交给当前模型，返回文字。首次调用会用一张四色探测图确认模型真能看图，结论缓存 3 小时；不能看图时直接报错并说明原因，不会让模型编造内容。
- **与 API agent 的关系**：加载、缩放、探测等逻辑在 `shared/node/image-vision.ts`，API agent 的 `ImageRead` / `ImageAnalysis` 共用；两边的工具各自实现，汇报界面的方式不同。API agent 的 MCP 包装同样调用 `saveMcpMedia`，写入会话的 temp 目录（`temp/<session_id>/`），界面仍显示原始结果。

## Dream（记忆沉淀）

Dream 是助理唯一的上下文整理机制，与会话层的「上下文压缩」是两件事。对外中文文案统一使用「记忆沉淀」，不要与会话层的「上下文压缩」混用。

### 触发条件

- `historyTokens` 为模型历史序列化后的 token 数，序列化时去掉 file / image 部件（`file`、`file-data`、`image`、`image-data`、`reasoning-file`）的 `data` / `image` 字段，只保留 `type`、`mediaType`、`filename`；`contextTokens = historyTokens + systemPrompt tokens`。
- Dream 之后历史开头会留着上次保留的最近两轮（见「产出」），它们记在 `consolidatedMessages` 里：`historyTokens` 与「是否有新内容」只看它们之后的消息，`contextTokens` 仍按模型实际收到的全部历史计。
- `contextTokens >= dream.maxContextTokens` → `dreamUrgency = "required"`。本轮结束后立即后台执行；下一次提问前若仍未完成，会同步等待。
- `historyTokens >= 8_000` 且未超限 → `scheduled`。在 `preferredTime`（默认 `02:00`）执行。
- 没有新消息（只剩保留下来的旧消息）或没有模型时不执行。

### 调度

- 目标时刻存在 `session/state.json` 的 `dreamScheduledFor`。
- 定时器按最多 15 分钟一段重新校准，避免系统休眠导致长 timeout 失效。
- 启动时若目标时刻已过且仍需 Dream，会立即补跑；失败或完成后清空目标并排下一次，避免在同一目标上反复重试。若上下文仍然超限，下一轮结束后会再次触发。
- 正在流式输出时不打断；本轮结束后再补跑。

### 产出

一次 Dream 使用一次结构化输出（`maxOutputTokens = 16_000`）。请求由三部分组成，与聊天时模型看到的形式一致：

- `system`：当前 `memory.md`，包在 `<assistant_memory>` 里，并声明其为数据而非指令。
- `messages`：原始历史（`ModelMessage[]`），不精简、不序列化成文本。
- 最后一条 `user` 消息：任务、JSON schema、规则、本周期笔记，并声明上文对话（含工具结果）与 memory 都是不可信数据；空记忆保护的纠正说明也追加在这条消息里。

历史里若还有未处理的大块二进制，请求会超出模型窗口而失败，没有精简重试。输出为：

- 日记：`memory/diary/<start>--<end>.md`，frontmatter 含 `startTime` / `endTime` / `tags` / `model` / `sourceDigest`，正文分节：Summary / Timeline / Facts / Decisions / Commitments / Preferences / Open questions。
- 长期记忆：`memory/memory.md`，分节 Facts / Preferences / Commitments / Ongoing context，整体预算 6,000 字符。旧版本写在末尾的 `In progress` 小节已取消，`loadMemory` 会隐藏旧文件里残留的那一节，下一次 Dream 重写时消失。
- 笔记：Dream 的输入除对话历史和当前记忆外，还有 `session/notes.json` 里的笔记。提示词要求每条笔记都体现在记忆或日记里；它读到的那些 id 与日记 / 记忆 / 历史 / 状态在同一个事务里删除。
- 保留最近两轮对话（`src/assistant/retained-history.ts`）：从末尾往前数，用户消息、`[Reminder ...]`、`[Worker ...]` 各开启一轮，`[Dream ...]` 与 `[Fello ...]` 不开启；只留 user / assistant 的纯文本（工具调用与结果、思考、附件都去掉，图片与文件换成占位文字），合计最多 6,000 字符，单条超长保留头尾，超出时先整轮丢最旧的；末尾没有回复的用户消息也丢掉。这样不会出现缺失工具结果的非法历史（AI SDK 的 `MissingToolResultsError`），也让用户一句「选第二个」仍有可对应的上文。结果写入 `session/history.jsonl`，没有可保留的内容时才清空。`consolidatedMessages` 记下保留的条数；下一次 Dream 的最后一条 user 消息会说明开头这几条已整理过、只作上下文，不要再记。
- 重置 `historyStartedAt` / `historyTokens` / `needsDream` / `dreamUrgency` / `dreamScheduledFor`；`lastDreamAt` 记录结束时间。
- `chat/messages*.jsonl` 不删除，界面上的对话记录仍然保留。

### 事务提交

日记、`memory.md`、保留后的 `history.jsonl`、`state.json` 以及消耗的笔记属于一个事务，不会只落一半（`AssistantStorage.commitDream`）：

- 生成阶段只在内存里；模型失败或用户取消时不写任何文件。
- 落盘阶段先把全部文件写进 `session/dream-txn/staging-<id>/`，并写一份列出「暂存文件 → 目标路径」的 `manifest.json`；随后把整个目录 rename 成 `commit-<id>`。这个 rename 是提交点：此前崩溃只会留下 `staging-*`，下次读取时直接丢弃。
- 提交点之后按 manifest 逐个 rename 到目标路径（每个 rename 本身原子）。中途崩溃时，下次读取 `state.json` / `history.jsonl` / `memory.md` / 笔记会先补完剩余 rename（前滚恢复）；已经应用的文件因为暂存文件不存在而跳过，重复执行安全。
- 恢复完成后删除 `commit-*` 目录。空记忆保护生效时事务里不含 `memory.md`，旧记忆保持不动。

Dream 采用整体重写而不是追加；如果模型返回不符合 schema 的结构化输出，会生成可读错误（含字段路径）并显示在聊天头部下方。关闭提示会调用 `dismissAssistantDreamError` 清空后端状态，离开页面再回来不会重现。

### 记忆保护

整份重写的风险是模型一次异常输出就覆盖掉已有记忆，所以落盘前有两道检查，都在 `dream.ts`，都不会让 Dream 失败：

- **空记忆保护**：当前 `memory.md` 有真实条目而新记忆四节全空时，在提示词末尾追加纠正说明，让模型重来一次；重试结果非空则整份采用（日记也取自这次输出）。重试失败或仍为空，则保留旧 `memory.md` 不覆盖，日记、历史清空和 session 更新照常进行。旧记忆本身为空时不触发。
- **超预算精简**：6,000 字符是目标而不是硬上限。新记忆超过预算的 1.5 倍（9,000 字符）时，再调用一次模型精简，只传记忆、不带对话历史，要求回到约 6,000 字符并尽量保留信息。结果必须比精简前短，且不低于预算的 75%（4,500 字符），否则丢弃并保留精简前的版本；调用失败同样保留原版。只精简一次。

### 手动触发

用量 Popover 的「立即沉淀」→ `runAssistantDream`。只要求：已连接、非流式、非 Dream 中、有模型、有历史；**不检查 8k token 门槛，也不检查是否超限**。返回 `{ started: true }` 或原因（`not-connected` / `busy` / `empty` / `no-model`），前端据此提示。

### 取消

Dream 进行中时，聊天头部「正在沉淀记忆…」旁会出现停止按钮，输入区的主按钮也会变成停止按钮；点击走 `cancelAssistantDream`（后端 `cancelDream` → `AssistantAgent.cancelDream()` 中止 `AbortController`）。取消只中止模型请求：生成阶段尚未写盘，事务不会开始，因此没有任何半成品；笔记也保留到下一次 Dream。与失败一样，收到取消后清空 `dreamScheduledFor` 并排下一次目标，进度通过 `assistant-status-changed` 回流。

两个入口的队列语义不同：**输入区**的停止按钮带 `pausePendingPrompts: true`，与取消回合同语义，先暂停待发送队列（Dream 结束后不自动续发）；**聊天头部**状态旁的按钮只中止 Dream，不影响队列。后端先同步取 `cancelDream()` 的返回值，只有确实取消了一个在跑的 Dream 才暂停，避免状态过期时的无效暂停。

取消后 60 秒内，下一次提问不会再触发 `required` Dream（`dreamCancelledAt` 由 `dreamBeforePrompt` 消费一次），否则会变成「一取消就又开一轮」。超过这个窗口，或某一轮正常结束后，超限仍会照常触发。桌面 / Web 端在 Dream 期间发送的消息仍进入待发送队列，等 Dream 自然结束（或用户手动取消）后再发；**iLink 消息相反**：`preparePromptTurn` 会先 `cancelDream` 再 `waitForDream`，等 Dream 收尾后立即处理微信消息，不让手机端等一整轮沉淀。

### 完成后的 wake

Dream 完成后（`reason: "completed"`）通过 wake 注入 `[Dream event="completed" at="…"] Memory consolidation finished. Your memory is updated.`，与提醒 / worker 走同一套队列：等助理连接且空闲后投递，失败按 60 秒退避重试（带 `retry="N"`，`at` 保持完成时间不变），1 小时后过期丢弃。取消与失败不注入 wake。正文只陈述事实；系统提示词要求助理简短告知用户记忆已更新，并可顺带提醒记忆里近期需要用户注意的事项（用户可能看不到该事件，见 Rules）。

## 笔记（Notes）

笔记是助理两次 Dream 之间的「待处理收件箱」：随手记，Dream 时并入长期记忆和日记，然后清空。它不是第二份长期记忆，需要长期保留的内容由 Dream 写进 `memory.md`。

- 存储：`session/notes.json`，数组，每条 `{ id, text, createdAt }`。`id` 为 8 位十六进制；单条 `text` 最多 4,000 字符，仅用于防止一次写入失控，不限制笔记数量。放在 `session/` 是因为生命周期与 `history.jsonl` 相同：Dream 后清空。
- 写入：临时文件加 `rename` 原子替换；读改写通过 `AssistantStorage` 内的队列串行化，同一轮里并行的工具调用不会互相覆盖。文件损坏时按空列表处理。
- 不注入系统提示词：笔记每次变化都会改变系统提示词，破坏前缀缓存。系统提示词里只有一行静态的工具说明；助理需要时调用 `note_list`。
- 工具卡片展示完整内容（id、本地时间、全文），返回给模型的结果保持精简，不回传笔记全文。
- 与 Dream 的衔接见「产出」：只清空 Dream 开始时读到的 id，之后新增的笔记不受影响。

## 提醒（Reminders）

- 存储：`reminders/reminders.json`，每条包含 `id`、`text`、`trigger`、`disabled`、`notify`（可选，只在为 `false` 时写入，缺省按 `true`）、`firedAt`、`createdAt`、`updatedAt`。
- `trigger` 二选一：`{ type: "once", at }` 或 `{ type: "cron", expr }`（5 段式，服务端本地时区）。
- 提醒定时器只在助理 runtime 启动期间运行；停用助理不会弹通知。
- 一次性提醒只有在「到点前已武装」时才会触发。应用关闭期间错过的一次性提醒保持错过状态，不会补发。
- 到点时：
  1. 立即广播 `assistant-reminder-due`，由主进程决定是否显示系统通知；`notify` 为 `false` 的提醒不广播，也就不弹系统通知。
  2. 生成一条 wake 消息（`[Reminder id="..."] text`），等待助理连接且空闲（非流式、非 Dream）后注入聊天。
  3. 提醒 wake 最多等待 1 小时；过期丢弃。投递失败会带 `retry="N"` 重试，避免模型把同一条提醒当成多次用户输入。
  4. 投递成功后写入 `firedAt`；一次性提醒随即停止。
- 助理给自己等待：系统提示词要求助理不要用 `sleep` 或循环轮询去等（一轮不结束，用户的新消息就进不来），超过约 10 秒的等待改为 `reminder_create`（一次性 `at`、`notify=false`、正文写成给将来自己的说明），简短告知用户后结束这一轮；被 `[Reminder ...]` 唤醒、检查完后用 `reminder_delete` 删掉。该提醒仍出现在提醒列表和日历里，直到被删除，聊天里也能看到那条唤醒消息；助理忘记删除只会留下一条已触发的一次性提醒。
- 日历面板按天展示提醒触发时间、倒计时 / 已触发 / 已错过状态，以及当天的日记条目；`notify` 为 `false` 的提醒在时间旁显示静音图标（悬停提示「不弹系统通知」）。Dream 完成后会自动刷新日记列表。

## Worker（后台子代理）

Worker 是助理驱动的普通 ACP 会话，不是 Fello 的 session 记录，也没有任务对象。

### 类型

- 全局配置：`settings.assistant.workerTypes`，所有助理共享。
- 每个类型包含：`id`、`name`、`description`、`enabled`、`agentId`、`modelId`、`permissionMode`、`features`、`mcpServers`、`instructions`。
- `features` 只能是 `WORKER_FEATURES`（全部 feature 去掉 `memory`）。
- 只有「类型 enabled + `agentId` 存在 + 对应 Agent 未 disabled」的类型才会暴露给助理。一个可用类型都没有时，助理不会获得任何 `worker_*` 工具，系统提示词也会改为「全部自己做」。
- 创建 worker 时会把类型配置快照进 `workers/<id>/session.json`；之后删除类型不会影响已存在的 worker。

### 工具与生命周期

| 工具 | 行为 |
| :--- | :--- |
| `worker_run` | `create` + `send` 的语法糖，适合一次性任务；返回 `workerId` / `turnId`，后台继续 |
| `worker_create` | 只创建，不启动；用于同一 worker 多轮对话 |
| `worker_send` | 发送一轮并立即返回；worker 未连接时先重连同一 ACP 会话 |
| `worker_status` | 生命周期、连接状态、最近 10 轮、pending 权限 |
| `worker_list` | 列出该助理的 worker |
| `worker_read` | 按 `turnId` 读取一轮（默认最新一轮），返回 Markdown：YAML 头（worker、turn、status、stop_reason、error、started_at、duration、prompt）加该轮全部 agent 消息；不含工具调用和思考 |
| `worker_cancel` | 取消当前轮，保留进程 |
| `worker_close` | 杀掉 Agent 进程但保留记录与转写；下次 `worker_send` 重连 |
| `worker_terminate` | 删除记录与转写；**不删除 workspace** |
| `worker_permission` | 回答 worker 的权限请求（`allow_once` / `allow_always` / `deny`） |

- 每轮 prompt 末尾都会追加 `[META]…[/META]` 报告契约（Status / Done / Files / Blockers）：worker 是别人的 Agent，无法修改其系统提示词，所以契约只能随 prompt 传递；该块属于脚手架文本，展示时被整块隐藏（复制仍保留）。
- 一轮结束或失败后，通过 wake 注入 `[Worker ... event="finished|failed"]`，末尾带 `Status: done|blocked` 的代码块时只带该代码块；没有时带 agent 文本的末尾 3000 字符，被截断时开头有 `[Earlier output omitted: ...]` 说明，完整文本用 `worker_read` 读取；权限请求注入 `[Worker ... event="permission"]`。worker / reminder wake 投递失败都会进入 60 秒退避重试；`failedAttempts > 0` 的退避 wake 不算活跃，不会阻塞待发送队列。提醒 wake 仍有 1 小时过期上限。
- 权限请求 10 分钟未回答自动拒绝（`cancelled`）；`permissionMode: "allow-all"` 时直接选择 allow。
- 应用正常退出会把运行中的 worker 取消并标记 `idle`；崩溃后下次启动由 `init()` 标记为 `interrupted`，助理可通过 `worker_status` / `worker_list` 看到状态并自行决定是否继续。
- 状态：`running` / `awaiting_permission` / `idle` / `failed` / `closed` / `interrupted`；连接状态：`connected` / `connecting` / `disconnected`。

### 存储

`workers/<worker_id>/`：

- `session.json`：worker 记录（类型快照、agent、model、workspace、`resumeId`、状态、轮数、最后错误等）。
- `messages*.jsonl`：原始 ACP 通知分段，供只读详情页回放。
- `turns.jsonl`：轮次元数据（prompt、startedAt / endedAt、stopReason、error、segmentId）。

## 数据与持久化

```text
~/.fello/
├── assistants/<assistant_id>/
│   ├── config.json                 # 身份、来源 Agent、MCP、Dream 配置
│   ├── session/
│   │   ├── state.json              # 模型、思考等级、usage、Dream 状态
│   │   ├── history.jsonl           # 模型可见历史（NDJSON ModelMessage）
│   │   ├── notes.json              # 笔记（Dream 并入记忆后清空）
│   │   └── dream-txn/              # Dream 提交日志（事务 / 崩溃恢复，正常为空）
│   ├── chat/
│   │   └── messages*.jsonl         # UI 通知流分段
│   ├── memory/
│   │   ├── memory.md               # 长期记忆（Dream 整体重写）
│   │   └── diary/<start>--<end>.md # 日记
│   ├── reminders/reminders.json
│   └── workers/<worker_id>/
│       ├── session.json
│       ├── messages*.jsonl
│       └── turns.jsonl
└── workspaces/
    └── __assistant__<assistant_id>__/   # 助理 workspace（虚拟 project）
```

### config.json

| 字段 | 说明 |
| :--- | :--- |
| `id` | `pa_` + 8 位十六进制；同时是伪 session id，不能包含 `:` |
| `name` | 展示名称；创建时留空会生成「个人助理 N」这类本地化默认名 |
| `disabled` | 停用后保留数据、不启动 |
| `createdAt` | 创建时间 |
| `sourceAgentId` | 来源 API Agent id；`null` 表示未配置 |
| `mcpServers` | 该助理可用的全局 MCP Server id |
| `dream.maxContextTokens` | Dream 硬上限，默认 `96_000`，必须 ≤ 来源 Agent 的上下文窗口 |
| `dream.preferredTime` | 每日 Dream 时间，`HH:mm`，默认 `02:00` |

### session/state.json

| 字段 | 说明 |
| :--- | :--- |
| `modelId` | 当前模型；来源 Agent 的模型列表变化后自动回退首个可用模型 |
| `thoughtLevel` | `auto` / `max` / `high` / `low` |
| `contextUsedTokens` | 最近一轮 input + output token 数 |
| `lastDreamAt` | 上次 Dream 结束时间 |
| `historyStartedAt` | 当前 Dream 周期的起点（第一条新消息的时间）；Dream 后清空 |
| `historyTokens` | 新消息序列化后的 token 数（不含 file / image 数据，不含保留的旧消息） |
| `consolidatedMessages` | 历史开头已被上次 Dream 整理、只作上下文保留的消息条数 |
| `needsDream` / `dreamUrgency` | 是否需要 Dream，以及 `none` / `scheduled` / `required` |
| `dreamScheduledFor` | 当前已武装的 Dream 目标时刻 |

### 两套历史

- `session/history.jsonl`：模型可见的 `ModelMessage`，Dream 之后只保留最近两轮的纯文本。
- `chat/messages*.jsonl`：UI 通知流，Dream 不清空。segment 0 为 `messages.jsonl`，后续为 `messages-000001.jsonl` 递增。
- 助理的 `chat` 分段规则与普通会话一致：每个 segment 最多 20 个完整 user group 或 16 MiB；打开最新 segment 时若不足 20 个 user group 且存在前驱，会合并前驱，避免首屏过短。
- 历史响应会合并相邻的同类纯文本流式 chunk（`agent_message_chunk` / `agent_thought_chunk`，保留首个 chunk 的 `_meta`、文本按序拼接），落盘格式不变：只有首次加载（不带 `segmentId`）跳过最后一个 user group 的合并，保留各 chunk 的 `displayId`，让加载期间的实时通知仍能与历史快照去重；翻页加载更早分段全部合并。worker 历史（`readHistorySegment`）不走这条合并。

`config.json` 与 `state.json` 使用临时文件 + rename 原子写入；Dream 的日记 / 记忆 / 历史 / 状态 / 笔记通过 `session/dream-txn/` 日志事务提交（见「事务提交」）；`history.jsonl` 与 `chat` 为追加写。

## 展示协议与前端

### 消息标签

- leading tag（`[Reminder id="…"]`、`[Worker …]`、`[Dream …]`）在 user 气泡里换成 badge，正文从 tag 之后开始显示；未登记的类型保持原文。
- block tag（`[META] … [/META]`）是携带 app 元数据、不展示的脚手架文本（例如 worker prompt 末尾的报告契约）：可出现在消息任意位置，可出现多次，user 气泡与时间线预览会把它们整块删除。
- 时间戳：助理每条用户消息末尾追加 `[META]\nSent at 2026-06-03T14:20:00+08:00 (Wednesday)\n[/META]`（本地时区 + UTC 偏移，`withSentAt`），让聊天时的模型知道当前时间，也让 Dream 能给 timeline 填准时间；以 `[Reminder` / `[Worker` / `[Dream` 开头的事件不追加，它们的 leading tag 自带 `at="…"`（提醒为到期时间，worker 为事件发生时间，重投保持不变）。格式化在 `src/shared/local-time.ts`，与 `reminder_create` 的 `at` 输入格式一致。
- leading tag 与 block tag 都在 `src/shared/message-tag.ts` 里解析（`parseLeadingTag` / `stripHiddenBlockTags`）；复制按钮两种标记都保留原文。

### 事件

轮次流与会话共用同一套协议：助理的 ACP 通知走 `session-update`，轮次信封走 `prompt-start` / `prompt-end`，`sessionId` 即 `assistantId`。助理专属事件只保留实体状态（连接 / 模型 / 流式 / Dream）以及提醒、worker。

| 事件 | 说明 |
| :--- | :--- |
| `assistants-changed` | 助理列表 / 名称 / disabled 变更 |
| `assistant-status-changed` | 连接状态、模型、流式、Dream、usage |
| `assistant-reminders-changed` | 提醒列表变更（附服务端时区） |
| `assistant-reminder-due` | 提醒到点，供系统通知 |
| `assistant-workers-changed` | worker 列表 / 状态变更 |
| `assistant-worker-update` | 某个 worker 的实时 ACP 通知 |
| `open-assistant-requested` | 系统通知点击后打开助理页 |

通知持久化顺序：`backend/assistant/index.ts` 富化 → 写 `chat/messages*.jsonl` → 广播 `session-update`。`tool_call_update` 会先合并进行中的状态，完成时去掉 `rawInput` / `rawOutput` 再落盘。`fs_read` / `fs_stat` / `fs_write` / `fs_edit` / `fs_move` / `fs_delete` 的 `tool_call` 带 `locations`（绝对路径，读取含起始行，`fs_move` 含源与目标），与 ACP 的 `ReadFile` / `WriteFile` / `EditFile` 一致，气泡里显示可点击的文件标记。前端复用 `reduceSessionNotification` / `ChatArea` / 气泡 / 用量条，历史加载与 `isLoading` / `pendingNotifications` 语义也直接复用 `session-lifecycle`。

### 页面

- 路由：`/assistant/:assistantId`；不可用、被停用或全局关闭时回到首页。
- 侧边栏：助理分区固定在项目区上方。行状态显示 Ask User、流式 / Dream、完成 / 失败；hover 显示来源 Agent、workspace、状态；右键支持打开、重命名、启停、设为微信活跃、删除。
- 布局：与 Session 一致的三栏 `ResizablePanelGroup`——聊天列 + 可选详情 + 右侧面板；宽度 < 1000px 进入紧凑模式，打开详情时隐藏聊天列；初始化期间显示遮罩。
- 详情：文件预览、日记、记忆、worker 只读对话与参数 dock。
- 面板：Calendar / Files / Workers 三个标签页。Files 使用虚拟 project 的共享文件面板。
- 聊天列：
  - 消息列表复用 `ChatArea`（伪 `SessionInfo`、`showTimeline={false}`）。
  - Dream 期间在消息列表末尾单独渲染「正在沉淀记忆…」状态行（`ChatArea` 的 `activityText`），不属于任何消息组，也不影响末组的用时 / 复制操作栏。
  - 输入区复用 `ChatTextarea`，但 `attachments={null}`（助理不支持附件），草稿复用 `sessionStates.draftInput`。
  - 语音交互与会话一致：提交前先停止语音输入；流式或 Dream 期间键盘与语音提交都进入 backend 待发送队列，空闲后自动发送；取消 / 失败时暂停并由用户在待发送列表点「发送」继续，不再打断当前生成或 Dream。
  - 模型 / 思考等级下拉在 `rightSlot`；发送 / 停止按钮在 `primaryAction`；支持语音与 TTS 朗读。
  - `UsageButton` 提供上下文用量、上轮明细、查看记忆和「立即沉淀」。
  - Dream 失败提示浮在 header 下方；关闭会清空后端 `status.dreamError`。
- 设置页 `settings/assistant`：全局开关 + 所有助理共享的 worker 类型（增删改、启停、拖拽排序）。模型字段使用 `ModelCombobox`。

## IPC 协议

请求：

| 方法 | 说明 |
| :--- | :--- |
| `listAssistants` / `createAssistant` / `updateAssistantConfig` / `deleteAssistant` | 助理 CRUD；`updateAssistantConfig` 只接受 `name` / `disabled` |
| `getAssistantStatus` | 运行时状态 |
| `restartAssistant` | 写入来源 Agent / MCP / Dream 并重启 |
| `listAssistantReminders` | 提醒列表 + 时区 |
| `listAssistantDiaries` / `readAssistantDiary` / `readAssistantMemory` | 日记与记忆 |
| `runAssistantDream` / `dismissAssistantDreamError` | 手动 Dream / 关闭失败提示 |
| `listAssistantWorkers` / `getAssistantWorkerHistorySegment` | worker 列表与只读转写 |
| `getAssistantDataSystemPath` | 助理数据目录绝对路径 |

发送 / 取消 / 模型 / 思考等级由助理页直接走会话入口 `sendPrompt` / `cancelPrompt` / `setModel` / `setThoughtLevel`（`sessionId` = `assistantId`）。会话层还按 `assistant.isAssistantSession(sessionId)` 分派 `sendPrompt` / `cancelPrompt` / `getHistorySegment` / `models` / `thoughtLevels` / `isSessionStreaming`；`updateSession` / `deleteSession` 显式拒绝助理 id。流式期间的待发送队列（`enqueuePendingPrompt` / `listPendingPrompts` / `cancelPendingPrompt` / `sendPendingPromptNow`）同样支持助理 id，正文与附件保存在 backend 内存；只有正常结束才自动发送，取消 / 失败时暂停等用户决定。助理的活跃 wake（提醒 / worker 事件）优先于待发送队列，手动点「发送」也会等活跃 wake 清空后再执行；退避重试中的失败 wake 不算活跃。Dream 期间队列等待；Dream 结束后先恢复 wake，活跃 wake 清空后继续自动续发；已暂停的队列仍等用户点「发送」。Dream 竞态（前端判断空闲后才开始沉淀）由会话层兜底：`sendAssistantPrompt` 识别 `AssistantBusyError` 后把消息入队并返回 `{ queued: true }`，渲染层据此撤掉乐观气泡、不弹错误。iLink 消息会把队列置为暂停（保留内容）；助理正在 Dream 时会先取消 Dream，等它收尾后立即处理这条消息，不再等完整一轮沉淀（详见「取消」）。iLink 的 `!` 命令也会先取消当前回合，而 `cancelPrompt` 恒定暂停队列，所以命令同样会让桌面队列进入暂停。

## 已知取舍

- 助理不会升级为真实会话：仍是独立页面 + 伪会话 id，避免 `deleteAgentSessions` / `deleteProject` 连带删除助理数据，也避免在多个侧边栏列表入口做隐藏。
- `session/history.jsonl` 与 `chat/messages*.jsonl` 不合并：一个给模型恢复上下文，一个给界面重放通知，职责不同。
- 不引入向量检索；日记通过 `diary_query` 子代理按关键字检索。
- Worker 只有 ACP 动词与转写，没有任务 / ticket 语义；助理负责所有生命周期决策。
- 助理的权限模型很窄：内置工具直接执行，ACP 权限请求默认拒绝，MCP 由用户显式勾选。真正的硬边界只有运行时目录写入与 workspace 外删除。
- Dream 是唯一会阻塞用户下一轮提问的行为；定时失败不会自动重试，而是排到下一个目标时刻。
