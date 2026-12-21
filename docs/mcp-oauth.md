# MCP OAuth — 远程 MCP Server 授权

## 概述

HTTP / SSE 类型的 MCP Server 可以在设置里开启 **OAuth 授权**（`auth: "oauth"`），Fello 按 MCP OAuth 2.1 获取并自动刷新 token：动态客户端注册（DCR）+ PKCE，授权页在系统浏览器打开，回调落在本机的 loopback 服务。

适用范围：

| 使用方 | 是否支持 | 说明 |
| :--- | :--- | :--- |
| API Agent 会话 | ✅ | `src/agents/mcp-tools.ts` |
| 个人助理 | ✅ | `src/assistant/mcp-tools.ts` |
| 外部 CLI Agent（ACP stdio） | ❌ | MCP 配置原样交给外部进程，只带 `headers`，不会带 token；设置页的提示文案已说明 |
| Stdio MCP Server | ❌ | 不涉及 |

凭证存储格式见 [storage.md](./storage.md#11-mcp-oauth-凭证-mcp-oauthmcp_idjson)。

---

## 模块与依赖方向

实现集中在 `src/backend/mcp-oauth/`：

| 文件 | 职责 |
| :--- | :--- |
| `flow.ts` | 授权流程状态机：pending / waiter / 回调服务生命周期 / 状态计算 / 探测（probe） |
| `provider.ts` | `OAuthClientProvider` 实现；`interactive: false` 时不发起浏览器授权 |
| `credentials.ts` | `<数据根>/mcp-oauth/<id>.json` 读写（0o600、原子替换）与授权中间态（内存） |
| `fetch.ts` | OAuth 请求使用的 fetch（同源 / 跨域 / 代理分流）与 401/403 挑战捕获 |
| `challenge.ts` | 解析 `WWW-Authenticate: Bearer ...` 与工具结果 `_meta["mcp/www_authenticate"]` |
| `retry.ts` | `executeWithMcpOAuth`：工具调用遇到认证挑战时授权并重试一次 |
| `required-tool.ts` | 被跳过 server 的占位工具 |
| `errors.ts` | `isMcpOAuthFailure`、`McpOAuthRequiredError` |
| `events.ts` | 事件 sink：`initBackend` 注入 `sendEvent`，返回"是否有客户端收到" |
| `adapter.ts` | `mcpOAuthAdapter`：把上面的能力打包成 `McpOAuthAdapter` |

`src/agents` 与 `src/assistant` **不直接引用** `backend/mcp-oauth`。接口 `McpOAuthAdapter` 定义在 `src/shared/node/mcp-oauth-adapter.ts`，由 backend 在组装 agent 时注入：

- API Agent：`src/backend/agent/api-agent.ts` 调用 `impl.setMcpOAuth(mcpOAuthAdapter)`，经 `createSessionState` → `createMCPSessionTools({ oauth })` 传到工具层。
- 个人助理：`src/backend/agent/assistant-agent.ts` 创建 `AssistantAgent` 时传入 `mcpOAuth`，再传给 `createAssistantMcpTools({ oauth })`。
- 不注入时，所有 server 按普通 http/sse 连接。

接口方法：`transportOptions`（取 `authProvider` + `fetch`）、`skipOnFailure`、`reportConnected`、`isAuthorized`、`executeWithOAuth`、`createRequiredTool`。

---

## 授权入口

| 入口 | 触发 | 行为 |
| :--- | :--- | :--- |
| 保存设置 | `updateSettings` 中新增 / 变更（URL、auth、disabled、headers）且启用的 oauth server | 后端自动 `verifyMcpOAuthServer`：尝试连接，需要授权就发起授权。同一 server 的探测互相去重；授权进行中时探测先等它结束 |
| 设置页「授权登录」 | `startMcpOAuth` | 直接发起授权；授权已在进行（含探测中）时不重复发起 |
| 工具调用 | HTTP 401、403 + `insufficient_scope`、工具结果带 `mcp/www_authenticate` | `executeWithMcpOAuth` 完成授权（需要时升级 scope）后重试一次；等待受工具的 `abortSignal` 控制 |
| 设置页「清除授权」 | `clearMcpOAuth` | 删除凭证，取消进行中的等待 |

**会话启动不弹浏览器。** 创建 MCP client 时使用 `interactive: false` 的 provider：已有凭证可以正常使用和刷新；需要授权时 `redirectToAuthorization` 抛 `McpOAuthRequiredError`，该 server 被跳过，不阻塞会话。同时：

- 注册占位工具 `mcp_<id>__authorization_required`，模型调用它会得到"请到设置 → MCP 授权后新开会话"的说明。
- 该 server 在设置页显示为 error 状态（`skipOnFailure` 记录错误），server 之后用现有凭证连上时由 `reportConnected` 清除。
- 只有 401 / `UnauthorizedError` / OAuth 协议错误算"需要授权"；403 按普通错误暴露。

个人助理会缓存 MCP 连接。有 server 因授权被跳过时，下一轮对话会用 `isAuthorized` 检查，已授权则丢弃缓存重连，工具随之生效；全部被跳过时也会缓存（只含占位工具），不会每轮重连。

---

## 授权流程

```
设置页 / 工具调用 / 探测
        │
        ▼
 beginAuthorization ── auth(provider, { fetchFn }) ──► 发现 + DCR + 生成授权 URL
        │                                              │
        │                         provider.redirectToAuthorization
        │                                              ▼
        │                          flow: 标记 pending，确保回调服务已监听
        │                                              │
        │                       emit "mcp-oauth-open-url"（渲染层用系统浏览器打开）
        │                         └─ 没有任何客户端收到 → 立即失败，不等超时
        ▼
 waitForCallbackCompletion（最多 10 分钟，可被 abortSignal 中止）
        ▲
        │ 浏览器跳转 http://127.0.0.1:47821/oauth/callback?code=...&state=...
 回调服务 ── 校验 state ── auth(provider, { authorizationCode }) ── 保存 token ── 通知 waiter
```

- 回调服务只在有授权进行时监听 `127.0.0.1:47821`，空闲后自动关闭。端口固定，因为 DCR 注册的 `redirect_uris` 依赖它。
- `state`、`code_verifier` 只在内存，按 server 存放；回调靠 `state` 反查 server。
- 等待方被中止后，授权流程仍然 pending（用户可以继续在浏览器里完成）；没有等待方时会挂一个无信号的 waiter，保证超时清理照常生效。
- 回调报错、回调服务起不来、没有窗口能打开授权页，都走同一个失败清理（`failPendingAuthorization`）。

---

## 授权状态

`McpOAuthStatusInfo`（`src/shared/schema.ts`）只含状态，不含任何凭证。`computeStatus` 的优先级：

| 条件 | status |
| :--- | :--- |
| 授权进行中 | `authorizing` |
| 有错误记录（回调失败、超时、探测失败、被跳过） | `error`（`hasCredentials` 可能仍为 true，例如凭证已失效） |
| 本地有 `access_token` 或 `refresh_token` | `authorized` |
| 其他 | `unauthorized` |

状态变化通过事件 `mcp-oauth-status-changed` 推给设置页；页面打开时用 `getMcpOAuthStatuses` 拉一次初值。

---

## 网络与安全

- **同源**（MCP Server 自己的 origin）：走全局 fetch，沿用 Fello 的代理设置。
- **跨域**（授权服务器的 metadata / token / DCR）：`@ai-sdk/mcp` 要求这类请求使用带连接期 DNS 校验的自定义 fetch（`requireDnsValidation`），否则直接拒绝。实现用 `guarded-fetch`：
  - 未配置代理：`createGuardedFetch`，连接期 IP pinning 生效。
  - 配置了代理：`guardedFetch` + `proxy.ts` 设置的全局 dispatcher。请求前仍做 DNS / SSRF 预检（内网、回环、元数据地址会被拒绝），但连接目标由代理决定，IP pinning 不再生效。
- 凭证文件权限 `0o600`，不写入 `settings.json`，不经 IPC 下发给渲染层。
- 回调页面对所有回显内容做 HTML 转义。

---

## 凭证清理

`updateSettings` 在保存后按差异清理（与 transport 无关）：

- server 被删除；
- server 原本是 oauth，现在改为非 oauth、改成 stdio，或 URL 变化。

设置页「清除授权」调用 `clearMcpOAuth`。URL 与凭证文件里记录的 URL 不一致时，凭证视为失效。

---

## IPC

| 类型 | 名称 | 说明 |
| :--- | :--- | :--- |
| 请求 | `getMcpOAuthStatuses` | 所有 oauth server 的授权状态 |
| 请求 | `startMcpOAuth` | 发起授权 |
| 请求 | `clearMcpOAuth` | 清除凭证 |
| 事件 | `mcp-oauth-open-url` | 请求渲染层打开授权页 |
| 事件 | `mcp-oauth-status-changed` | 授权状态变化 |

详见 [ipc-protocol.md](./ipc-protocol.md)。

---

## 已知限制

- 回调地址固定为本机 `127.0.0.1:47821`：授权必须在运行 Fello 后端的机器上完成；同时运行两个 Fello 实例会抢端口。
- 外部 CLI Agent 不使用该授权。
- 授权完成后，已经创建的 API Agent 会话不会获得该 server 的工具，需要新开会话（个人助理下一轮自动重连）。
- 工具调用中途遇到 401（例如 token 被吊销）仍会发起授权并等待，最长 10 分钟。
