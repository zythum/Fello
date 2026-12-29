# MCP OAuth — 远程 MCP Server 授权

## 概述

HTTP / SSE 类型的 MCP Server 可以在设置里开启 **OAuth 授权**（`auth: "oauth"`），Fello 按 MCP OAuth 2.1 获取并自动刷新 token：动态客户端注册（DCR）+ PKCE，授权页在系统浏览器打开，授权完成后浏览器跳转到 GitHub Pages 上的固定回调页（`website/public/mcp/oauth/callback.html`），用户把回调地址复制回 Fello 粘贴完成换 token。不做本机端口监听，WebUI / 远程后端同样能完成授权。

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
| `flow.ts` | 授权流程状态机：pending / waiter / 状态计算 / 粘贴回调提交（`submitMcpOAuthCallback`）/ 探测（probe） |
| `provider.ts` | `OAuthClientProvider` 实现；`interactive: false` 时不发起浏览器授权；固定回调地址 `MCP_OAUTH_REDIRECT_URL` |
| `credentials.ts` | `<数据根>/mcp-oauth/<id>.json` 读写（0o600、原子替换）与授权中间态（内存） |
| `fetch.ts` | OAuth 请求使用的 fetch（同源 / 跨域 / 代理分流）与 401/403 挑战捕获 |
| `challenge.ts` | 解析 `WWW-Authenticate: Bearer ...` 与工具结果 `_meta["mcp/www_authenticate"]` |
| `retry.ts` | `executeWithMcpOAuth`：工具调用遇到认证挑战时授权并重试一次 |
| `required-tool.ts` | 被跳过 server 的占位工具 |
| `errors.ts` | `isMcpOAuthFailure`、`McpOAuthRequiredError`、错误文案补全 |
| `events.ts` | 事件 sink：`initBackend` 注入 `sendEvent`，返回"是否有客户端收到" |
| `adapter.ts` | `mcpOAuthAdapter`：把上面的能力打包成 `McpOAuthAdapter` |

`src/agents` 与 `src/assistant` **不直接引用** `backend/mcp-oauth`。接口 `McpOAuthAdapter` 定义在 `src/shared/node/mcp-oauth-adapter.ts`，由 backend 在组装 agent 时注入：

- API Agent：`src/backend/agent/api-agent.ts` 调用 `impl.setMcpOAuth(mcpOAuthAdapter)`，经 `createSessionState` → `createMCPSessionTools({ oauth })` 传到工具层。
- 个人助理：`src/backend/agent/assistant-agent.ts` 创建 `AssistantAgent` 时传入 `mcpOAuth`，再传给 `createAssistantMcpTools({ oauth })`。
- 不注入时，所有 server 按普通 http/sse 连接。

接口方法：`transportOptions`（取 `authProvider` + `fetch`）、`skipOnFailure`、`reportConnected`、`isAuthorized`、`executeWithOAuth`、`authorize`、`createRequiredTool`。

---

## 授权入口

| 入口 | 触发 | 行为 |
| :--- | :--- | :--- |
| 保存设置 | `updateSettings` 中新增 / 变更（URL、auth、disabled、headers）且启用的 oauth server | 后端自动 `verifyMcpOAuthServer`：尝试连接，需要授权就发起授权。同一 server 的探测互相去重；授权进行中时探测先等它结束 |
| 设置页「授权登录」 | `startMcpOAuth` | 直接发起授权；授权已在进行时不重复发起，只重发 `mcp-oauth-open-url` 重新弹出授权对话框；探测中时不重复发起 |
| 工具调用 | HTTP 401、403 + `insufficient_scope`、工具结果带 `mcp/www_authenticate` | `executeWithMcpOAuth` 完成授权（需要时升级 scope）后重试一次；等待受工具的 `abortSignal` 控制 |
| 会话连接（api-agent / 助理 / worker / 自动化无头推理） | 连接 MCP server 时抛 `UnauthorizedError` / `McpOAuthRequiredError` | 有 ACP 连接时调 `oauth.authorize({ presentUrl })`：经 ACP elicitation（url 模式）弹确认卡片 → 授权完成后重试连接一次；用户拒绝 / 取消则按「需要授权」跳过。没有 ACP 连接时直接跳过（不弹任何 UI）。注意自动化 / 无头推理同样适用（后台触发时也会弹卡片，最长等 5 分钟） |
| 设置页「清除授权」 | `clearMcpOAuth` | 删除凭证，取消进行中的等待 |

**会话启动的 MCP client 用 `interactive: false` 的 provider**：已有凭证可以正常使用和刷新；需要授权时 `redirectToAuthorization` 抛 `McpOAuthRequiredError`（SDK 的 401 自动续期也就走不通了）。随后：

- 有 ACP 连接（api-agent 会话 / 个人助理 / worker）：连接失败会先经 `McpOAuthAdapter.authorize()` 当场发起一次授权（`presentUrl` 由 mcp-tools 用当前 ACP 连接构造，走 ACP elicitation 弹确认卡片），**授权成功后重试连接一次**，server 直接可用，不再留占位工具；用户拒绝 / 取消 / 授权失败则按「需要授权」跳过。会话加载会等这次授权完成（最长到 elicitation 的 5 分钟超时）。
- 跳过时注册占位工具 `mcp_<id>__authorization_required`，模型调用它会得到"请到设置 → MCP 授权后新开会话"的说明。
- 该 server 在设置页显示为 error 状态（`skipOnFailure` 记录错误），server 之后用现有凭证连上时由 `reportConnected` 清除。
- 只有 401 / `UnauthorizedError` / OAuth 协议错误算"需要授权"；403 按普通错误暴露。

个人助理会缓存 MCP 连接。有 server 因授权被跳过时，下一轮对话会用 `isAuthorized` 检查，已授权则丢弃缓存重连，工具随之生效；全部被跳过时也会缓存（只含占位工具），不会每轮重连。

---

## 授权流程

```
设置页 / 工具调用 / 探测 / 会话连接（authorize）
        │
        ▼
 beginAuthorization ── auth(provider, { fetchFn }) ──► 发现 + DCR + 生成授权 URL
        │                                              │
        │                         provider.redirectToAuthorization
        │                                              ▼
        │                          flow: 标记 pending，记录授权页地址
        │                                              │
        │  会话内工具调用有 presenter：经 ACP elicitation（url 模式）发 elicitation/create
        │    → 渲染层弹 elicitation 确认卡片（展示完整链接 + 域名高亮），用户点「打开链接」才打开浏览器
        │    → accept 后 emit "mcp-oauth-open-url"（resumeAtPaste）直接进入粘贴步骤
        │    → decline / cancel → 授权判失败（可读错误）；presenter 抛错（client 未实现）→ 退回私有事件
        │  没有 presenter（设置页授权 / 探测）：emit "mcp-oauth-open-url"，渲染层弹出旧授权对话框
        │                         └─ 没有任何客户端收到 → 立即失败，不等超时
        ▼
 waitForCallbackCompletion（最多 10 分钟，可被 abortSignal 中止）
        ▲
        │ 浏览器跳转 https://zythum.github.io/Fello/mcp/oauth/callback.html?code=...&state=...
        │ 页面展示完整回调地址 → 用户复制 → 粘贴到 Fello 对话框（submitMcpOAuthCallback）
 后端 ── 解析粘贴内容 ── 校验 state 属于该 server ── auth(provider, { authorizationCode })
      ── 保存 token ── 通知 waiter
```

- 回调页是托管在 GitHub Pages 上的纯静态页面（`website/public/mcp/oauth/callback.html`），只展示回调参数并提供复制按钮，不上传、不保存任何数据。地址固定，因为 DCR 注册的 `redirect_uris` 依赖它。
- 粘贴内容接受完整回调地址（query 或 fragment）、`?code=...&state=...` 以及 `code=...&state=...` 查询串；`error` / `error_description` 也按失败处理。
- `state`、`code_verifier` 只在内存，按 server 存放；提交时校验 `state` 必须等于该 server 当前保存的 state（防贴错对话框 / CSRF）。
- 等待方被中止后，授权流程仍然 pending（用户可以继续在浏览器里完成并粘贴）；没有等待方时会挂一个无信号的 waiter，保证超时清理照常生效。
- 授权服务器报错、没有窗口能打开授权页，都走同一个失败清理（`failPendingAuthorization`）；粘贴的 `state` 不匹配时不清 pending，用户可以重新粘贴。
- 授权端点（metadata / DCR / token）返回 OAuth 错误响应时，`fetch.ts` 会 clone 响应记录 `error` / `error_description`：`@ai-sdk/mcp` 在没有 `error_description` 时抛出的错误 message 为空，错误文案由 `describeMcpOAuthError` 用捕获详情（再退回错误子类的 error code）补全，不会把空 message 透给渲染层。
- 渲染层在 `App` 级监听 `mcp-oauth-open-url`：先弹对话框提示该 server 需要 OAuth 登录，用户点「打开授权页」才打开浏览器（WebUI 下事件回调里的 `window.open` 不是用户手势，会被弹窗拦截），随后进入粘贴步骤。`resumeAtPaste: true` 表示用户已在 ACP elicitation 卡片上同意并打开过授权页，直接进入粘贴步骤。关闭对话框只关本地弹窗，不取消共享的授权流程（其他客户端可能正在用同一个流程登录）；重新点击「授权登录」时 `startMcpOAuth` 在 pending 状态下重发 `mcp-oauth-open-url` 再次弹出对话框（经 elicitation 同意过的直接进粘贴步骤）。页面重载后用 `getPendingMcpOAuthFlows` 恢复对话框（直接进入粘贴步骤）。
- 授权页确认有两条呈递通道：会话内入口（工具调用 `executeWithOAuth` 与会话连接 `authorize`）经 ACP elicitation（url 模式）——`agents/mcp-tools` / `assistant/mcp-tools` 传入 `presentUrl`（用自身 ACP 连接发 `elicitation/create`，带 sessionId，工具调用还带 toolCallId），`beginAuthorization` 以 per-provider 的 `McpOAuthProviderOptions.onRedirect` 把带 presenter 的 redirect 处理交给 provider；设置页手动授权与保存后的探测没有会话上下文，用 `setMcpOAuthRedirectHandler` 注册的全局默认处理（`mcp-oauth-open-url` + 旧对话框）。回调里带 `code`，不能进 elicitation 的 form（协议禁止凭据进表单），所以同意之后仍然要粘贴回调。

---

## 授权状态

`McpOAuthStatusInfo`（`src/shared/schema.ts`）只含状态，不含任何凭证。`computeStatus` 的优先级：

| 条件 | status |
| :--- | :--- |
| 授权进行中 | `authorizing` |
| 有错误记录（授权失败、超时、探测失败、被跳过） | `error`（`hasCredentials` 可能仍为 true，例如凭证已失效） |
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
- 回调页无外部资源、`referrer: no-referrer`，所有参数用 `textContent` 渲染（不拼 HTML）。
- 授权码出现在回调页的 query string 里（会经过 GitHub Pages 访问日志）；换 token 需要仅存于后端内存的 PKCE `code_verifier`，单凭授权码无法换取 token。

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
| 请求 | `getPendingMcpOAuthFlows` | 进行中的授权流程（serverId + 授权页地址），用于重载后恢复对话框 |
| 请求 | `startMcpOAuth` | 发起授权 |
| 请求 | `submitMcpOAuthCallback` | 提交粘贴的回调地址，完成换 token |
| 请求 | `clearMcpOAuth` | 清除凭证 |
| 事件 | `mcp-oauth-open-url` | 请求渲染层弹出授权对话框（用户点击后打开授权页）；`resumeAtPaste: true` 时直接进入粘贴步骤 |
| 事件 | `mcp-oauth-status-changed` | 授权状态变化 |

详见 [ipc-protocol.md](./ipc-protocol.md)。

---

## 已知限制

- 回调地址固定为 GitHub Pages 上的回调页：只接受 loopback `redirect_uri` 或对 `redirect_uri` 域名有限制的授权服务器无法使用；`github.io` 在部分网络不可达时，用户仍可从浏览器地址栏复制完整回调 URL 粘贴（页面只负责展示和复制）。
- 已按旧地址或预注册回调登记的 OAuth client 需要重新注册 / 登记新的 `redirect_uri`。
- 外部 CLI Agent 不使用该授权。
- 授权完成后，已经创建的 API Agent 会话不会获得该 server 的工具，需要新开会话（个人助理下一轮自动重连）。
- 工具调用中途遇到 401（例如 token 被吊销）仍会发起授权并等待，最长 10 分钟。
