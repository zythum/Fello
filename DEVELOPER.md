# Fello — Developer Guide / 开发者指南

**For users:** [README.md](./README.md) / [README.zh-CN.md](./README.zh-CN.md) and the [User Manual](./guides/en/README.md) / [用户手册](./guides/zh-CN/README.md).

**For developers:** this guide covers building, customizing, and contributing to Fello.

**使用者请阅读** [README.md](./README.md) / [README.zh-CN.md](./README.zh-CN.md) 与 [用户手册](./guides/zh-CN/README.md) / [User Manual](./guides/en/README.md)。

**开发者请阅读**本文档（构建、自定义与参与贡献）。

---

## Quick Start / 快速开始

```bash
# Install dependencies
# 安装依赖
npm install

# Launch in development mode
# 启动开发模式
npm run dev

# Build for production
# 构建生产版本
npm run build

# Package for your platform
# 打包为桌面应用
npm run pack:mac     # macOS
npm run pack:win     # Windows
npm run pack:linux   # Linux

# Package as npm package (headless server)
# 打包为 npm 包（无头服务器）
npm run pack:npm     # → npm-package/
```

> 💡 `npm install` 会通过 `postinstall` 自动下载 tree-sitter WASM 语法文件；如需手动下载可执行 `npm run download:grammars`。

---

## macOS Development Notifications / macOS 开发环境通知

Electron 42 及更高版本在 macOS 上使用 `UNNotification`。macOS 要求 Electron 应用具有有效代码签名，否则主进程的 `Notification.show()` 不会显示系统通知。

Electron npm 包自带的开发应用通常只有 linker ad-hoc signature。启动开发环境前，先退出正在运行的 Fello，然后在项目根目录执行：

```bash
codesign --force --deep --sign - node_modules/electron/dist/Electron.app
```

检查签名：

```bash
codesign -dv --verbose=4 node_modules/electron/dist/Electron.app 2>&1 \
  | grep -E 'Signature=|TeamIdentifier=|flags='
```

应看到真实的 ad-hoc 签名（`flags=0x2(adhoc)`），而不是 `0x20002(adhoc,linker-signed)`。之后启动开发环境：

```bash
npm run dev
```

开发环境的 Bundle ID 是 `com.github.Electron`，如果 macOS 之前拒绝过通知，可以重置通知权限后重新启动：

```bash
tccutil reset Notifications com.github.Electron
```

然后在 **系统设置 → 通知 → Electron** 中允许通知。每次重新安装或更新 `node_modules/electron` 后，都需要重新执行 `codesign` 命令。

Electron 生产包应使用项目发布流程中的有效 macOS 证书签名；上面的 ad-hoc 签名仅用于本地开发测试。

---

## Project Scripts / 常用脚本

| Script | Description / 说明 |
|--------|-------------------|
| `npm run dev` | Development with HMR / 带 HMR 的开发模式 |
| `npm run build` | Production build (includes server bundle) / 生产构建（含服务器 bundle） |
| `npm run preview` | Preview built app / 预览构建产物 |
| `npm run lint` | Lint with oxlint |
| `npm run typecheck` | TypeScript checking / TypeScript 类型检查 |
| `npm run format` | Format with oxfmt |
| `npm run format:check` | Check formatting with oxfmt, no write / 检查格式（不写入） |
| `npm run pack:npm` | Build npm package → `npm-package/` / 构建 npm 包 |
| `npm run pack:mac` / `pack:win` / `pack:linux` | Package desktop app / 打包桌面应用 |
| `npm run prepare:icon:mac` | Generate macOS app icons / 生成 macOS 应用图标 |
| `npm run download:grammars` | Download tree-sitter WASM grammars / 下载 tree-sitter WASM 语法文件 |

---

## How HMR Works / HMR 原理

`npm run dev` starts:

1. **Vite dev server** on `http://localhost:6234` with HMR enabled
2. **Electron** loads the renderer from the Vite dev server
3. React components update instantly without full page reload

Main/preload changes typically require restarting the dev process.

---

## Headless Server (npm package) / 无头服务器

Run Fello as a pure Node.js server — no Electron, no display required. Perfect for Linux servers or CI environments.
以纯 Node.js 服务器方式运行 Fello —— 无需 Electron、无需显示器，适合 Linux 服务器或 CI 环境。

```bash
# Via npx (no install needed)
# 通过 npx 直接运行（无需安装）
npx @zythum02/fello-server --port 9090 --token mysecret

# Or install globally
# 或全局安装
npm install -g @zythum02/fello-server
fello-server -p 9090 -t mysecret

# Package locally
# 本地打包
npm run pack:npm
cd npm-package
npm publish --access public
```

The server serves the same WEBUI frontend over HTTP/WebSocket, with full session/agent/file/terminal support.
服务器通过 HTTP/WebSocket 提供与桌面端相同的 WEBUI，支持完整的会话 / Agent / 文件 / 终端功能。

### WEBUI Authentication / WEBUI 认证

When accessing the WEBUI in a browser:

1. Visit the provided URL with `?token=xxx` (e.g. `http://192.168.1.100:9090/?token=abc123`)
2. The server validates the token and sets a **session cookie** (`fello_token`)
3. Subsequent requests (JS, CSS, WebSocket, project files) authenticate via cookie
4. Page requests (`/`) always require `?token=` in the URL — cookie alone is not accepted for initial page loads
5. The cookie is a session cookie (no `Max-Age`), cleared when the browser closes

This means each browser session needs the token URL once; refreshing the page works as long as the browser is open.

### Web Push / 网页推送

The WEBUI can receive the same system notifications as the desktop app (prompt finished, automation finished, reminders, questions) even when the page is closed. Click the bell button next to the sidebar toggle to turn it on for this browser; nothing is subscribed by default.
WEBUI 可以收到与桌面端相同的系统通知（回复完成、自动化任务结束、提醒、等待确认），页面关闭后也能收到。点击侧边栏收起按钮旁的铃铛即可为当前浏览器开启，默认不订阅。

- Requires HTTPS (or `localhost`): use a tunnel or a reverse proxy. On iOS, add the page to the Home Screen first.
  需要 HTTPS（或 localhost）：请使用隧道或反向代理。iOS 需要先把页面添加到主屏幕。
- Content and switches are shared with the desktop notifications (`src/backend/notification/describe.ts`, Settings → Notifications). Pushes are sent to every subscription regardless of the desktop window state.
  内容与开关与桌面通知共用；不按桌面窗口状态跳过推送。
- Subscriptions belong to a browser origin, and the server does not track domains: after the address changes, subscribe again on the new one. Subscriptions of a dead address are only dropped when the push service reports them gone, so the same device may get duplicates until then.
  订阅按浏览器 origin 隔离，服务端不处理域名变化：地址变了需要在新地址重新订阅。旧地址的订阅只有在推送服务报告失效时才会被清掉，在此之前同一设备可能收到重复通知。
- The push payload carries the WEBUI token so a click can reopen the page, and the PWA `start_url` carries it too. Without a fixed `--token` the token changes on every restart, which breaks the installed Home Screen icon: use a fixed `--token` if you rely on Web Push.
  推送载荷和 PWA 的 `start_url` 都带有 token。没有固定 `--token` 时每次重启都会换 token，已安装的主屏幕图标会失效；依赖 Web Push 时请固定 `--token`。
- The VAPID key pair is generated once and stored in `<data root>/web-push.json` (mode 0600); do not change or delete it, or every subscription becomes invalid. The VAPID contact (`subject`) defaults to the project URL and can be overridden with `FELLO_WEB_PUSH_SUBJECT`.
  VAPID 密钥只生成一次，保存在 `<数据根>/web-push.json`（权限 0600），不要修改或删除，否则所有订阅失效。联系地址默认为项目主页，可用环境变量 `FELLO_WEB_PUSH_SUBJECT` 覆盖。

### Clipboard in HTTP / HTTP 下的剪贴板

`navigator.clipboard` requires a secure context (HTTPS). When accessing WEBUI over plain HTTP, the app automatically falls back to `document.execCommand("copy")` for copy operations. Paste requires `navigator.clipboard.readText()` which has no HTTP fallback — the paste button is hidden when the API is unavailable.

---

## Tech Stack / 技术栈

- **Desktop Shell**: Electron
- **Renderer**: React + Vite + Tailwind CSS
- **AI Protocol**: [ACP (Agent Client Protocol)](https://agentclientprotocol.com/) SDK + AI SDK
- **State Management**: Zustand
- **i18n**: i18next + react-i18next
- **Terminal**: xterm.js + node-pty
- **Build**: electron-vite + electron-builder

---

## Project Structure / 项目结构

```
├── src/
│   ├── shared/               # Typed IPC contracts & shared types
│   ├── agents/               # Agent session logic (ACP + MCP tools, permissions, system prompts)
│   ├── backend/              # IPC handlers, FS, Terminal, WebUI, Skills
│   │   ├── agent/            # Agent bridge and session coordination
│   │   ├── automation/       # Cron scheduling & task execution
│   │   └── ilink/            # WeChat iLink integration
│   ├── electron/             # Electron main process
│   ├── server/               # Headless server entry point (npm package)
│   ├── scripts/              # Preload, MCP servers, workers
│   │   ├── electron-preload/ # Context bridge preload
│   │   ├── mcp-*/            # Built-in MCP server scripts
│   │   └── worker-*/         # Worker scripts (file outline, ripgrep)
│   └── mainview/             # React app (components, routing, store, i18n, styles)
├── docs/                     # Architecture, guides, conventions
├── tools/                    # Build scripts
└── icons/                    # App icons
```

---

## Customization Points / 自定义入口

| What / 目标 | Where to Edit / 修改位置 |
|------|---------------|
| React components | `src/mainview/` |
| Routing | `src/mainview/router.tsx` |
| i18n translations | `src/mainview/locales/*.json` |
| Window / lifecycle | `src/electron/app.ts`（入口 `src/electron/main.ts` 只做崩溃兜底与 ready 前注册） |
| Backend logic | `src/backend/backend.ts` + `src/backend/agent/agent-bridge.ts` |
| IPC bridge | `src/scripts/electron-preload/preload.ts`, `src/mainview/backend.ts` |
| IPC types | `src/shared/schema.ts`, `src/shared/constants.ts`, `src/shared/zod/` |
| Agent implementations | `src/agents/` + `src/backend/agent/` |
| Build config | `electron.vite.config.ts` |

---

## Developer Documentation / 开发文档

See [docs/](./docs/README.md) for architecture and internals.
架构与内部实现细节请参阅 [docs/](./docs/README.md)。

- [Overview](./docs/overview.md)
- [Tech Stack](./docs/tech-stack.md)
- [Architecture](./docs/architecture.md)
- [Project Structure](./docs/project-structure.md)
- [Coding Conventions](./docs/coding-conventions.md)
- [Custom Events](./docs/custom-events.md)
- [IPC Protocol](./docs/ipc-protocol.md)
- [Socket Server](./docs/socket-server.md)
- [Built-in ACP Tools](./docs/builtin-tools.md)
- [Skills](./docs/skills.md)
- [Ask User](./docs/ask-user.md)
- [Automation](./docs/automation.md)
- [Personal Assistant](./docs/assistant.md)
- [Project Memory](./docs/memory.md)
- [Storage & Data](./docs/storage.md)
