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
