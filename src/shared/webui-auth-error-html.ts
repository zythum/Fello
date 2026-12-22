/**
 * WebUI token 无效 / 缺失时的错误页 HTML。
 *
 * 后端（生产 WebUI 页面请求 401）和前端（dev 下 Vite 提供页面时由 WS 4001 触发）共用，
 * 保证两种环境看到的提示一致。
 */
export interface WebUIAuthErrorCopy {
  lang: string;
  title: string;
  body: string;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

export function buildWebUIAuthErrorHtml({ lang, title, body }: WebUIAuthErrorCopy): string {
  const safeTitle = escapeHtml(title);
  const safeBody = escapeHtml(body);
  return `<!doctype html>
<html lang="${escapeHtml(lang)}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
<meta name="color-scheme" content="light dark" />
<title>Fello</title>
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans SC", sans-serif;
    background: #ffffff;
    color: #18181b;
  }
  @media (prefers-color-scheme: dark) {
    body { background: #09090b; color: #fafafa; }
  }
  .card {
    width: min(100%, 420px);
    padding: 24px;
    border: 1px solid rgba(127, 127, 127, 0.25);
    border-radius: 12px;
    background: rgba(127, 127, 127, 0.06);
  }
  .brand { margin-bottom: 16px; font-size: 13px; font-weight: 600; opacity: 0.6; }
  h1 { margin: 0 0 8px; font-size: 18px; font-weight: 600; }
  p { margin: 0; font-size: 13px; line-height: 1.6; opacity: 0.72; }
</style>
</head>
<body>
  <main class="card">
    <div class="brand">Fello</div>
    <h1>${safeTitle}</h1>
    <p>${safeBody}</p>
  </main>
</body>
</html>`;
}
