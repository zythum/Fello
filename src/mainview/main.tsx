import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { useAppStore } from "./store";
import "@xterm/xterm/css/xterm.css";
import "./index.css";
import "./i18n";
import App from "./App.tsx";
import { webUIMissingToken } from "./backend";
import { disablePageGestureZoom } from "./lib/disable-page-zoom";
import { showWebUIAuthErrorPage } from "./lib/webui-auth-error";

disablePageGestureZoom();

if (webUIMissingToken) {
  // dev 下页面由 Vite 提供，缺 token 时后端 401 页面不会出现；这里直接显示错误页
  showWebUIAuthErrorPage(navigator.language?.toLowerCase().startsWith("zh") ? "zh-CN" : "en");
} else {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

if (typeof window === "object") {
  Object.assign(window, { appStore: useAppStore });
}
