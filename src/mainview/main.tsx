import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { useAppStore } from "./store";
import "@xterm/xterm/css/xterm.css";
import "./index.css";
import "./i18n";
import App from "./App.tsx";
import { isWebUI, webUIMissingToken } from "./backend";
import { disablePageGestureZoom } from "./lib/disable-page-zoom";
import { registerServiceWorker } from "./lib/service-worker";
import { installVisualViewportSync } from "./lib/visual-viewport";
import { showWebUIAuthErrorPage } from "./lib/webui-auth-error";

disablePageGestureZoom();

if (webUIMissingToken) {
  // dev 下页面由 Vite 提供，缺 token 时后端 401 页面不会出现；这里直接显示错误页
  showWebUIAuthErrorPage(navigator.language?.toLowerCase().startsWith("zh") ? "zh-CN" : "en");
} else {
  if (isWebUI) {
    // WebUI / PWA：软键盘弹出时跟随 visual viewport 高度（iOS 的 100% / dvh 不会缩）。
    installVisualViewportSync();
    // 提前注册 service worker（/assets/* 缓存；未开启推送时也要注册）。
    void registerServiceWorker().catch((error) => {
      console.warn("[service-worker] Registration failed:", error);
    });
  }
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

if (typeof window === "object") {
  Object.assign(window, { appStore: useAppStore });
}
