# IPC 协议参考

## 概述

Fello 的 IPC（进程间通信）协议定义在 `src/shared/schema.ts` 中，是 **Renderer（前端）** 与 **Main（后端）** 之间的唯一通信契约。协议分为两种模式：

- **请求-响应（Request/Response）**：前端主动调用，后端返回结果
- **推送事件（Event）**：后端主动推送，前端订阅监听

两种模式在传输层上统一封装，前端无需关心底层是 Electron IPC 还是 WebSocket。

## 类型定义

### `FelloIPCSchema` — 协议总入口

```typescript
type FelloIPCSchema = {
  requests: FelloIPCRequests;  // 所有请求-响应定义
  events: FelloIPCEvents;      // 所有推送事件定义
};
```

### `FelloIPCRequests` — 请求-响应

每个请求方法遵循统一的签名模式：

```typescript
方法名: {
  params: { ... } | void;      // 参数类型
  response: { ... } | void;    // 返回值类型
};
```

示例：

```typescript
sendPrompt: {
  params: {
    sessionId: string;
    contents: ContentBlock[];
  };
  response: { stopReason: string };
};
```

### `FelloIPCEvents` — 推送事件

每个事件定义事件名与载荷类型：

```typescript
"事件名": { ... payload ... } | void;
```

示例：

```typescript
"session-update": {
  sessionId: string;
  notification: SessionNotificationFelloExt;
};
```

## 完整方法列表

### 系统与设置

| 方法 | params | response | 说明 |
|---|---|---|---|
| `getSettings` | `void` | `SettingsInfo` | 获取全局设置 |
| `updateSettings` | `Partial<SettingsInfo>` | `void` | 更新全局设置。保存 `mcpServers` 时后端还会按差异清理 OAuth 凭证，并对新增 / 变更的启用 oauth server 自动发起连接探测（详见 [mcp-oauth.md](./mcp-oauth.md)） |
| `getMcpOAuthStatuses` | `void` | `Record<string, McpOAuthStatusInfo>` | 读取所有 OAuth MCP Server 的授权状态（只含状态，不含凭证） |
| `getPendingMcpOAuthFlows` | `void` | `McpOAuthPendingFlowInfo[]` | 读取进行中的 OAuth 授权流程（serverId + 授权页地址），用于重载后恢复粘贴对话框 |
| `startMcpOAuth` | `{ serverId }` | `McpOAuthStatusInfo` | 发起某个 MCP Server 的 OAuth 授权；渲染层通过 `mcp-oauth-open-url` 事件弹出授权对话框（用户点击后才打开授权页） |
| `cancelMcpOAuth` | `{ serverId }` | `void` | 取消进行中的 OAuth 授权（对话框点取消）：立刻结束等待中的调用方、清 pending，不删除已有凭证 |
| `submitMcpOAuthCallback` | `{ serverId, callbackInput }` | `McpOAuthStatusInfo` | 提交用户从回调页复制的回调地址，校验 state 并换 token |
| `clearMcpOAuth` | `{ serverId }` | `void` | 清除某个 MCP Server 已保存的 OAuth 凭证 |
| `getPlatform` | `void` | `string` | 获取当前操作系统平台 |

### WebUI

| 方法 | params | response | 说明 |
|---|---|---|---|
| `startWebUIServer` | `{ port?, token? }` | `WebUIStatus` | 启动 WebUI 服务 |
| `stopWebUIServer` | `void` | `WebUIStatus` | 停止 WebUI 服务 |
| `getWebUIStatus` | `void` | `WebUIStatus` | 获取当前 WebUI 状态 |

### Skills

| 方法 | params | response | 说明 |
|---|---|---|---|
| `getSkillsCatalog` | `{ all?, projectId? }` | `SkillInfo[]` | 获取已安装 Skills |
| `readSkillFile` | `{ skillId, projectId? }` | `string` | 读取 SKILL.md 内容 |
| `getSkillFileSystemFilePath` | `{ skillId, projectId? }` | `string` | 获取 SKILL.md 系统路径 |
| `uninstallSkill` | `{ skillId, projectId? }` | `void` | 卸载 Skill |
| `searchSkillsFromSkillsSh` | `{ query }` | `Array<...>` | 搜索 skills.sh 市场 |
| `installSkillFromSkillsSh` | `{ source, slug }` | `void` | 从 skills.sh 安装 |
| `searchSkillsFromSkillhub` | `{ query }` | `Array<...>` | 搜索 SkillHub 市场 |
| `installSkillFromSkillhub` | `{ slug }` | `void` | 从 SkillHub 下载 zip 并解包安装 |

### 项目与会话管理

| 方法 | params | response | 说明 |
|---|---|---|---|
| `listSessions` | `void` | `SessionInfo[]` | 获取所有会话列表 |
| `listProjects` | `void` | `ProjectInfo[]` | 获取所有项目列表 |
| `addProject` | `string` (cwd) | `ProjectInfo` | 添加项目 |
| `renameProject` | `{ projectId, title }` | `void` | 重命名项目 |
| `deleteProject` | `string` (projectId) | `void` | 删除项目 |
| `deleteSession` | `string` (sessionId) | `void` | 删除会话 |
| `closeSession` | `{ sessionId }` | `void` | 关闭会话及其 Agent bridge，保留本地数据 |
| `getSessionDataSystemPath` | `{ sessionId }` | `string \| null` | 获取会话存储目录的绝对路径 |
| `resetAgent` | `{ agentId }` | `void` | 重置 Agent：关闭其所有会话并清理 bridge |
| `clearAgentSessions` | `{ agentId }` | `{ deletedSessionIds }` | 清理 Agent 的所有会话数据 |
| `updateSession` | `{ sessionId, userTitle?, mcpServers?, features?, permissionMode? }` | `void` | 更新会话属性（用户标题 / MCP / features / 权限）。`userTitle` 是「用户手动改名」：设置后 Agent 的标题变更被忽略，传 `null` 或空串则清除、回落到 Agent 标题 |

### 会话交互

| 方法 | params | response | 说明 |
|---|---|---|---|
| `newSession` | `{ projectId, agentId, mcpServers?, features?, permissionMode? }` | `{ sessionId, initializeInfo, models, modes, thoughtLevels }` | 创建新会话 |
| `loadSession` | `{ sessionId, force? }` | `{ sessionId, initializeInfo, models, modes, thoughtLevels }` | 恢复已有会话；`force` 可要求重新加载 |
| `getSessionHistorySegment` | `{ sessionId, segmentId? }` | `{ segmentId, previousSegmentId?, messages }` | 未传 `segmentId` 时获取最新 segment；若其不足 20 个 user group 且存在前驱，会连同前驱一起返回。传入 id 时仅获取指定 segment。`previousSegmentId` 缺失代表没有更早历史。 |
| `sendPrompt` | `{ sessionId, contents }` | `{ stopReason, error?, queued? }` | 发送用户 Prompt；`queued` 表示这一轮没有开始、消息已进入待发送队列（助理 Dream 竞态） |
| `getSessionTokenUsage` | `{ sessionId }` | `{ records: SessionTokenUsage[] }` | 读取会话的每轮 token 用量明细（`token-usage.jsonl`，只由 Fello 进程内 api-agent 写入） |
| `cancelPrompt` | `{ sessionId }` | `void` | 取消当前生成 |
| `enqueuePendingPrompt` | `{ sessionId, contents }` | `PendingPromptsState` | 流式期间把 Prompt 暂存到 backend 内存；只有正常 end_turn 且 autoSend 为 true 才自动 FIFO 发送 |
| `listPendingPrompts` | `{ sessionId }` | `PendingPromptsState` | 读取待发送列表与 autoSend（窗口重开 / 切回会话时恢复） |
| `cancelPendingPrompt` | `{ sessionId, id }` | `PendingPromptsState` | 取消一条待发送 Prompt |
| `sendPendingPromptNow` | `{ sessionId, id }` | `void` | 立即发送指定待发送项；仅空闲时生效，剩余项在该轮正常结束后继续 FIFO |
| `respondAskUser` | `{ sessionId, askUserId, value: string \| null, reason? }` | `void` | 响应 askUser 请求 |
| `getPendingAskUserRequests` | `{ sessionId }` | `AskUserRequest[]` | 获取 pending 的 askUser 请求 |
| `respondElicitation` | `{ elicitationId, action: "accept" \| "decline" \| "cancel" }` | `void` | 响应 ACP elicitation（url 模式）请求 |
| `getPendingElicitations` | `void` | `ElicitationRequest[]` | 获取所有 pending 的 elicitation（url 模式）请求（窗口重连后恢复） |
| `changeWorkDir` | `{ sessionId }` | `{ ok, cwd }` | 更改会话工作目录 |

`sendPrompt` / `cancelPrompt` / `setModel` / `setThoughtLevel` 对个人助理同样有效（`sessionId` = `assistantId`，后端按 id 分派）。待发送队列的 `enqueuePendingPrompt` / `listPendingPrompts` / `cancelPendingPrompt` / `sendPendingPromptNow` 也同时支持会话与个人助理。`PendingPromptsState` 为 `{ prompts, autoSend }`：非正常 `end_turn` 或 iLink 接管会把 `autoSend` 置 false；手动发送某条或队列清空后恢复 true。

### 个人助理

个人助理是伪会话：下面的 `assistantId` 同时是伪 session id。发送 / 取消 / 模型 / 思考等级直接使用会话入口 `sendPrompt` / `cancelPrompt` / `setModel` / `setThoughtLevel`（`sessionId` = `assistantId`，后端按 id 分派）；历史分段、加载与会话轮次事件同样共用 `getSessionHistorySegment` / `loadSession` / `session-update` / `prompt-start` / `prompt-end`。下表只保留助理特有的请求。

| 方法 | params | response | 说明 |
|---|---|---|---|
| `listAssistants` | `void` | `AssistantConfig[]` | 助理列表（按创建时间升序） |
| `createAssistant` | `{ name?, sourceAgentId, mcpServers }` | `AssistantConfig` | 创建助理并初始化目录 |
| `updateAssistantConfig` | `{ assistantId, patch: { name?, disabled? } }` | `AssistantConfig` | 立即更新名称 / 停用状态 |
| `deleteAssistant` | `{ assistantId }` | `void` | 删除助理数据目录与 workspace |
| `getAssistantStatus` | `{ assistantId }` | `AssistantStatus` | 连接、模型、流式、Dream、usage 状态 |
| `restartAssistant` | `{ assistantId, config?: { sourceAgentId, mcpServers, dream } }` | `AssistantConfig` | 写入来源 Agent / MCP / Dream 并重启 bridge |
| `listAssistantReminders` | `{ assistantId }` | `AssistantReminderList` | 提醒列表 + 服务端时区 |
| `listAssistantDiaries` | `{ assistantId }` | `AssistantDiary[]` | 日记摘要（新的在前） |
| `readAssistantDiary` | `{ assistantId, file }` | `{ file, content, truncated }` | 读取日记原文 |
| `readAssistantMemory` | `{ assistantId }` | `{ content }` | 读取 `memory.md` |
| `runAssistantDream` | `{ assistantId }` | `AssistantDreamStartResult` | 手动触发记忆沉淀 |
| `cancelAssistantDream` | `{ assistantId, pausePendingPrompts? }` | `boolean` | 取消正在进行的记忆沉淀（返回是否真在跑）；`pausePendingPrompts` 用于输入区停止按钮，先暂停待发送队列 |
| `dismissAssistantDreamError` | `{ assistantId }` | `void` | 清空 Dream 失败提示 |
| `listAssistantWorkers` | `{ assistantId }` | `AssistantWorkerInfo[]` | Worker 列表 |
| `getAssistantWorkerHistorySegment` | `{ assistantId, workerId, segmentId? }` | `AssistantWorkerHistorySegment` | Worker 只读转写分段 |
| `getAssistantDataSystemPath` | `{ assistantId }` | `string` | 助理数据目录绝对路径 |

### 模型与模式

| 方法 | params | response | 说明 |
|---|---|---|---|
| `getModels` | `{ sessionId }` | `SessionModelState \| null` | 获取可用模型列表 |
| `setModel` | `{ sessionId, modelId }` | `void` | 切换模型 |
| `listAgentModels` | `{ agentId }` | `ModelInfo[]` | 表单模型输入的候选：API agent 实拉 `/models` 并与手填 `models` 合并（失败回退手填列表 → 最近会话缓存），stdio agent 取最近一次会话快照；60s 进程内缓存 |
| `getModes` | `{ sessionId }` | `SessionModeState \| null` | 获取可用模式列表 |
| `setMode` | `{ sessionId, modeId }` | `void` | 切换模式 |
| `getThoughtLevels` | `{ sessionId }` | `SessionThoughtLevelState \| null` | 获取可用思考级别列表 |
| `setThoughtLevel` | `{ sessionId, thoughtLevelId }` | `void` | 切换思考级别 |

### 文件系统

| 方法 | params | response | 说明 |
|---|---|---|---|
| `searchFiles` | `{ projectId, query?, limit? }` | `Array<{ id, filename, isFolder, matches? }>` | 搜索项目文件；`limit` 默认 10、上限 100；`matches` 为 Fuse 在 POSIX `id` 上的匹配区间；git 项目的索引基于 `git ls-files`，忽略文件与目录不进入结果 |
| `readDir` | `{ projectId, relativePath? }` | `Array<{ id, name, isFolder }>` | 读取目录内容 |
| `readFile` | `{ projectId, relativePath, encoding? }` | `string` | 读取文件内容 |
| `getFileInfo` | `{ projectId, relativePath }` | `{ size, isFile, isBinary } \| null` | 获取文件元信息 |
| `createFile` | `{ projectId, relativePath, isFolder }` | `void` | 新建文件/文件夹 |
| `deleteFile` | `{ projectId, relativePath }` | `void` | 删除文件/文件夹 |
| `renameFile` | `{ projectId, oldRelativePath, newRelativePath }` | `void` | 重命名 |
| `moveFile` | `{ projectId, oldRelativePath, newRelativePath }` | `void` | 移动 |
| `writeExternalFile` | `{ projectId, fileName, base64, destRelativeDir? }` | `void` | 写入外部文件 |
| `copyFileToWorkspace` | `{ projectId, sourcePath, destDir? }` | `{ success, destPath }` | 复制文件到工作区 |
| `readUrlAsDataUrl` | `{ url, mimeType? }` | `string` | 读取 URL 为 DataURL |
| `getSystemFilePath` | `{ projectId, path, isAbsolute? }` | `string` | 获取系统真实路径 |
| `getGitStatus` | `{ projectId, cwd? }` | `{ branch, files } \| null` | 获取 Git 状态 |

### 终端

| 方法 | params | response | 说明 |
|---|---|---|---|
| `createTerminal` | `{ projectId, cwd?, cols?, rows?, clientId? }` | `{ terminalId }` | 创建终端实例 |
| `writeTerminal` | `{ terminalId, data }` | `{ ok }` | 向终端写入数据 |
| `killTerminal` | `{ terminalId }` | `{ terminalId? }` | 销毁终端 |
| `killTerminalsByClient` | `{ clientId }` | `{ terminalIds }` | 批量销毁客户端终端 |
| `resizeTerminal` | `{ terminalId, cols, rows }` | `{ ok }` | 调整终端尺寸 |
| `getAgentTerminalOutput` | `{ sessionId, terminalId }` | `string` | 获取 Agent 专属终端输出 |
| `registerClient` | `{ clientId }` | `void` | 注册客户端标识 |
| `getWebPushState` | `{ endpoint? }` | `{ publicKey, registered }` | Web Push：取 VAPID 公钥，并核对该浏览器订阅在服务端是否有记录（仅 WebUI） |
| `subscribeWebPush` | `{ subscription }` | `void` | Web Push：保存当前浏览器的订阅 |
| `unsubscribeWebPush` | `{ endpoint }` | `void` | Web Push：删除订阅 |
| `listWebPushSubscriptions` | `void` | `{ endpoint, createdAt }[]` | Web Push：列出服务端保存的订阅（不含密钥，按创建时间倒序） |
| `testWebPush` | `{ endpoint }` | `{ ok, gone?, statusCode? }` | Web Push：向指定订阅发送测试通知；订阅失效（404/410）时移除并返回 `gone` |

### iLink 微信

| 方法 | params | response | 说明 |
|---|---|---|---|
| `getIlinkStatus` | `void` | `{ connected, userId?, accountId?, qrcodeUrl?, error? }` | 获取连接状态 |
| `startIlinkLogin` | `void` | `{ qrcode, qrcodeImgUrl }` | 开始扫码登录 |
| `pollIlinkQrcode` | `{ qrcode }` | `{ status }` | 轮询扫码状态 |
| `stopIlink` | `{ logout: boolean }` | `void` | 断开连接（logout=true 时同时登出） |
| `setActiveIlinkSession` | `{ sessionId }` | `void` | 设置活跃微信会话 |
| `getActiveIlinkSession` | `void` | `{ sessionId: string \| null }` | 获取当前活跃会话 |

### 自动化（Automation）

| 方法 | params | response | 说明 |
|---|---|---|---|
| `getServerTimezone` | `void` | `string` | 获取服务端时区 |
| `listSchedules` | `void` | `Schedule[]` | 获取所有调度列表 |
| `createSchedule` | `{ name, agentId, modelId?, prompt, cron, features?, mcpServers? }` | `Schedule` | 创建调度 |
| `updateSchedule` | `{ scheduleId, updates }` | `Schedule` | 更新调度 |
| `deleteSchedule` | `{ scheduleId }` | `void` | 删除调度 |
| `triggerSchedule` | `{ scheduleId }` | `Task` | 手动立即触发调度 |
| `getTasks` | `{ scheduleId }` | `Task[]` | 获取调度的任务历史 |
| `getTaskProject` | `{ scheduleId, taskId }` | `{ projectId, cwd }` | 任务产物目录对应的虚拟 project |
| `deleteTask` | `{ scheduleId, taskId }` | `void` | 删除任务及其文件 |

### 记忆（Memory）

| 方法 | params | response | 说明 |
|---|---|---|---|
| `getMemory` | `{ projectId }` | `{ version, entries } \| null` | 获取项目记忆条目 |
| `deleteMemoryEntry` | `{ projectId, entryId }` | `boolean` | 删除单条记忆条目 |
| `clearMemory` | `{ projectId }` | `void` | 清除项目记忆 |
| `getMemorySystemFilePath` | `{ projectId }` | `string \| null` | 获取 memory.json 系统路径 |

### 文件分享

| 方法 | params | response | 说明 |
|---|---|---|---|
| `getShareFileSystemPath` | `{ sessionId, sharePath }` | `string` | 获取分享文件的系统绝对路径 |

## 完整事件列表

| 事件名 | payload | 说明 |
|---|---|---|
| `session-changed` | `{ session: SessionInfo }` | 会话元数据变更（标题、模型等） |
| `session-update` | `{ sessionId, notification }` | 会话流式事件（消息、工具调用等）；个人助理是伪会话，同样走这里（`sessionId` = `assistantId`） |
| `ask-user-request` | `AskUserRequest` | Agent 发起 askUser 请求 |
| `ask-user-response` | `AskUserResponse` | askUser 请求已响应 |
| `elicitation-request` | `ElicitationRequest` | Agent 发起 ACP elicitation（url 模式）请求：用户确认后由渲染层用系统浏览器打开链接 |
| `elicitation-response` | `{ elicitationId, action }` | elicitation 请求已响应 / 超时 / 被取消（多端同开时各端据此收起卡片） |
| `terminal-output` | `{ terminalId, data }` | 终端输出数据 |
| `terminal-exit` | `{ terminalId, exitCode: number \\| null }` | 终端进程退出 |
| `agent-terminal-output` | `{ sessionId, terminalId, data }` | Agent 专属终端输出 |
| `webui-status-changed` | `{ status }` | WebUI 服务状态变更 |
| `ilink-status-changed` | `{ status }` | iLink 连接状态变更 |
| `ilink-active-session-changed` | `{ sessionId: string \| null }` | iLink 活跃会话变更 |
| `projects-changed` | `void` | 项目列表变更（新增/删除/重命名） |
| `sessions-changed` | `void` | 会话列表变更 |
| `fs-changed` | `{ projectId, changes, selfChanges? }` | 文件系统变更（selfChanges 为应用自写触发的子集） |
| `git-changed` | `{ projectId }` | 项目 git 状态可能已变化（只改 `.git` 的暂存、提交、切换分支等；工作区文件变化走 `fs-changed`） |
| `prompt-start` | `{ sessionId }` | Prompt 开始处理；个人助理的轮次也走这里（`sessionId` = `assistantId`） |
| `prompt-end` | `{ sessionId, stopReason?, error?, name?, source?, summary? }` | Prompt 处理结束；个人助理的轮次也走这里（带 `name`）；`source` 仅助理被系统唤醒的轮次携带（`reminder` / `worker` / `dream`），桌面端对 `reminder` 不再弹结束通知（提醒本身已通知）；`summary` 为本轮最后一段回复的单行摘要，供系统通知正文使用 |
| `pending-prompts-changed` | `{ sessionId, prompts: PendingPromptInfo[], autoSend }` | 待发送列表或自动发送状态变更（入队 / 取消 / 暂停 / 自动发送后） |
| `pending-prompt-failed` | `{ sessionId, error?, stopReason? }` | 待发送 Prompt 自动发送失败；该条已移除，不会自动重试。前端按自己的语言映射 stopReason |
| `assistants-changed` | `AssistantConfig[]` | 助理列表 / 名称 / disabled 变更 |
| `assistant-status-changed` | `{ assistantId, status }` | 助理连接 / 模型 / 流式 / Dream / usage 状态 |
| `assistant-reminders-changed` | `{ assistantId, reminders, timeZone }` | 提醒列表变更 |
| `assistant-reminder-due` | `{ assistantId, name, id, text, dueAt }` | 提醒到点（供系统通知） |
| `assistant-workers-changed` | `{ assistantId, workers }` | Worker 列表 / 状态变更 |
| `assistant-worker-update` | `{ assistantId, workerId, notification }` | Worker 实时 ACP 通知 |
| `open-assistant-requested` | `{ assistantId }` | 系统通知点击后打开助理页 |
| `open-automation-task-requested` | `{ scheduleId, taskId }` | 系统通知点击后打开自动化任务详情页 |
| `schedules-changed` | `void` | 调度列表发生变更（新增/删除/更新） |
| `task-update` | `{ scheduleId, task }` | 自动化任务状态更新 |
| `automation-task-finished` | `{ scheduleId, scheduleName, taskId, status, summary? }` | 自动化任务结束（成功/失败），主进程据此显示系统通知 |
| `mcp-oauth-open-url` | `{ serverId, url, resumeAtPaste? }` | MCP OAuth 流程要求渲染层用系统浏览器打开授权页；没有任何客户端收到时授权会立即失败。`resumeAtPaste: true` 表示用户已经通过 ACP elicitation 同意并打开过授权页，直接进入粘贴回调步骤 |
| `mcp-oauth-status-changed` | `McpOAuthStatusInfo` | 某个 MCP Server 的 OAuth 授权状态变化 |

## 前后端调用链路

### Electron 模式

```
Renderer (React)
  └─ request.sendPrompt({ sessionId, contents })   // 类型安全的 Proxy 调用
      └─ invokeIPC("sendPrompt", params)
          └─ window.fello.invoke("sendPrompt", params)   // contextBridge
              └─ ipcMain.handle("sendPrompt", handler)   // Electron IPC
                  └─ backendHandlers.sendPrompt()         // 实际业务逻辑
```

### WebUI 模式

```
Renderer (Browser)
  └─ request.sendPrompt({ sessionId, contents })
      └─ invokeIPC("sendPrompt", params)
          └─ WebSocket.send({ type: "request", id, channel: "sendPrompt", params })
              └─ Main WS Server → 解析请求 → backendHandlers.sendPrompt()
                  └─ WebSocket.send({ type: "response", id, response })
```

### WebUI 心跳与断线

- 服务端每 25s 发协议层 `ping`（浏览器自动回 `pong`），收不到 `pong` 就 `terminate()`，同时给隧道 / 代理保活。
- 渲染层每 20s 发应用层 `{ type: "ping" }`，服务端回 `{ type: "pong" }`；10s 没回、或回到前台后 5s 内没回即判定断线；首次握手 10s 超时。
- 断线（`onclose` 非 4001 / 首连失败 / 心跳超时）后：立即 reject 所有挂起请求与握手等待者（避免请求永挂、session-lifecycle 锁不释放），然后**自动重连**：指数退避（1s 起、每次翻倍、封顶 15s，±25% 抖动），`online` / `visibilitychange` / `pageshow` 以及用户点「重新连接」时跳过退避立即试一次。token 失效（4001）不重连，直接转鉴权错误页。
- 重连成功后做**原地数据重同步**（不刷新页面）：重拉 projects / sessions / settings / assistants 等全局数据，正在看的会话重读最新历史快照（`resyncSession`，服务端流式通知逐条落盘，快照即全量），其余已加载会话重置为未加载态待下次打开重读；草稿、附件、待发队列保留。事件协议本身没有序号与重放缓冲，断线期间错过的事件不补发，靠快照覆盖。
- 连接态（`src/mainview/lib/webui-connection.ts`）：`connected | reconnecting`，记录脱网起点 `since`、连续失败次数 `attempt` 与恢复计数 `epoch`。断线超过 4s 才显示整页遮罩；`epoch` 自增即「断线后重新连上」，App 据此触发上面的重同步。
- WS 建连时把 `clientId` 放进 query（`/ws?token=...&clientId=...`），服务端建连即可识别客户端。断线后终端不立刻杀：按 clientId 延迟 15 分钟回收（用户切走再回来、移动端页面被后台挂起都要留够时间），宽限期内同一 clientId 重连则取消（终端的 `terminal-output` 事件在断线期间丢失，重连后不补发）。

### 事件推送（两种模式一致）

```
Main Process
  └─ sendEvent("session-update", { sessionId, notification })
      ├─ broadcastWebUIEvent("session-update", payload)   // WebUI WebSocket
      └─ BrowserWindow.webContents.send("session-update", payload)  // Electron IPC

Renderer
  └─ subscribe.on("session-update", handler)  // 统一的事件订阅 API
```

## 前端调用方式

前端通过 `src/mainview/backend.ts` 暴露的 `request` 和 `subscribe` 进行 IPC 通信：

```typescript
import { request, subscribe } from "../../backend";

// 请求-响应
const settings = await request.getSettings();
await request.sendPrompt({ sessionId, contents: [{ type: "text", text: "hello" }] });

// 事件订阅
const unsubscribe = subscribe.on("session-update", ({ sessionId, notification }) => {
  // 处理流式更新
});
```

`request` 是一个 `Proxy` 对象，所有方法名自动映射为 IPC channel 名，类型由 `FelloIPCSchema` 自动推导。

## 添加一个新的 IPC 方法

以添加一个"获取系统运行时间"的方法为例：

### 1. 在 `schema.ts` 的 `FelloIPCRequests` 添加类型

```typescript
export type FelloIPCRequests = {
  // ... 已有方法

  /** 获取系统运行时间 */
  getUptime: {
    params: void;
    response: { seconds: number };
  };
};
```

### 2. 在 `backend.ts` 的 `backendHandlers` 添加实现

```typescript
export const backendHandlers: { [K in keyof FelloIPCSchema["requests"]]: ... } = {
  // ... 已有 handlers

  async getUptime() {
    return { seconds: process.uptime() };
  },
};
```

### 3. 在前端调用

```typescript
import { request } from "../../backend";

const { seconds } = await request.getUptime();
```

### 添加一个新的事件

### 1. 在 `schema.ts` 的 `FelloIPCEvents` 添加类型

```typescript
export type FelloIPCEvents = {
  // ... 已有事件

  /** 系统电量变更 */
  "battery-changed": { level: number; charging: boolean };
};
```

### 2. 在后端触发事件

```typescript
sendEvent("battery-changed", { level: 85, charging: true });
```

### 3. 在前端订阅

```typescript
import { subscribe } from "../../backend";

subscribe.on("battery-changed", ({ level, charging }) => {
  console.log(`Battery: ${level}%${charging ? " (charging)" : ""}`);
});
```

> 注意：新事件需要在 `backend.ts` 底部的 `bridge.on(...)` 调用中注册，以确保 Electron 模式下的事件能正确桥接到前端的 `emit`。

```typescript
// backend.ts
bridge.on("battery-changed", (payload) => emit("battery-changed", payload));
```

## 关键设计原则

1. **类型安全第一**：所有 IPC 方法的参数和返回值类型都在 `schema.ts` 中集中定义，前后端共享同一份类型
2. **参数永远具名对象**：即使只有一个参数也使用 `{ key: value }` 对象形式，方便未来扩展
3. **事件名 kebab-case**：事件名统一使用连字符风格（如 `session-update`、`fs-changed`）
4. **方法名 camelCase**：请求方法名统一使用小驼峰（如 `sendPrompt`、`getSettings`）
5. **所有 IPC 走统一通道**：不允许组件直接访问 `window.fello.invoke`，必须通过 `request` 封装
6. **带 fallback 的默认值**：前端 `t()` 调用始终提供默认值，确保 key 缺失时不崩溃
