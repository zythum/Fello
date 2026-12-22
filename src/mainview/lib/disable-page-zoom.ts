/**
 * 禁止页面手势缩放（iOS Safari / WKWebView 的捏合缩放与双击缩放）。
 *
 * meta viewport 的 `user-scalable=no` 在 iOS Safari 会被忽略，这里用 Safari 专有的
 * gesture 事件与多指 touchmove 兜底；只在触屏设备生效，桌面端不受影响。
 */
export function disablePageGestureZoom(): void {
  if (typeof window === "undefined" || !window.matchMedia("(pointer: coarse)").matches) return;

  const prevent = (event: Event) => {
    event.preventDefault();
  };
  document.addEventListener("gesturestart", prevent, { passive: false });
  document.addEventListener("gesturechange", prevent, { passive: false });
  document.addEventListener("gestureend", prevent, { passive: false });
  document.addEventListener(
    "touchmove",
    (event) => {
      if (event.touches.length > 1) event.preventDefault();
    },
    { passive: false },
  );
}
