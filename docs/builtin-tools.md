# 内置 ACP 工具

Fello 为 API Agent 内置了一套文件系统和执行工具，定义在 `src/agents/acp-client-tools.ts` 中。这些工具通过 Vercel AI SDK 的 `tool()` 构造，在 Agent 的 `streamText` 调用中注册。

## 工具清单

| 工具 | 描述 | 定义位置 |
|------|------|----------|
| `ReadFile` | 读取本地文件 | `acp-client-tools.ts` |
| `WriteFile` | 写入文件 | `acp-client-tools.ts` |
| `EditFile` | StrReplace 式编辑文件 | `acp-client-tools.ts` |
| `Shell` | 执行终端命令 | `acp-client-tools.ts` |
| `Plan` | 创建/更新执行计划 | `acp-client-tools.ts` |
| `Subagent` | 并行子 Agent 任务执行 | `subagent-tool.ts` |
| `ImageAnalysis` | 图片视觉分析与理解 | `image-tools.ts` |
| `ImageRead` | 读取图片，作为下一步 user 消息的图片内容块注入（仅该步可见，后续步需重新读取）。缩小过的图在标题里带换算系数（`multiply x and y by N`），模型在缩小后的图上读到的坐标乘它即为原图坐标 | `image-tools.ts` |
| `SetSessionTitle` | 话题切换时修改当前会话标题（以 `session_info_update` 发出；用户已手动改名时后端忽略） | `session-title-tool.ts` |

> **注：** `Subagent`、`ImageAnalysis` / `ImageRead` 和 `SetSessionTitle` 不在 `acp-client-tools.ts` 中定义，而是在 `subagent-tool.ts`、`image-tools.ts` 和 `session-title-tool.ts` 中分别定义（`ImageRead` / `ImageAnalysis` 的加载、缩放与视觉探测逻辑在 `shared/node/image-vision.ts`，与助理的 `image_read` / `image_analysis` 共用），由 `api-agent.ts` 合并到 Agent 工具集中。`SetSessionTitle` 只挂主会话，不提供给子代理。

> **注：** MCP 工具返回的图片（如截图）由 `saveMcpMedia` 存到会话的 temp 目录（`temp/<session_id>/`，24 小时后或总量超限时自动清理），返回给模型的结果里只留路径；同时图片进入会话级的 `McpImageInbox`，下一步 `prepareStep` 经 `injectPendingImages` 自动附为 user 消息（走与 `ImageRead` 相同的缩放、预算与视觉探测，仅该步可见，一次最多 10 张，超出的保留最新的）。模型不支持视觉时不注入，只留路径。子代理没有 MCP 工具，不接收收件箱。

> **注：** `file_outline` 不是 ACP client tool，而是 Search MCP Server 提供的工具（见下方 [Search MCP — file_outline](#search-mcp--file_outline) 章节）。

---

## ReadFile

读取本地文件系统中的文本文件。

### 参数

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `path` | `string` | 是 | 文件路径（相对于工作目录或绝对路径） |
| `line` | `number` | 否 | 1-based 起始行号 |
| `limit` | `number` | 否 | 最大读取行数 |
| `cwd` | `string` | 否 | 工作目录（默认为会话的 cwd） |
| `force` | `boolean` | 否 | 是否绕过 100KB 大小限制 |
| `purpose` | `string` | 否 | 一句话说明为什么读这个文件，用作工具调用的标题（`ReadFile: <purpose>`）；不传则标题为路径加行范围。不影响读取 |

### 行为说明

- **大小限制**：完整读取（未指定 `line`/`limit`）时，文件内容超过 100KB 会拒绝读取，错误提示建议先使用 Search MCP 的 `file_outline` 获取结构，再通过 `line`/`limit` 分段读取，或设置 `force=true`
- **部分读取**：指定 `line`/`limit` 时只返回对应行，不受 100KB 门槛限制。实际读取由客户端 `FilesystemModule` 完成，遵守 `line`/`limit`
- **硬上限**：任何读取都拒绝超过 4MB 的文件；起始行超过文件末尾时，客户端返回空内容，`ReadFile` 向模型回复 `(no lines in the requested range)`
- **编码**：默认 UTF-8

---

## WriteFile

将文本内容写入文件。

### 参数

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `path` | `string` | 是 | 文件路径 |
| `content` | `string` | 是 | 文本内容 |
| `cwd` | `string` | 否 | 工作目录 |
| `purpose` | `string` | 否 | 一句话说明为什么写这个文件，用作工具调用的标题（`WriteFile: <purpose>`）；不传则标题为路径。不影响写入 |

### 行为说明

- `purpose` 由模型填写，只用于聊天里的标题，取首行并截断到 80 字符；权限请求的标题仍显示真实路径
- 写入操作需要权限确认（`permissionMode` 为 `ask` 时）
- 会覆盖已有文件
- 拒绝写入助理运行时目录（`~/.fello/assistants/**` 及旧版 `~/.fello/assistant/{agent,session,diary}`），路径写法（`..`、相对路径、大小写）不影响判断；错误原因会回传给模型

---

## EditFile

使用 StrReplace 方式编辑文件。

### 参数

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `path` | `string` | 是 | 文件路径 |
| `oldText` | `string` | 是 | 要替换的旧文本（精确匹配） |
| `newText` | `string` | 是 | 替换后的新文本 |
| `replaceAll` | `boolean` | 否 | 是否替换所有匹配项 |
| `cwd` | `string` | 否 | 工作目录 |
| `purpose` | `string` | 否 | 一句话说明为什么做这次修改，用作工具调用的标题（`EditFile: <purpose>`）；不传则标题为路径。不影响编辑 |

### 行为说明

- `purpose` 由模型填写，只用于聊天里的标题，取首行并截断到 80 字符；权限请求的标题仍显示真实路径
- 使用精确字符串匹配，不是正则
- 建议 `oldText` 带上前后唯一的上下文代码来确保匹配唯一
- 匹配到多个位置时，如果没设 `replaceAll=true` 会报错
- 编辑操作需要权限确认
- 通过一次扩展请求 `_fello/fs/edit_text_file` 交给客户端完成读取、匹配、写回，匹配规则与助理的 `fs_edit` 一致；替换文本里的 `$&` 等按字面处理。响应里带编辑前后的全文，用于界面 diff
- 同样受 4MB 上限和助理运行时目录写保护约束

---

## Shell

执行终端命令。

### 参数

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `command` | `string` | 是 | 要执行的整条命令行，按所用 shell 的语法书写，不能为空 |
| `cwd` | `string` | 否 | 工作目录 |
| `env` | `Record<string, string>` | 否 | 环境变量 |
| `outputByteLimit` | `number` | 否 | 输出保留字节限制 |
| `timeoutSeconds` | `number` | 否 | 超时秒数，1 到 86400（不指定则无超时，等待命令结束） |
| `purpose` | `string` | 否 | 一句话说明这条命令的用途，用作工具调用的标题（`Shell: <purpose>`）；不传则标题为命令行。不影响命令执行 |

### 行为说明

- 存在命令执行权限检查（`permissionMode`）
- 命令经系统 shell 启动（macOS / Linux 为 `sh`，Windows 为 `cmd.exe`），引号由模型自行处理；没有单独的参数列表，工具说明里会提醒模型：含空格或特殊字符的参数要加引号，带引号、反引号的长文本先写入文件再按路径传入
- `purpose` 由模型填写，只用于聊天里的标题，取首行并截断到 80 字符；权限请求的标题仍显示真实命令行
- macOS / Linux 上命令以独立进程组启动，终端的 `kill` / `release` 对整个进程组发信号，不再只杀外层 `sh`；`kill` 在 3 秒后对仍存活的进程组升级为 SIGKILL，`release` 直接 SIGKILL。命令正常退出后遗留的后台任务不会被清理（第三方 agent 可能有意使用 `&`）
- 超时可选：仅在指定 `timeoutSeconds` 时才启用超时自动终止，未指定则等待进程退出
- 输出截断（`truncated` 字段标识）
- 优先使用可用的 Search MCP 工具（`grep`、`glob`、`file_outline`）替代 Shell 进行文件检索和结构分析
- Search MCP 的 `grep` 和 `glob` 带可选参数 `purpose`（一句话说明在找什么），聊天标题显示为 `Search: <purpose>` / `Find: <purpose>`；权限请求仍用原标题，助理的同名工具行为一致

---

## PowerShell

仅在 Windows 上提供。执行一段 PowerShell 脚本（Windows PowerShell 5.1）。

### 参数

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `script` | `string` | 是 | PowerShell 脚本，最长 2500 字符 |
| `cwd` | `string` | 否 | 工作目录 |
| `timeoutSeconds` | `number` | 否 | 超时秒数，1 到 86400（不指定则无超时，等待脚本结束） |
| `purpose` | `string` | 否 | 一句话说明用途，用作工具调用的标题（`PowerShell: <purpose>`）；不传则标题为脚本首个非空、非注释行 |

### 行为说明

- 与 `Shell` 共用同一套终端、权限检查（`permissionMode`、按 `execute` 类别记忆“总是允许”）和输出截断规则；权限请求的标题是脚本首行，不使用 `purpose`
- 脚本经 `-EncodedCommand`（Base64 的 UTF-16LE）传入，终端经 `cmd.exe` 启动，命令行上限 8191 字符，所以脚本上限为 2500 字符
- 固定带 `-NoProfile -NonInteractive -ExecutionPolicy Bypass -OutputFormat Text`
- 不改 PowerShell 的输出编码，输出按系统代码页解码，与 `Shell` 一致
- 退出码取最后一条原生命令的退出码，最后一条语句失败而没有原生退出码时为 1
- 停止和超时在 Windows 上用 `taskkill /t /f` 结束整个进程树；macOS / Linux 上命令以独立进程组启动，同样结束整个进程组（见 Shell 一节）

---

## Plan

创建或更新执行计划。

### 参数

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `entries` | `PlanEntry[]` | 是 | 计划条目列表 |

### PlanEntry

| 字段 | 类型 | 说明 |
|------|------|------|
| `content` | `string` | 任务描述 |
| `priority` | `"high" \| "medium" \| "low"` | 优先级 |
| `status` | `"pending" \| "in_progress" \| "completed"` | 状态 |

---

## SetSessionTitle

让 API Agent 在话题明显变化时主动修改当前会话标题。

### 参数

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `title` | `string` | 是 | 新标题，3-10 个词，跟随用户语言 |

### 行为说明

- 以标准 ACP `session_info_update` 携带标题发出，复用「Agent 改标题」的后端链路，没有额外的 IPC 或后端工具
- 标题会规范化：压平空白、单行化、截断到 80 字符
- 用户在侧边栏手动改过标题时，后端直接丢弃该请求（`user_title` 优先），工具调用本身仍会正常结束
- 改标题不刷新 `updated_at`，不会把会话顶到侧边栏最前

---

## Search MCP — file_outline

`file_outline` 是 Search MCP Server（`src/scripts/mcp-search/server.ts`）提供的 MCP 工具，不属于 ACP client tools。使用 **web-tree-sitter**（WASM）进行 AST 解析，在独立子进程中执行。

> ReadFile 超过 100KB 时的错误提示中会建议使用 `file_outline (Search MCP)` 先了解文件结构。

### 参数

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `path` | `string` | 是 | 文件路径（相对于项目根、绝对路径、或 file:// URI） |

### 返回值

直接返回纯文本格式的结构摘要，例如：

```
File: src/shared/schema.ts
Language: TypeScript
Total lines: 585
─── Symbols ───
interface SessionNotificationFelloExt (lines 14-26)  // 扩展 SessionNotification 结构
    property update (lines 15-25)
interface BaseAgentInfo (lines 32-40)  // 代理（Agent）的配置信息
    property id (line 37)  // 代理的唯一标识符
    property disabled (line 39)  // 是否停用代理
...
```

### 实现原理

使用 **web-tree-sitter**（WASM 格式的 tree-sitter 绑定）在子进程中解析文件 AST：

1. 根据文件扩展名选择对应的 `.wasm` 语言 grammar 文件（位于 `process.treeSitterWasmPath` 目录下）
2. 在 fork 出的 worker 子进程中加载 WASM grammar 并解析文件
3. 按配置的符号类型提取目标 AST 节点
4. 以树状缩进格式输出符号名、行号范围和注释摘要

实现代码在 `src/backend/search/file-outline.ts`。

### 特性

- **不受 ReadFile 的 100KB 限制**：只返回结构元数据，不返回文件正文
- **树状结构**：顶级声明为一级，内部属性缩进为二级
- **注释摘录**：提取每个符号前面紧邻的 JSDoc/Docstring 注释
- **纯文本输出**：直接返回字符串，不包装 JSON
- **Markdown 内置解析**：`.md/.mdx/.markdown` 使用内置正则解析标题层级，不依赖 WASM

### 支持的语言

| 语言 | 扩展名 |
|------|--------|
| TypeScript | `.ts` |
| JavaScript | `.js`, `.jsx`, `.mjs`, `.cjs` |
| TSX | `.tsx` |
| Python | `.py` |
| Go | `.go` |
| C | `.c`, `.h` |
| C++ | `.cpp`, `.cc`, `.cxx`, `.hpp`, `.hxx`, `.hh` |
| Swift | `.swift` |
| Kotlin | `.kt`, `.kts` |
| Dart | `.dart` |
| Markdown | `.md`, `.mdx`, `.markdown`（内置解析器） |

### 提取的符号类型（因语言而异）

**TypeScript/TSX/JavaScript 核心：**

| AST 节点类型 | 显示标签 | 说明 |
|-------------|----------|------|
| `function_declaration` | function | 函数声明 |
| `method_definition` | method | 类方法定义 |
| `class_declaration` | class | 类声明 |
| `interface_declaration` | interface | 接口声明 |
| `type_alias_declaration` | type | 类型别名 |
| `enum_declaration` | enum | 枚举声明 |
| `internal_module` | namespace | 命名空间 |
| `property_signature` | property | 类型/接口中的属性签名（仅 TypeScript，maxDepth=1） |
| `lexical_declaration` | const/let | 顶层变量声明 |
| `import_statement` | import | 导入语句 |

**Python：** function_definition, class_definition, import_statement, import_from_statement

**Go：** package_clause, function_declaration, method_declaration, type_spec, field_declaration, const_spec, import_declaration

**C/C++：** function_definition, struct_specifier, union_specifier, enum_specifier, type_definition, class_specifier (C++), namespace_definition (C++)

**Swift：** class_declaration, protocol_declaration, function_declaration, init_declaration, property_declaration, typealias_declaration

**Kotlin：** class_declaration, function_declaration, object_declaration, type_alias, property_declaration

**Dart：** class_definition, enum_declaration, mixin_declaration, extension_declaration, function_signature, method_signature, type_alias
