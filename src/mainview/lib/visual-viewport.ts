/**
 * WebUI / PWA：把 visualViewport 的可见区域同步到 CSS 变量。
 *
 * iOS Safari 弹出软键盘时只缩小 visual viewport，布局视口（100% / 100dvh）不变，
 * 固定在底部的聊天输入区与全屏弹窗的确认 / 取消按钮会被键盘盖住；Android Chrome 已用
 * viewport meta 的 `interactive-widget=resizes-content` 让布局视口跟着缩，其余浏览器
 * （不支持该属性）由这里兜底。这里把可见区域的高度 / 顶部偏移写进
 * `--fello-vv-height` / `--fello-vv-top`，由 #root 和全屏弹窗消费。
 *
 * 只在触屏设备（coarse pointer）启用，桌面端和 Electron 不受影响。
 */
export function installVisualViewportSync(): () => void {
  const viewport = typeof window === "undefined" ? null : window.visualViewport;
  if (!viewport || !window.matchMedia("(pointer: coarse)").matches) return () => {};

  const root = document.documentElement;
  const sync = () => {
    root.style.setProperty("--fello-vv-height", `${Math.round(viewport.height)}px`);
    root.style.setProperty("--fello-vv-top", `${Math.round(viewport.offsetTop)}px`);
  };

  sync();
  viewport.addEventListener("resize", sync);
  viewport.addEventListener("scroll", sync);
  return () => {
    viewport.removeEventListener("resize", sync);
    viewport.removeEventListener("scroll", sync);
  };
}
