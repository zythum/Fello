import { buildWebUIAuthErrorHtml } from "../../shared/webui-auth-error-html";
import i18n from "../i18n";

/**
 * 用错误页整体替换当前文档。
 *
 * dev 下页面由 Vite 提供，token 错误不会走后端 401 页面，因此由前端在
 * 「URL 没有 token」或「WS 以 4001 关闭」时调用这里，避免白屏。
 */
export function showWebUIAuthErrorPage(langOverride?: string): void {
  const lang = langOverride ?? i18n.language ?? "en";
  const t = i18n.getFixedT(lang);
  const html = buildWebUIAuthErrorHtml({
    lang,
    title: t("webUI.authErrorTitle", "Access link is invalid or expired"),
    body: t(
      "webUI.authErrorBody",
      "This Fello WebUI link is invalid or has expired. Scan the QR code again or copy the latest WebUI address from Fello (Settings → WebUI).",
    ),
  });
  document.open();
  document.write(html);
  document.close();
}
