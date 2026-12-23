import { useSyncExternalStore } from "react";

/**
 * 窄屏断点：与 Tailwind 的 md / max-md（width < 768px）严格对齐。
 * 用 767.98px 而非 767px，避免缩放产生的分数像素宽度下两者判断不一致。
 * 窄于此宽度时侧边栏改用抽屉（Sheet）形式，不再占据布局宽度。
 */
export const NARROW_VIEWPORT_MEDIA_QUERY = "(max-width: 767.98px)";

export function isNarrowViewport(): boolean {
  return window.matchMedia(NARROW_VIEWPORT_MEDIA_QUERY).matches;
}

function subscribe(callback: () => void): () => void {
  const mediaQuery = window.matchMedia(NARROW_VIEWPORT_MEDIA_QUERY);
  mediaQuery.addEventListener("change", callback);
  return () => mediaQuery.removeEventListener("change", callback);
}

export function useIsNarrowViewport(): boolean {
  return useSyncExternalStore(subscribe, isNarrowViewport, () => false);
}

/**
 * 触屏 / 移动端（主输入为 coarse pointer）：
 * iOS Safari / WKWebView 在字体小于 16px 的输入框聚焦时会缩放页面，用它决定是否放大输入区字号。
 * 不按视口宽度判断，避免 iPhone 横屏（宽度 >768px）漏判。
 */
export const COARSE_POINTER_MEDIA_QUERY = "(pointer: coarse)";

export function isCoarsePointer(): boolean {
  return window.matchMedia(COARSE_POINTER_MEDIA_QUERY).matches;
}

function subscribeCoarsePointer(callback: () => void): () => void {
  const mediaQuery = window.matchMedia(COARSE_POINTER_MEDIA_QUERY);
  mediaQuery.addEventListener("change", callback);
  return () => mediaQuery.removeEventListener("change", callback);
}

export function useIsCoarsePointer(): boolean {
  return useSyncExternalStore(subscribeCoarsePointer, isCoarsePointer, () => false);
}

/**
 * 是否 iOS / iPadOS（含桌面 UA 的 iPad）。
 * 用于只在 iOS WebKit 上启用 scroll edge 兼容处理，其他平台不插入额外元素。
 */
export function isIOSDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  if (/iP(hone|ad|od)/.test(ua)) return true;
  // iPadOS 13+ 默认桌面 UA（Macintosh），用触点数量区分触屏 iPad 与 Mac
  return /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
}
