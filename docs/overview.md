# Fello 项目简介

Fello 是一个基于 ACP（Agent Client Protocol）的桌面 AI 协作客户端。它以 Electron 作为桌面容器，支持两种类型的 Agent 连接：本地 Stdio 命令行 Agent（通过 ACP 协议，如 `kiro-cli acp`）和远程 OpenAI 兼容 API Agent。在一个应用内整合了对话、工具调用、权限决策、文件树、终端面板、Skills 管理以及微信 iLink 移动端交互。

## 产品定位

- 面向本地开发工作流的桌面端 AI 协作工具
- 强调"会话上下文 + 工作目录 + 文件/终端联动"
- 使用 ACP 作为统一协议层，兼容 agent 的流式事件与权限模型
- 支持远程 API Agent（OpenAI 兼容），扩展 LLM 选择范围

## 功能清单

### Agent 类型

- **Stdio Agent**：通过本地命令行进程启动（如 `kiro-cli acp`），使用 ACP SDK 通过 NDJSON stdio 通信
- **API Agent**：通过 HTTP 连接 OpenAI 兼容 API（如任何兼容 `/v1/chat/completions` 的服务），在进程内运行，支持流式文本、推理和文件内容。可配置 `contextWindowTokens` 指定上下文窗口大小（默认 128K），用于用量展示

### 会话与连接

- 项目分组：以工作目录为项目，项目下管理多个 chat session
- 新建会话：在项目下创建新 session，支持选择 Agent 类型、MCP Server 和权限模式
- 恢复会话：从侧边栏会话列表恢复，ACP 服务端重放历史事件
- 重命名/删除：支持项目与会话的重命名、删除操作
- 连接状态：切换会话时显示连接中状态，异常信息通过 Toast 提示
- 会话时间戳：在侧边栏显示会话的最后更新时间
- 会话标题：首次发送消息时自动生成；Agent 之后也可随时改写（API Agent 通过 `SetSessionTitle` 工具，stdio Agent 通过 `session_info_update`），以便话题变化后标题仍然贴合内容
- 用户标题优先：在侧边栏手动改过标题后，Agent 的标题变更会被忽略；改名时清空输入即恢复由 Agent 接管

### 个人助理（Personal Assistant）

- 可创建多个常驻助理，每个助理拥有独立的工作区、模型会话、长期记忆、日记与提醒；不进入项目会话列表
- 来源 Agent 必须是已启用的 OpenAI-compatible API Agent，支持模型与思考等级切换
- 内置工具：时间、日记检索、提醒、文件系统、Ask User、文件分享与用户勾选的 MCP
- **Dream（记忆沉淀）**：上下文超限立即执行，或按每日时间在新对话达到阈值后执行；把对话整理成日记、重写长期记忆并只保留最近两轮模型历史
- 提醒支持一次性与 cron 周期，到点以聊天消息投递并显示系统通知
- **Worker**：可把长任务交给后台 ACP 子代理，支持创建、多轮、状态 / 转写查看、权限审批、关闭与终止
- 详见 [Personal Assistant — 个人助理](./assistant.md)

### 对话体验

- 流式渲染：实时显示 assistant chunk 与 thinking/reasoning chunk
- 工具调用可视化：在消息流中插入 tool 状态与结果
- Plan 展示：支持显示 Agent 生成的执行计划气泡
- 文件路径交互：在用户和助手消息中自动解析绝对文件路径，点击可直接在 Finder 中定位打开
- 中断能力：支持手动 `cancelPrompt`
- 待发送队列：流式期间提交进入 backend 内存队列；只有正常结束才自动顺序发送，取消 / 失败时暂停并由用户决定何时继续，可随时取消
- 超时兜底：30 秒无事件时自动结束 streaming 并注入系统提示
- 全局交互：提供统一的文本右键上下文菜单，支持剪切、复制、粘贴和全选操作
- Token 用量追踪：每轮对话结束时在输入区上方展示该轮 token 用量（输入/输出/总计/思考/缓存），并在会话头部以进度条直观显示上下文窗口占用比例

### 权限交互

- 当 agent 请求权限时弹出 `Permission Required` 对话框
- 选项由 agent 下发，前端直接回传 `optionId`
- 支持"始终允许"（Always Allow）：用户可将某类工具权限记忆化，后续同类请求自动批准，持久化到会话状态中
- 会话内支持权限请求队列，逐个处理
- 权限模式切换：支持 `ask`（每次询问）和 `allow-all`（全部允许）两种模式

### 文件工作区

- 文件树浏览（分层加载 + 目录优先排序），位于右侧面板的 **Files** 标签页
- 新建文件/文件夹、重命名、删除（回收站或永久删除）
- 支持内部拖拽移动与多选批量移动
- 支持外部文件/文件夹拖入并落盘
- 支持原生右键菜单与 Finder 定位
- 文件内容预览（支持图片渲染、Markdown 富文本渲染、代码高亮渲染与双栏 Diff 对比），在右侧面板中点击文件后以详情视图呈现
- 文件详情视图支持关闭按钮，与聊天区域同处左侧弹性布局
- 文件外部修改检测：通过文件系统监听（@parcel/watcher）实时检测已打开文件的外部变更，在右上角浮动显示蓝色提示条并附带一键刷新按钮

### 终端能力

- 位于右侧面板的 **Terminal** 标签页，以垂直列表展示所有终端
- 每个项目可创建多个终端，支持在列表中创建、切换和关闭
- 选中终端后以终端详情视图展示（全尺寸 xterm.js），支持窗口 resize 自动适配
- 基于 `node-pty` + `xterm`，支持实时输入输出
- 支持由 Agent 发起的独立终端任务执行与输出捕获
- 支持终端日志持久化，会话休眠或恢复时自动保存与读取输出记录
- 支持终端 resize 与进程退出状态反馈
- 会话删除或应用退出时自动清理终端资源

### 会话界面布局

- 采用三栏 `ResizablePanelGroup` 可拖拽弹性结构：
  - **左栏（弹性）**：聊天区域（含会话头部），可内嵌详情视图（文件预览或终端详情）
  - **右栏（固定像素）**：带标签的面板，在 Files 和 Terminal 标签页之间切换
- 左侧聊天区域与详情视图共享一组内嵌 ResizablePanel，支持拖拽调节宽度
- 当窗口宽度小于 1000px 且详情视图打开时，自动隐藏聊天区域以节省空间
- 会话头部（ChatHeader）已提取为独立组件，包含 Agent Badge、会话标题、项目路径、MCP 服务器切换、刷新菜单和用量按钮（UsageButton，展示上下文窗口进度条和上轮 Token 明细）

### 模型、模式与扩展

- 动态配置 Agent：支持在应用设置中添加、修改、删除多个 Agent（Stdio 或 API 类型），使用 ID 作为唯一标识。API Agent 支持配置 `contextWindowTokens`（上下文窗口大小），保存设置时自动校验为正整数
- MCP 服务器：支持在设置中配置 Model Context Protocol (MCP) 服务器（Stdio、HTTP 和 SSE 三种类型），并在会话菜单中随时启停，为 Agent 动态扩展能力
- Skills 系统：浏览和安装来自 skills.sh 市场的 Skills，支持用户级和项目级作用域（fello/agents/claude 三个 scope）
- 项目级持久记忆：跨会话保存项目约定、偏好、决策，支持语义检索和事务更新
- 图片生成：支持配置 OpenAI 兼容的图片生成 Provider，Agent 可通过工具调用生成图片
- 动态配置界面与交互：支持在应用设置中修改全局主题（Theme）、语言（Language）、编辑器、音效
- Snippets：支持在设置中管理自定义文本片段（Snippets），可在聊天输入中快速引用
- 从 Agent 读取可用模型列表，这些配置被持久化并隔离在每个独立会话（Session）的元数据中，切换会话时 UI 无缝更新
- 支持在下拉菜单中显示模型信息
- 支持在会话运行中随时切换模型，并通过 `session-changed` 事件进行细粒度的原子级 UI 更新
- 支持切换思考级别（Thought Levels），控制 Agent 的推理深度
- 在输入区显示 token 统计（input/output/total/think）

### WebUI 远程访问

- 在设置中可开启 WebUI 服务，支持自定义端口和 Token
- 允许在局域网内的浏览器中远程访问和使用 Fello 的完整功能
- 远程环境通过 WebSocket 与桌面端的主进程进行 IPC 交互
- Web 端支持所有桌面端功能，包括文件操作、终端交互、新建项目和会话
- **认证机制**：首次访问需在 URL 中携带 `?token=xxx`，服务器校验通过后设置 session cookie，后续请求通过 cookie 鉴权。页面请求（`/`）不接受 cookie，必须带 `?token`。cookie 为 session cookie，浏览器关闭即失效
- **剪贴板兼容**：HTTP 下 `navigator.clipboard` 不可用时，复制操作自动降级为 `execCommand("copy")`；粘贴操作仅在 HTTPS/localhost 下可用

### 无头服务器（Headless Server）

- 支持作为纯 Node.js 服务器运行，无需 Electron 和桌面环境
- 通过 `npm run pack:npm` 打包为 npm 包 `@zythum02/fello-server`
- 使用方式：`npx @zythum02/fello-server --port 9090 --token mysecret`
- 完全支持 WEBUI 所有功能：Agent 会话、文件操作、终端交互、MCP 服务器、Skills
- 适合部署在 Linux 服务器、CI/CD 环境，或需要远程持续访问的场景

### 自动化（Automation）

- 定时任务计划：基于 cron 表达式配置定时触发的 AI Agent 任务
- 计划管理：支持创建、编辑、删除计划，支持 cron 定时和手动触发两种模式
- 任务执行：由 `InferenceModule.runInference()` 执行，统一管理 Agent、MCP、权限与清理生命周期
- 并发保护：同一计划不会并发执行，正在运行时跳过新触发
- 文件持久化：任务产物以文件形式存储在 `~/.fello/automations/<schedule-id>/tasks/<task-id>/` 下
- 任务历史：支持查看每次执行的状态、时间和产出文件
- 文件预览：支持 Markdown、代码、HTML、PDF、图片等多格式任务产物预览
- 实时更新：通过 `schedules-changed` 和 `task-update` 事件推送前端状态更新
- 路径安全：任务产物写入与虚拟 project 的文件访问均有路径穿越保护
- 优雅清理：应用退出时 `stopAllCrons` 清理所有定时任务

### 微信 iLink 集成

- 在设置中配置微信 iLink 连接，通过扫码登录
- 支持在微信中接收消息并自动转发到 Fello，可设置活跃会话进行回复
- 消息支持长文本自动分段发送（微信 2000 字符限制）
- 支持"正在输入"状态指示
- 登录凭证和游标状态持久化存储

## 用户交互流程（简版）

1. 点击 Add Project，选择工作目录
2. 在项目下点击 New Chat，选择 Agent 类型并创建 session，建立连接
3. 输入消息，接收流式响应/工具事件
4. 如遇权限请求，在弹窗中选择策略（可勾选"始终允许"）
5. 通过右侧面板的 **Files** 标签浏览文件树，点击文件在详情视图预览；切换到 **Terminal** 标签创建和使用终端
6. 可选：开启 WebUI 远程访问或连接微信 iLink

## 数据与安全边界

- 数据根可配置：环境变量 `FELLO_DATA_ROOT` 优先于 `~/.fellorc`，其次是默认 `~/.fello`；桌面端可在「设置 → 高级」中修改，保存后需重启生效，且不会自动搬迁已有数据
- 本地保存：项目与会话元数据（`~/.fello/projects/` 下）、项目级持久记忆（`~/.fello/projects/<project_id>/memory.json`）、全局配置文件（`~/.fello/settings.json`）、API Agent 会话状态（`~/.fello/api-agents/` 下）、iLink 凭证（`~/.fello/ilink/` 下）、自动化任务数据（`~/.fello/automations/` 下）、个人助理数据与工作区（`~/.fello/assistants/`、`~/.fello/workspaces/__assistant__<id>__/`）
- 完整对话事件日志（在会话目录下的 `messages.jsonl` 或 `history.jsonl` 文件中）
- 渲染进程无 Node 直连能力，系统能力均通过受限 IPC 进入主进程

## 运行环境

- Node.js（Electron 主进程运行时）
- Electron（桌面容器）
- React + Vite（渲染层）
- ACP Server：`kiro-cli acp`（Stdio Agent）
- OpenAI 兼容 API 服务（API Agent）
- 数据根：默认 `~/.fello/`，可通过环境变量 `FELLO_DATA_ROOT` 或 `~/.fellorc` 更改（见 [数据根](./data-root.md)）
