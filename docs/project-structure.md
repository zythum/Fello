# 项目结构

## 源码目录总览

```
fello/
├── src/
│   ├── server/                       # 独立 Node.js 服务器入口
│   │   ├── main.ts                   # 薄入口：设置 process.*Path + 解析 CLI + 校验数据根 → 动态 import app.ts
│   │   ├── cli.ts                    # 命令行参数（-p / -t / -v / -h），-h/-v 在数据根校验前生效
│   │   ├── app.ts                    # 业务主体：无 Electron 版本，纯 Node 启动 backend + WEBUI
│   │   ├── env.ts                    # 服务器环境变量配置
│   │   └── global.d.ts               # 服务器全局类型声明
│   ├── agents/                       # Agent 会话逻辑（框架无关，主进程使用）
│   │   ├── api-agent.ts                  # API Agent 共享实现（ACP Agent 接口：会话/历史/工具/Token）
│   │   ├── openai-compatible-agent.ts    # Chat Completions 协议实现（子类）
│   │   ├── open-responses-agent.ts       # Open Responses 协议实现（子类）
│   │   ├── api-language-model.ts         # API Agent 模型实例类型别名（收窄 LanguageModel）
│   │   ├── session-state.ts              # 会话状态创建（ACP tools + MCP tools + 权限记忆）
│   │   ├── storage.ts                    # API Agent 会话持久化（session.json + history.jsonl）
│   │   ├── acp-client-tools.ts           # ACP 客户端工具集工厂
│   │   ├── mcp-tools.ts                  # MCP 会话工具集工厂（OAuth 能力由 backend 注入的 McpOAuthAdapter 提供）
│   │   ├── agent-client-proxy.ts         # ACP Client 能力代理
│   │   ├── subagent-tool.ts              # 子代理工具与执行协调
│   │   ├── image-tools.ts                # ImageRead / ImageAnalysis（共用逻辑在 shared/node/image-vision.ts）
│   │   ├── session-title-tool.ts         # SetSessionTitle 工具与标题 system prompt
│   │   ├── permission.ts                 # 权限记忆系统（"始终允许"）
│   │   ├── system-prompts.ts            # 基础系统提示词
│   │   └── utils.ts                     # ContentBlock 转换工具
│   │
│   ├── assistant/                   # 个人助理运行时（主进程使用，不依赖 Electron）
│   │   ├── config.ts                # 助理配置、目录布局、创建/更新/删除
│   │   ├── storage.ts               # config/session/chat/memory 持久化与分段
│   │   ├── assistant-agent.ts       # 进程内 ACP Agent：prompt 循环、工具、Dream 调度
│   │   ├── dream.ts                 # 记忆沉淀：结构化日记 + 长期记忆
│   │   ├── diary-query.ts           # 日记检索子代理与 diary_query 工具
│   │   ├── current-time-tool.ts     # current_time 工具
│   │   ├── note-tool.ts             # note_add / note_list / note_delete 工具
│   │   ├── ask-user-tool.ts         # ask_user 工具
│   │   ├── search-tool.ts           # grep / glob / file_outline 工具
│   │   ├── mcp-tools.ts             # 按助理配置懒连接 MCP（OAuth 同样经注入的 McpOAuthAdapter）
│   │   ├── image-tool.ts            # image_read / image_analysis 工具
│   │   ├── tool-updates.ts          # 工具调用状态回传
│   │   ├── output-limits.ts         # 工具输出的 300KB 预算与按行/按字节截断
│   │   ├── filesystem-tool.ts       # fs_* 工具
│   │   ├── reminders/               # 提醒存储、定时器与工具
│   │   └── worker/                  # worker_* 工具与类型
│   │
│   ├── backend/                      # Node.js 后端逻辑与系统能力
│   │   ├── backend.ts                # IPC 总入口：工厂模块实例化、组装 backendHandlers
│   │   ├── types.ts                  # 共享类型（BackendContext / SendEventFn / EventListener / BackendRequestContext）
│   │   ├── bridge-connect.ts          # Agent Bridge 连接管理（ensureBridge/rekeyBridge/killBridge/killBridgesByAgent/clearAll/setBroadcast）
│   │   ├── ask-user.ts               # askUser 通用机制（请求/响应/超时/路由注册）
│   │   ├── share-to-user.ts          # shareToUser 文件分享（iLink 媒体队列）
│   │   ├── terminal.ts               # PTY 终端管理（创建/销毁/resize/输出）
│   │   ├── inference.ts              # 无头一次性推理原语（供 automation 使用）
│   │   ├── serve-file.ts             # 安全文件服务（路径穿越防护、MIME 检测、Range 分片）
│   │   ├── proxy.ts                  # HTTP/HTTPS 代理配置（undici + proxy-agent）
│   │   ├── mcp-oauth/                # 远程 MCP Server 的 OAuth 授权（flow / provider / credentials / fetch / retry / adapter，详见 docs/mcp-oauth.md）
│   │   ├── session/                  # 会话生命周期模块
│   │   │   ├── index.ts              # 会话管理（new/load/sendPrompt/cancel/delete）
│   │   │   ├── mcp-config.ts         # MCP Server 配置构建（按 features 注入内置 MCP）
│   │   │   └── notifications.ts      # 通知合并、广播、iLink 转发、tool_call 状态追踪
│   │   ├── assistant/                # 个人助理运行时管理
│   │   │   ├── index.ts              # AssistantManager / 每助理 runtime、状态、唤醒队列、通知持久化
│   │   │   └── worker/               # WorkerManager + worker 记录/转写存储
│   │   ├── project/                  # 项目管理模块
│   │   │   ├── index.ts              # 项目 CRUD + 组合 filesystem/git
│   │   │   ├── filesystem.ts         # 文件系统操作（搜索/读写/目录遍历）
│   │   │   └── git.ts                # Git 状态查询与 HEAD 文件读取
│   │   ├── filesystem.ts             # FilesystemModule：文件访问的唯一实现与助理运行时目录的写保护，供助理 fs_*、ACP 读写、EditFile 共用
│   │   ├── feature-modules.ts        # FeatureModules：与 Feature 标志一一对应的内置模块实例
│   │   ├── search/                   # 搜索模块
│   │   │   ├── index.ts              # 搜索入口 + Socket 路由注册
│   │   │   ├── ripgrep.ts            # 基于 ripgrep worker 的代码搜索
│   │   │   └── file-outline.ts       # 基于 tree-sitter WASM 的文件大纲
│   │   ├── automation/               # 自动化任务计划模块
│   │   │   ├── index.ts              # 调度器 + 执行器 + Schedule/Task CRUD（工厂函数）
│   │   │   └── store.ts              # 文件持久化层（Schedule/Task CRUD，基于 ~/.fello/automations/）
│   │   ├── agent/                    # Agent 连接与进程管理
│   │   │   ├── agent-bridge.ts           # Agent 连接封装（类型路由、生命周期管理）
│   │   │   ├── agent-terminal-manager.ts # Agent 专属终端进程管理
│   │   │   ├── base-agent.ts             # AgentProcess 统一接口
│   │   │   ├── stdio-agent.ts            # Stdio Agent 进程 spawn（child_process）
│   │   │   ├── api-agent.ts              # API Agent 进程内启动（按 provider 选协议实现）
│   │   │   ├── resolve-agent-info.ts     # Agent 配置解析（Stdio/API 类型校验）
│   │   │   └── model-catalog.ts          # Agent 模型候选（/models 实拉 + 最近会话快照）
│   │   ├── config/                   # 配置层：数据根 + 指针文件（懒解析）
│   │   │   ├── config.ts             # 统一出口（只导出懒解析模块）
│   │   │   ├── data-root.ts          # 数据根解析 + 切换校验/写入（env > ~/.fellorc > 默认）
│   │   │   └── fello-rc.ts           # ~/.fellorc 解析、模板渲染与原子写入
│   │   ├── storage/                  # 持久化管理模块
│   │   │   ├── index.ts              # 统一入口：组合设置与项目/会话 CRUD + 消息/终端日志
│   │   │   ├── constant.ts           # 共享路径常量（由解析后的数据根派生）
│   │   │   ├── prepare.ts            # 启动时创建基础目录（只自动创建默认根）
│   │   │   ├── settings.ts           # 全局设置读写（agents/mcpServers/theme/i18n/ilink/snippets）
│   │   │   └── project-session.ts    # 项目与会话元数据 CRUD + 内存缓存
│   │   ├── file-routes.ts            # 统一文件 URL 路由（project/share/automation 三种类型）
│   │   ├── utils.ts                  # 后端工具函数（extractErrorMessage）
│   │   ├── watcher.ts                # 文件系统监控（@parcel/watcher 封装）
│   │   ├── webui.ts                  # WebUI WebSocket 与 HTTP 服务端实现
│   │   ├── skills.ts                 # Skills 目录扫描、skills.sh / SkillHub 市场集成、路由注册
│   │   ├── memory.ts                 # 项目级持久记忆（语义查询/存储 + memo 事务管理）
│   │   ├── image-generation.ts       # 图片生成模块（OpenAI 兼容 API）
│   │   ├── toolbox.ts                # 通用工具箱（编码/哈希/时间/UUID/随机数/图片处理/QR 码/音频转写）
│   │   ├── temp-cleaner.ts           # temp/ 清理器（按时间与大小；启动时与每小时一次，退出不清理）
│   │   ├── speech/                   # 语音（识别 + 合成）
│   │   │   ├── asr-manager.ts        # 实时 ASR 会话生命周期（start/frame/stop/closeAll）
│   │   │   ├── asr-config.ts         # Provider 配置 → unified-realtime-asr 的 ASRConfig 映射
│   │   │   ├── tts-manager.ts        # 无状态 TTS 转发（一句话 sendText + flush，音频回传渲染层）
│   │   │   ├── tts-config.ts         # Provider 配置 → unified-realtime-asr 的 TTSConfig 映射
│   │   │   ├── util.ts               # 两个方向共用的凭证读取与报错工具
│   │   │   ├── ffmpeg.ts             # 系统 ffmpeg 定位 + 解码为 16k/mono/s16le PCM
│   │   │   └── transcribe.ts         # 音频文件转文字（ffmpeg 解码 → 实时 ASR → 文本）
│   │   ├── socket-server.ts          # 本地 Socket HTTP 服务器 + 跨平台路径生成
│   │   ├── i18n.ts                   # 后端多语言初始化
│   │   ├── locales/                  # 后端多语言 JSON 字典
│   │   │   ├── en.json
│   │   │   └── zh-CN.json
│   │   └── ilink/                    # 微信 iLink 集成
│   │       ├── index.ts              # iLink 模块工厂（状态管理、命令路由、消息转发）
│   │       ├── ilink-bridge.ts       # iLink 连接管理、QR 登录、消息收发
│   │       ├── ilink-client.ts       # iLink REST API 客户端
│   │       └── ilink-crypto.ts       # iLink 加密工具
│   │
│   ├── electron/                     # Electron 主进程
│   │   ├── main.ts                   # 薄入口：崩溃兜底 + ready 前注册 + 数据根门禁 → 动态 import app.ts
│   │   ├── app.ts                    # 业务主体：窗口、菜单、IPC、系统对话框、自动更新
│   │   ├── data-root-gate.ts         # 数据根不可用时的原生恢复对话框
│   │   ├── crash-log.ts              # 崩溃留痕（~/.fello-crash.log）与启动失败弹窗
│   │   ├── updater.ts                # 自动更新逻辑
│   │   ├── env.ts                    # 环境变量配置
│   │   └── global.d.ts               # Electron 全局类型声明
│   │
│   ├── scripts/                      # 构建脚本入口（preload + MCP 子进程 + Worker 子进程）
│   │   ├── electron-preload/
│   │   │   └── preload.ts            # contextBridge 暴露 window.fello.invoke/on/off
│   │   ├── mcp-skills/
│   │   │   └── server.ts             # Skills MCP server
│   │   ├── mcp-ask-user/
│   │   │   └── server.ts             # Ask User MCP server
│   │   ├── mcp-search/
│   │   │   └── server.ts             # Search MCP server（grep/glob/file_outline）
│   │   ├── mcp-share-to-user/
│   │   │   └── server.ts             # Share-to-User MCP server
│   │   ├── mcp-memory/
│   │   │   └── server.ts             # Memory MCP server（memory_query/memory_store）
│   │   ├── mcp-memo/
│   │   │   └── server.ts             # Memo MCP server（事务性记忆条目管理）
│   │   ├── mcp-image-generation/
│   │   │   └── server.ts             # Image Generation MCP server
│   │   ├── mcp-toolbox/
│   │   │   └── server.ts             # Toolbox MCP server（编码/哈希/时间/UUID/图片处理/QR 码/音频转写）
│   │   ├── worker-ripgrep/
│   │   │   └── worker.ts             # Ripgrep Worker 子进程
│   │   └── worker-file-outline/
│   │       └── worker.ts             # File Outline Worker 子进程（tree-sitter WASM）
│   │
│   ├── shared/                       # 前后端共享类型与常量
│   │   ├── schema.ts                 # 主渲染通信协议（请求/事件类型）与持久化接口定义
│   │   ├── constants.ts              # 共享常量（Feature 列表、i18n key 映射等）
│   │   ├── assistant.ts              # 助理 workspace 的虚拟 project id
│   │   ├── filesystem.ts             # FilesystemModule 接口、选项与结果类型，EditFile 扩展请求（_fello/fs/edit_text_file）
│   │   ├── acp-error.ts              # normalizeAcpError：还原 SDK 包装后的错误文本
│   │   ├── node/                     # 依赖 Node 模块的共享代码（渲染端不得导入）：path-utils.ts（resolveUserPath、toPosixPath、isInsidePath、samePath、realpathOrSelf、resolveSafePath）、image-vision.ts（读图共用逻辑）、mcp-media.ts（MCP 媒体存盘）、mcp-image-inbox.ts（MCP 图片的待注入收件箱）、mcp-oauth-adapter.ts（agents / assistant 使用的 MCP OAuth 接口，由 backend 注入实现）、temp-dir.ts（temp 目录的创建与刷新、清理上限与提示词文案）、tool-title.ts / shell-title.ts（工具调用标题，含 `purpose` 的清洗）
│   │   ├── reminder.ts               # 提醒触发时间与 cron 工具
│   │   ├── model-id.ts               # modelIdTemplate 的 {field} 占位符替换
│   │   ├── session-title.ts          # 会话标题规范化 + resolveSessionTitle（用户标题优先）
│   │   └── zod/                      # 共享 Zod schema
│   │       ├── tool-purpose-schema.ts     # 工具可选参数 purpose 的 schema（shell / file / search）
│   │       ├── mcp-ask-user-schema.ts
│   │       ├── mcp-skills-schema.ts
│   │       ├── mcp-search-schema.ts       # Search MCP 工具请求与响应
│   │       ├── mcp-share-to-user-schema.ts # Share-to-User MCP 请求与响应
│   │       ├── mcp-memory-schema.ts       # Memory MCP 工具请求与响应
│   │       ├── mcp-memo-schema.ts         # Memo MCP 工具请求与响应
│   │       ├── mcp-image-generation-schema.ts # Image Generation MCP 请求与响应
│   │       ├── mcp-toolbox-schema.ts      # Toolbox MCP 工具请求与响应
│   │       ├── worker-ripgrep-schema.ts    # Ripgrep Worker IPC 数据结构
│   │       └── worker-file-outline-schema.ts # File Outline Worker IPC 数据结构
│   │
│   └── mainview/                     # Renderer（React SPA）
│       ├── App.tsx                   # 根组件，订阅全局事件，挂载路由与全局上下文
│       ├── router.tsx                # 路由配置 (基于 react-router-dom HashRouter)
│       ├── main.tsx                  # React 挂载入口
│       ├── index.css                 # 全局样式与主题变量
│       ├── index.html                # renderer HTML 模板
│       ├── backend.ts                # request + subscribe 封装，并处理 WebUI 的 WebSocket 降级
│       ├── electron.ts               # 纯客户端专属原生系统交互 API 封装，屏蔽 WebUI 的调用
│       ├── global.d.ts               # window.fello 类型声明
│       ├── store.ts                  # Zustand store（按 session 分桶，含 iLink 状态）
│       ├── i18n.ts                   # i18next 多语言配置初始化
│       │
│       ├── locales/                  # 多语言 JSON 字典文件
│       │   ├── en.json
│       │   └── zh-CN.json
│       │
│       ├── lib/
│       │   ├── clipboard.ts              # 剪贴板工具（HTTP fallback + 粘贴检测）
│       │   ├── session-state-reducer.ts  # ACP 事件解析器，将 SessionUpdate 转换为 ChatMessage
│       │   ├── session-selectors.ts      # Zustand 细粒度选择器 Hooks（避免不必要的重渲染）
│       │   ├── use-pending-submit.ts     # 待发送队列的 backend 同步 / 入队 / 取消
│       │   ├── shiki-preload.ts          # Shiki 代码高亮预加载（@pierre/diffs 内置）
│       │   ├── chat-message.ts           # 多态消息类型定义与 ContentBlock 鉴别器
│       │   ├── file-url.ts              # 文件 URL 解析（Electron/WebUI 环境适配）
│       │   ├── viewport.ts               # 窄屏断点（<768px）判断与订阅 Hook
│       │   ├── sidebar-layout.ts         # 侧栏是否内联占位（窄屏抽屉不占位）
│       │   ├── regexp.ts                 # 正则表达式工具
│       │   ├── terminal-manager.ts       # 终端输出管理器
│       │   └── utils.ts                  # cn()、formatSessionTime 等工具函数
│       │
│       ├── components/
│       │   ├── automation/           # 自动化任务管理页面
│       │   │   ├── automation.tsx        # 计划列表页（创建/编辑/删除/触发）
│       │   │   ├── common/
│       │   │   │   ├── cron-editor.tsx       # Cron 表达式编辑器（含预设）
│       │   │   │   └── setting-dialog.tsx    # 计划配置弹窗（Agent/Prompt/Features/MCP）
│       │   │   ├── schedule/
│       │   │   │   └── schedule.tsx          # 计划详情页（含可调整大小的任务历史面板）
│       │   │   └── task/
│       │   │       └── task.tsx              # 任务详情（产物目录作为虚拟 project，复用 components/files）
│       │   ├── chat-bubbles/          # 各类消息气泡（独立顶级目录）
│       │   │   ├── agent-bubble.tsx
│       │   │   ├── subagent-bubble.tsx
│       │   │   ├── user-bubble.tsx
│       │   │   ├── system-bubble.tsx
│       │   │   ├── tool-bubble.tsx
│       │   │   ├── thinking-bubble.tsx
│       │   │   ├── plan-bubble.tsx
│       │   │   ├── message-bubble.tsx
│       │   │   └── base-bubble.tsx
│       │   ├── assistant/            # 个人助理页面
│       │   │   ├── assistant.tsx     # 助理页面布局 (状态订阅 / detail / panel / 初始化遮罩)
│       │   │   ├── chat/             # 助理聊天列 (对应 session/chat)
│       │   │   │   ├── chat.tsx      # header + Dream 提示 + ChatArea + 输入区 + Ask User
│       │   │   │   ├── chat-header.tsx # 名称 / 状态 / 用量 / 助理配置 Popover
│       │   │   │   └── chat-input.tsx# 输入框、草稿、发送/停止、模型与思考等级
│       │   │   ├── worker-status.ts  # worker 状态配色与兜底文案
│       │   │   ├── detail/           # 助理详情视图
│       │   │   │   ├── diary-detail.tsx
│       │   │   │   ├── memory-detail.tsx
│       │   │   │   └── worker-detail.tsx
│       │   │   └── panel/            # 助理右侧面板
│       │   │       ├── panel.tsx
│       │   │       ├── calendar-panel/
│       │   │       └── worker-panel/
│       │   ├── chat/                 # 会话与个人助理共用的聊天组件
│       │   │   ├── chat-area.tsx     # 消息流渲染与滚动控制
│       │   │   ├── chat-textarea.tsx # 输入区公共外壳 (MentionsInput、#/@ 建议面板、工具栏)
│       │   │   ├── pending-submit.tsx # 输入框内的待发送列表 (取消 / 附件数量)
│       │   │   ├── chat-ask-user-dialog.tsx # Ask User 弹窗
│       │   │   └── chat-timeline.tsx # 聊天时间线导航
│       │   ├── files/                # 文件浏览（会话 / 个人助理 / 自动化任务共用）
│       │   │   ├── detail/            # 文件详情（会话 / 个人助理 / 自动化任务共用）
│       │   │   │   ├── file-detail.tsx    # 文件详情入口 (根据文件类型分发到子目录)
│       │   │   │   ├── file-types.ts      # 文件类型判断工具
│       │   │   │   ├── common/            # 共享组件与 Hook
│       │   │   │   │   ├── use-file.ts        # 文件加载 Hook
│       │   │   │   │   └── file-view-tabs.tsx # 文件视图标签切换
│       │   │   │   ├── conversation-detail/ # 自动化对话快照 (.fello-conversation.json)
│       │   │   │   ├── code-detail/       # 代码文件预览
│       │   │   │   │   ├── code-detail.tsx    # 代码高亮展示
│       │   │   │   │   ├── search-bar.tsx     # 文件搜索条
│       │   │   │   │   └── use-file-search.ts # 文件搜索 Hook
│       │   │   │   ├── image-detail/      # 图片预览
│       │   │   │   │   └── image-detail.tsx
│       │   │   │   ├── media-detail/      # 音频 / 视频预览（内嵌播放器）
│       │   │   │   │   └── media-detail.tsx
│       │   │   │   ├── markdown-detail/   # Markdown 富文本预览
│       │   │   │   │   └── markdown-detail.tsx
│       │   │   │   ├── pdf-detail/        # PDF 文档预览
│       │   │   │   │   └── pdf-detail.tsx
│       │   │   │   ├── docx-detail/       # DOCX 文档预览
│       │   │   │   │   └── docx-detail.tsx
│       │   │   │   ├── xlsx-detail/       # Excel 文档预览
│       │   │   │   │   └── xlsx-detail.tsx
│       │   │   │   ├── pptx-detail/       # PPTX 演示文稿预览
│       │   │   │   │   └── pptx-detail.tsx
│       │   │   │   ├── html-detail/       # HTML 预览（含沙盒 iframe）
│       │   │   │   │   └── html-detail.tsx
│       │   │   │   └── fallback-detail/   # 不支持类型的降级展示
│       │   │   │       └── fallback-detail.tsx
│       │   │   ├── panel/             # 文件面板（会话 / 个人助理共用）
│       │   │   │   └── file-panel.tsx    # 文件树状态与操作、文件搜索、重命名、拖拽移动、外部文件夹导入
│       │   │   ├── search/            # 文件面板搜索模式（头部 / 扁平结果 / 防抖 hook）
│       │   │   │   ├── file-search-header.tsx
│       │   │   │   ├── file-search-results.tsx
│       │   │   │   └── use-file-panel-search.ts
│       │   │   └── tree/              # 文件树展示层 (状态与操作由 file-panel 注入)
│       │   │       ├── file-tree.tsx     # 树容器 + 根目录落点
│       │   │       ├── tree-item.tsx     # 行组件 (内联重命名、git 标记、右键菜单)
│       │   │       ├── tree-utils.ts     # 节点查找与路径工具
│       │   │       ├── git-status.ts     # git 状态徽标
│       │   │       ├── constants.ts      # 根目录落点标记
│       │   │       └── types.ts          # TreeNode / actions 类型
│       │   ├── session/              # 会话主工作区相关组件
│       │   │   ├── chat/             # 会话专属聊天外壳
│       │   │   │   ├── chat.tsx      # 聊天主容器（含 ChatHeader）
│       │   │   │   ├── chat-header.tsx # 会话头部 (Agent Badge, 标题, MCP菜单, 刷新)
│       │   │   │   └── chat-input.tsx# 底部输入框 (文件拖拽、提及、发送)
│       │   │   ├── session.tsx       # 主工作区布局 (ResizablePanelGroup 三栏: Chat + Detail + Panel)
│       │   │   ├── panel/            # 右侧标签面板
│       │   │   │   ├── panel.tsx         # 带标签的面板容器 (Files / Terminal 切换)
│       │   │   │   └── terminal-panel/
│       │   │   │       └── terminal-panel.tsx # 垂直终端列表 (创建/删除/切换)
│       │   │   └── detail/           # 详情视图 (嵌入左侧聊天区域)
│       │   │       ├── detail.tsx         # 详情视图容器 (根据类型分发)
│       │   │       └── terminal/
│       │   │           └── terminal-detail.tsx # 终端详情展示 (xterm.js 全尺寸)
│       │   ├── sidebar/              # 左侧边栏及附属组件
│       │   │   ├── sidebar.tsx       # 侧边栏壳：数据、展开状态、键盘导航、弹层编排（窄屏由 Sheet 抽屉包裹）
│       │   │   ├── project-tree.tsx  # 项目与会话树（右键菜单、hover 卡片、拖入添加项目）
│       │   │   ├── assistant-section.tsx # 个人助理分区（重命名/启停/删除/微信活跃）
│       │   │   ├── assistant-hover-details.tsx # 个人助理 hover 卡片详情
│       │   │   ├── sidebar-nav.tsx   # 顶部固定导航（欢迎 / Skills / 自动化）
│       │   │   ├── row-status.tsx    # 会话 / 助理行状态图标
│       │   │   ├── new-session-dialog.tsx # 新建会话弹层（Agent / 权限 / Features / MCP）
│       │   │   ├── new-assistant-dialog.tsx # 新建个人助理弹层
│       │   │   ├── rename-session-dialog.tsx # 会话重命名弹层（用户标题 / 自动标题回落提示）
│       │   │   ├── sidebar-constants.ts # hover id / 拖拽 MIME / 导航项类型
│       │   │   ├── sidebar-types.ts  # hover 与键盘导航的共享类型
│       │   │   ├── sidebar-utils.ts  # 相对时间 / 错误信息工具
│       │   │   └── update-card.tsx   # 侧边栏底部升级卡片（可用/下载进度/待重启）
│       │   ├── settings/             # 设置相关页面组件
│       │   │   ├── settings-layout.tsx          # 设置页侧边导航布局
│       │   │   ├── advanced/
│       │   │   │   └── settings-advanced.tsx        # 高级：数据根 / 配置文件 / 诊断
│       │   │   ├── general/
│       │   │   │   └── settings-general.tsx         # 通用设置
│       │   │   ├── agents/
│       │   │   │   ├── settings-agents.tsx          # Agents 配置页面
│       │   │   │   ├── settings-agent-stdio-dialog.tsx # Stdio Agent 配置弹窗
│       │   │   │   └── settings-agent-api-dialog.tsx    # API Agent 配置弹窗
│       │   │   ├── assistant/
│       │   │   │   ├── settings-assistant.tsx           # 全局开关 + worker 类型列表
│       │   │   │   └── settings-assistant-worker-dialog.tsx # worker 类型配置弹窗
│       │   │   ├── mcp/
│       │   │   │   ├── settings-mcp.tsx             # MCP Servers 配置页面（含 OAuth 授权状态徽标与授权 / 清除入口）
│       │   │   │   ├── settings-mcp-stdio-dialog.tsx    # Stdio MCP 配置弹窗
│       │   │   │   ├── settings-mcp-http-dialog.tsx     # HTTP MCP 配置弹窗（含 OAuth 开关）
│       │   │   │   └── settings-mcp-sse-dialog.tsx      # SSE MCP 配置弹窗（含 OAuth 开关）
│       │   │   ├── webui/
│       │   │   │   └── settings-webui.tsx           # WebUI 配置页面
│       │   │   ├── ilink/
│       │   │   │   └── settings-ilink.tsx           # 微信 iLink 配置页面
│       │   │   └── snippets/
│       │   │       ├── settings-snippets.tsx        # Snippets 管理页面
│       │   │       └── settings-snippet-dialog.tsx  # Snippet 编辑弹窗
│       │   │   ├── memory/
│       │   │   │   └── settings-memory.tsx          # 项目记忆管理页面
│       │   │   └── image-generation/
│       │   │       └── settings-image-generation.tsx # 图片生成 Provider 配置页面
│       │   ├── skills/               # Skills 管理页面
│       │   │   ├── skills-layout.tsx     # Skills 页侧边导航布局
│       │   │   ├── installed/
│       │   │   │   └── skills-installed.tsx  # 已安装 Skills 列表
│       │   │   ├── market/
│       │   │   │   └── skill-market.tsx       # 两个市场共用的搜索/安装页面
│       │   │   ├── skillhub/
│       │   │   │   └── skills-skillhub.tsx    # SkillHub 市场浏览与安装
│       │   │   └── skills-sh/
│       │   │       └── skills-skills-sh.tsx   # skills.sh 市场浏览与安装
│       │   ├── global/               # 全局浮层与菜单
│       │   │   ├── error-boundary.tsx           # 全局错误边界与异常提示
│       │   │   └── global-text-context-menu.tsx # 文本选中全局右键菜单
│       │   ├── providers/            # 全局上下文 Provider
│       │   │   ├── message.tsx       # 全局消息/Toast 提示管理
│       │   │   └── theme.tsx         # 基于 next-themes 的主题控制
│       │   ├── welcome/              # 欢迎页面
│       │   │   ├── welcome.tsx
│       │   │   ├── welcome.css
│       │   │   └── particle-background.tsx  # 粒子动画背景
│       │   ├── common/               # 通用业务组件
│       │   │   ├── agent-terminal-output.tsx    # Agent 终端输出渲染
│       │   │   ├── code-view.tsx               # 代码高亮展示（@pierre/diffs）
│       │   │   ├── code-compare-view.tsx        # 代码 Diff 对比视图（@pierre/diffs）
│       │   │   ├── file-icon.tsx               # 文件图标组件（按扩展名匹配图标）
│       │   │   ├── file-match-row.tsx          # 文件候选行（图标 + 名称 + 路径 + 匹配高亮，搜索/补全共用）
│       │   │   ├── autocomplete-input.tsx      # 通用输入增强（自由输入 + 候选下拉）
│       │   │   ├── model-combobox.tsx          # 模型输入（AutocompleteInput + Agent 模型候选）
│       │   │   ├── loading-state.tsx            # 加载 / 错误状态
│       │   │   ├── image-view.tsx              # 图片预览
│       │   │   ├── stream-markdown.tsx         # 流式 Markdown 渲染
│       │   │   ├── pdf-view.tsx                # PDF 文档预览
│       │   │   ├── docx-view.tsx               # DOCX 文档预览
│       │   │   ├── xlsx-view.tsx               # Excel 文档预览
│       │   │   ├── pptx-view.tsx               # PPTX 演示文稿预览
│       │   │   ├── use-search-highlight.ts     # 搜索高亮 Hook
│       │   │   └── pdf-worker-wrapper.ts       # PDF Worker 封装
│       │   ├── content-blocks/       # 多模态消息内容渲染组件
│       │   │   ├── content-blocks.tsx    # ContentBlock 路由器
│       │   │   ├── text-block.tsx        # 文本块
│       │   │   ├── image-block.tsx       # 图片块
│       │   │   ├── audio-block.tsx       # 音频块
│       │   │   ├── resource-block.tsx    # 资源块
│       │   │   ├── resource-link-block.tsx # 资源链接块
│       │   │   └── unsupported-block.tsx # 不支持类型降级
│       │   └── ui/                   # shadcn/base-ui 基础组件
│       │       ├── badge.tsx
│       │       ├── button.tsx
│       │       ├── card.tsx
│       │       ├── collapsible.tsx
│       │       ├── context-menu.tsx
│       │       ├── dialog.tsx
│       │       ├── dropdown-menu.tsx
│       │       ├── hover-card.tsx
│       │       ├── input.tsx
│       │       ├── resizable.tsx
│       │       ├── scroll-area.tsx
│       │       ├── select.tsx
│       │       ├── separator.tsx
│       │       ├── sheet.tsx
│       │       ├── sonner.tsx
│       │       ├── switch.tsx
│       │       ├── tabs.tsx
│       │       ├── textarea.tsx
│       │       └── tooltip.tsx
│
├── icons/                            # 应用图标资源
│   ├── icon.iconset/                 # macOS 多分辨率 iconset
│   └── fello_icon.png
├── tools/                            # 构建辅助脚本
│   ├── prepare-mac-icon.sh           # macOS 图标生成脚本
│   ├── prepare-npm-package.mjs       # npm 包打包脚本（生成 npm-package/ 目录）
│   └── download-tree-sitter-wasm.mjs # 下载 Search MCP 使用的 grammar WASM
├── docs/                             # 项目文档
├── .github/                          # GitHub CI/CD 配置
├── components.json                   # shadcn 生成配置
├── electron.vite.config.ts           # electron-vite 主配置
├── tsconfig.json                     # renderer TS 配置
├── tsconfig.node.json                # main/preload TS 配置
├── .oxfmtrc.json                     # 格式化配置
├── .oxlintrc.json                    # 静态检查配置
└── package.json
```

## 目录职责细化

### `src/agents`

- 框架无关的 Agent 会话逻辑，被主进程（backend）直接引用
- 实现 ACP Agent 接口（`ApiAgent`）
- 管理会话状态（ModelMessage 历史、工具集、权限记忆）
- 提供 API Agent 的持久化层（session.json + history.jsonl）
- 不直接依赖 `src/backend` 的逻辑（只允许引用 `backend/storage/constant` 的路径常量）；需要 backend 能力时由 backend 注入，例如 MCP OAuth 的 `McpOAuthAdapter`

### `src/assistant`

- 个人助理运行时：配置与持久化、进程内 ACP Agent、Dream、提醒、文件工具、Worker 工具与日记检索
- 由 `src/backend/assistant/` 管理生命周期，并通过伪 session id 接入会话 I/O 分派
- 完整机制见 [`docs/assistant.md`](./assistant.md)

### `src/backend`

- 面向系统能力的底层实现：文件系统、终端 PTY
- 工厂模式设计：`backend.ts` 创建 `BackendContext`（sendEvent + onEvent + storage），按层级实例化各 `createXxxModule()` 工厂：
  - `session/` — 会话生命周期（new/load/sendPrompt/cancel/delete）、通知广播、MCP 配置
  - `assistant/` — 个人助理管理器、每助理 runtime、状态广播、唤醒队列与 Worker 管理
  - `bridge-connect.ts` — Agent Bridge 连接管理（生命周期、状态广播、权限路由）
  - `ask-user.ts` — askUser 通用请求/响应/超时机制
  - `share-to-user.ts` — shareToUser 文件分享
  - `terminal.ts` — PTY 终端创建/销毁/resize
  - `ilink/index.ts` — iLink 微信连接、状态、命令路由与消息转发
  - `project/` — 项目 CRUD + 文件搜索/读写 + Git 状态
  - `search/` — ripgrep 搜索 + file-outline，并提供进程内的 grep / glob / fileOutline
  - `filesystem.ts` — FilesystemModule：文件读写编辑移动删除的统一实现与写保护
  - `speech/` — 语音（识别 + 合成）：`asr-manager.ts` 实时识别会话、`tts-manager.ts` 无状态合成转发，两个方向分别用 `asr-config.ts` / `tts-config.ts` 做 Provider 配置映射（共用 `util.ts` 的凭证与报错工具）；音频文件转写在 `transcribe.ts`，音频解码走系统 `ffmpeg`（`ffmpeg.ts`）
  - `mcp-oauth/` — 远程 MCP Server 的 OAuth 授权（见 [`docs/mcp-oauth.md`](./mcp-oauth.md)）
  - `inference.ts` — 无头推理原语（供 automation 使用）
  - `automation/` — 定时任务调度与执行
  - `serve-file.ts` — 安全文件服务（路径穿越防护、Range 分片流式返回）
- 负责 Agent 进程与会话生命周期管理（`agent/agent-bridge.ts`）
- Agent 进程 spawner：Stdio（child_process）和 API（in-process）
- Agent 配置解析：`agent/resolve-agent-info.ts`
- Agent 模型候选：`agent/model-catalog.ts`（API agent 实拉 `/models` 并合并手填列表；stdio agent 取最近会话快照）
- Agent 终端管理：`agent/agent-terminal-manager.ts`
- iLink 微信集成：连接管理、消息收发
- Skills 系统：目录扫描、skills.sh / SkillHub 市场集成、路由注册（`registerSkillsRoute`、`buildSkillsMcpServer`）
- 本地 Socket Server：`socket-server.ts`（`generateSocketPath()` 在 Unix-like 系统生成 socket 文件，在 Windows 生成命名管道）
- 通过 `src/shared/schema.ts` 保持主渲染层 API 契约稳定

### `src/electron`

- `main.ts` 是薄入口：装崩溃兜底、完成 `ready` 之前必须同步生效的注册（`fello://` scheme、`no-sandbox`），再经数据根门禁（`data-root-gate.ts`）动态 import `app.ts`；`app.ts` 承载全部业务逻辑，`crash-log.ts` 负责 `~/.fello-crash.log` 与启动失败弹窗
- Electron 应用生命周期与窗口管理
- 系统菜单、Dock 集成、系统对话框、Finder 定位等原生能力
- 注册由 `src/backend` 提供的 IPC 处理器
- `src/scripts/electron-preload/preload.ts` 负责安全地将 IPC 能力暴露给渲染进程

### `src/mainview`

- 纯前端视图与状态管理，依赖 `window.fello` 调用主进程能力
- 事件订阅统一在 `backend.ts`，避免组件直接绑定 Electron API
- 对于只存在于 Electron 桌面端的原生交互功能，需要封装在 `electron.ts` 中，并且组件中需要通过 `isWebUI` 变量对对应的触发 UI 元素进行隐藏，以兼容 WebUI 远端协作模式
- 页面逻辑围绕"项目 + 会话"展开，使用 `react-router-dom` 统一管理页面路由
- 聊天状态仍以 sessionId 隔离
- 会话界面采用三栏 `ResizablePanelGroup` 布局：左侧为聊天区域（可内嵌文件/终端详情视图），右侧为带标签的固定面板（Files / Terminal 标签页切换）。宽度 < 1000px 时自动进入紧凑模式，详情打开时隐藏聊天区域

## 数据根（运行时）

```
~/.fello/
├── settings.json                    # 全局设置
├── mcp-oauth/                       # MCP OAuth 凭证（<mcp_id>.json，权限 0o600）
├── sockets/                         # Unix-like 系统的 MCP IPC socket 文件
├── temp/                            # 临时文件目录（<session_id>/、assistant-<id>/ 等，由 temp 清理器清理）
├── assistants/                      # 个人助理数据
│   └── <assistant-id>/
│       ├── config.json              # 身份、来源 Agent、MCP、Dream 配置
│       ├── session/                 # 模型状态与历史
│       ├── chat/                    # UI 通知流分段
│       ├── memory/                  # memory.md 与 diary/
│       ├── reminders/               # reminders.json
│       └── workers/                 # Worker 记录、通知流与 turns.jsonl
├── workspaces/                      # 虚拟 project 工作区
│   └── __assistant__<assistant-id>__/  # 个人助理 workspace
├── automations/                     # 自动化任务数据
│   └── <schedule-id>/
│       ├── schedule.json            # 计划配置
│       └── tasks/
│           └── <task-id>/
│               ├── task.json        # 任务元数据（状态、时间、错误信息）
│               └── ...              # 任务产出文件（Agent 执行生成）
├── projects/                        # 项目数据（Stdio Agent 会话）
│   └── <project-id>/
│       ├── project.json
│       ├── memory.json               # 项目级跨会话持久记忆
│       └── sessions/
│           └── <session-id>/
│               ├── session.json
│               ├── messages.jsonl   # 历史会话流事件日志 (NDJSON)
│               └── terminals/       # 终端日志
│                   └── <terminal-id>.log
├── api-agents/                      # API Agent 会话数据
│   └── <agent-id>/
│       └── sessions/
│           └── <session-id>/
│               ├── session.json     # 会话状态（modelId, allowedToolKinds, contextUsedTokens）
│               └── history.jsonl    # 对话历史 (NDJSON ModelMessage)
└── ilink/                           # 微信 iLink 数据
    ├── credentials.json             # 登录凭证（加密存储）
    ├── cursor.json                  # 消息游标
    └── active-session.json          # 当前活跃会话 ID
```

`settings.json` 的持久化字段：

- `agents`: 以 Agent ID 为键的配置对象，支持 Stdio 与 OpenAI-compatible API 两种类型；对象内保存 `order`，读取为 IPC `SettingsInfo` 时转换为数组
- `mcpServers`: 以 MCP Server ID 为键的配置对象，支持 Stdio、HTTP 和 SSE 三种类型；对象内保存 `order`；HTTP / SSE 另有 `auth`（`"none" | "oauth"`，默认 `none`），凭证不在这里，见 `mcp-oauth/`
- `theme`: UI 主题配置（`theme_mode`: `"light" | "dark" | "system"`）
- `i18n`: 应用语言配置（`language`: string）
- `fileWatcher`: 文件监听配置（`enabled`: boolean）
- `ilink`: iLink 相关设置（`useOriginalImage`: `boolean`）
- `assistant`: 个人助理全局设置（`enabled`: boolean、`workerTypes`: `SettingAssistantWorkerType[]`）；每个助理自己的名称 / 来源 Agent / MCP / Dream 存在 `assistants/<id>/config.json`
- `editor`: 编辑器设置（`name`: `string`，如 `"code"`、`"cursor"`）
- `sound`: 音效设置（`volume`: `number`、`muted`: `boolean`、`theme`: `"soft" | "crisp"`）
- `snippets`: Snippets 列表，每项包含 `id`、`title`、`content` 字段
- `imageGeneration`: 图片生成 Provider 列表，每项包含 `id`、`name`、`provider`、`baseUrl`、`apiKey`、`model`、`active` 等字段

`project.json` 字段：

- `id`: 项目 ID（cwd 的 SHA1 哈希）
- `title`: 项目名称
- `cwd`: 项目工作目录
- `created_at`: 毫秒级时间戳

`session.json` 字段（API Agent 会话）：

- `modelId`: 当前使用的模型 ID
- `allowedToolKinds`: 已允许的工具权限列表
- `contextUsedTokens`: 上下文窗口已用 Token 数（可选，持久化后恢复用）

`session.json` 字段（Stdio Agent 会话）：

- `id`: 会话 ID（格式：`<agent_id>:<resume_id>`）
- `title`: Agent / 自动标题（首次消息兜底、API Agent 首轮生成，之后 Agent 可继续改写）
- `user_title`: 用户手动设置的标题（可选）；存在时 `SessionInfo.title` 取它，并冻结 Agent 的标题变更
- `agent_id`: 会话使用的 Agent ID
- `resume_id`: 底层 ACP 服务的真实会话 ID
- `project_id`: 所属项目 ID
- `cwd`: 会话工作目录
- `mcp_servers`: 启用的 MCP Server ID 列表
- `features`: 启用的 feature 列表
- `permission_mode`: 权限模式（`"ask"` 或 `"allow-all"`）
- `models`: 模型配置缓存
- `modes`: 模式配置缓存
- `thought_levels`: 思考级别配置缓存
- `initialize_info`: Agent 初始化信息缓存
- `created_at` / `updated_at`: 毫秒级时间戳
