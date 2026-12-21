# 技术选型

## 运行时与应用框架

| 层级 | 技术 | 版本 | 说明 |
| --- | --- | --- | --- |
| 桌面容器 | Electron | ^43.8.4 | 承载桌面窗口、菜单、系统能力调用 |
| 主进程运行时 | Node.js | 跟随 Electron | 执行 Agent、FS、PTY、IPC handlers |
| 前端框架 | React / React DOM | ^19.3.1 | Renderer UI 构建 |
| 构建工具 | electron-vite | ^6.0.0 | 一体化构建 main/preload/renderer |
| Renderer Bundler | Vite | ^8.3.5 | 开发 HMR 与生产构建 |
| 语言 | TypeScript | ^7.0.2 | 主渲染全链路类型系统 |

## AI / LLM 集成

| 技术 | 版本 | 说明 |
| --- | --- | --- |
| @agentclientprotocol/sdk | ^2.0.2 | ACP 客户端 SDK，负责 Agent 通信协议（默认入口为 stable v1，unstable 特性从 `/unstable` 导入） |
| @ai-sdk/openai-compatible | ^3.0.80 | OpenAI 兼容 API 客户端（Vercel AI SDK，Chat Completions 协议） |
| @ai-sdk/open-responses | ^2.0.91 | OpenAI Responses API 客户端（Vercel AI SDK，`open-responses` 协议） |
| ai | ^7.0.155 | Vercel AI SDK，streamText/generateText 驱动 API Agent |
| @modelcontextprotocol/sdk | ^1.32.2 | MCP SDK，负责与 Model Context Protocol 服务通信 |
| @ai-sdk/mcp | ^2.0.86 | AI SDK MCP 集成，将 MCP 工具转换为 AI SDK tools |

## 协议与进程通信

| 技术 | 版本 | 说明 |
| --- | --- | --- |
| NDJSON over stdio | - | 主进程与 Stdio Agent 的传输层 |
| NDJSON over Streams | - | 主进程与 API Agent（进程内）的传输层 |
| Electron IPC | 内置 | `ipcMain.handle` + `ipcRenderer.invoke` 请求响应 |
| contextBridge | 内置 | preload 暴露受限 API，隔离渲染层权限 |
| WebSocket | 内置 | WebUI 远程访问时的 IPC 降级传输层 |

## UI 与交互层

| 技术 | 版本 | 说明 |
| --- | --- | --- |
| Tailwind CSS | ^4.3.3 | 原子化样式体系 |
| react-router-dom | ^7.18.5 | 客户端路由控制 (HashRouter) |
| @base-ui/react | ^1.9.0 | 基础无样式交互 primitives（shadcn 基座） |
| shadcn | ^4.23.0 | 项目内 UI 基础组件生成与组合 |
| Lucide React | ^1.62.0 | 图标系统 |
| i18next + react-i18next | ^26.5.11 / ^17.1.9 | 前端多语言 (i18n) 解决方案 |
| react-resizable-panels | ^4.15.0 | 主视图左右分栏可拖拽布局 |
| react-mentions | ^4.4.10 | 输入框文件提及（`#` 触发） |
| @dnd-kit/core + sortable | ^6.3.1 / ^10.0.0 | 文件树拖拽排序 |
| class-variance-authority | ^0.7.1 | 组件变体管理 |
| clsx + tailwind-merge | ^2.1.1 / ^3.7.0 | className 拼接与冲突消解 |
| tw-animate-css | ^1.4.0 | 动画样式工具 |
| sonner | ^2.0.8 | Toast 消息提示组件 |
| next-themes | ^0.4.6 | 主题切换与感知 |
| use-stick-to-bottom | ^1.1.6 | 聊天区吸附底部（ResizeObserver + 速度弹簧动画，自动区分用户滚动与程序滚动） |

## 终端与开发工作区能力

| 技术 | 版本 | 说明 |
| --- | --- | --- |
| node-pty | ^1.1.0 | 主进程 PTY 创建、输入输出、resize |
| @xterm/xterm | ^6.0.0 | Renderer 终端渲染 |
| @xterm/addon-fit | ^0.11.0 | xterm 自适应容器尺寸 |
| @xterm/addon-web-links | ^0.12.0 | xterm 链接识别 |
| @parcel/watcher | ^2.6.0 | 文件系统监控 |
| Fuse.js | ^7.5.0 | 文件提及与文件面板模糊搜索（`searchFiles`） |
| web-tree-sitter | ^0.27.1 | WASM tree-sitter 绑定，用于文件大纲解析（File Outline Worker） |
| sharp | ^0.35.5 | 图片处理（metadata/thumbnail/resize/convert），Toolbox 模块使用 |
| qr-image | ^3.2.0 | QR 码生成（Toolbox `image_qrcode` 工具） |
| ffmpeg（系统命令，非 npm 依赖） | - | 音频文件解码为 16k/mono/s16le PCM（Toolbox `audio_transcribe` 工具）、合成结果编码为 mp3（Toolbox `text_to_speech` 工具的 `format: "mp3"`，wav 输出不依赖它）；不随应用打包，缺失时提示安装 |
| proxy-agent | ^8.0.2 | HTTP/HTTPS 代理支持，为 Agent API 请求提供代理 |
| undici | ^7.29.1 | 现代 HTTP 客户端，配合 proxy-agent 实现代理 |
| guarded-fetch | ^0.3.0 | 带 SSRF / DNS rebinding 防护的 fetch，用于 MCP OAuth 的跨域授权服务器请求 |

## 状态管理与数据组织

| 技术 | 版本 | 说明 |
| --- | --- | --- |
| Zustand | ^5.0.16 | 全局 store，按 session 分桶维护消息/usage/tool 状态 |
| JSON 文件持久化 | - | 本地保存会话元数据与历史（NDJSON） |
| ACP session replay | - | 历史事件可由本地文件或 Agent 服务端重放恢复 |
| es-toolkit | ^1.53.0 | 通用工具函数库 |
| zod | ^4.6.7 | 运行时类型校验 |

## Markdown 与代码展示

| 技术 | 版本 | 说明 |
| --- | --- | --- |
| streamdown | ^2.7.1 | 流式 Markdown 渲染 |
| @streamdown/cjk | ^1.0.4 | CJK 中日韩字符优化扩展 |
| @streamdown/math | ^1.0.3 | 数学公式扩展 |
| @streamdown/mermaid | ^1.0.3 | Mermaid 图表扩展 |
| @pierre/diffs | ^1.6.2 | 代码 Diff 双栏/单栏对比视图 + 代码高亮（内置 shiki） |
| remark-breaks | ^4.0.0 | Markdown 换行支持 |

## 文档预览

| 技术 | 版本 | 说明 |
| --- | --- | --- |
| @silurus/ooxml | ^0.89.6 | Office 文档预览（DOCX/PPTX/XLSX）统一渲染库 |
| pdfjs-dist | ^6.3.299 | PDF 文档预览渲染 |

## 工程质量与规范执行

| 技术 | 版本 | 说明 |
| --- | --- | --- |
| oxlint | ^1.90.0 | 静态检查 |
| oxfmt | ^0.75.0 | 代码格式化 |
| TypeScript tsc | ^7.0.2 | 双配置类型检查（renderer + node） |
| electron-builder | ^26.18.1 | 应用打包与分发 |
| electron-updater | ^6.8.12 | 自动更新支持 |
| mime-types | ^3.0.2 | MIME 类型检测 |
| yaml | ^2.9.1 | YAML 解析 |
