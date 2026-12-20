import { useAppStore } from "../store";
import { useIsNarrowViewport } from "./viewport";

/**
 * 侧边栏当前是否以「占据布局宽度」的内联形态展开。
 *
 * 窄屏（<768px）时侧边栏改为抽屉，即使抽屉打开也不占布局宽度，
 * 页面头部对左上角开关按钮 / macOS 红绿灯的避让应按「侧栏收起」处理。
 */
export function useSidebarInlineOpen(): boolean {
  const sidebarOpen = useAppStore((s) => s.sidebarOpen);
  const isNarrowViewport = useIsNarrowViewport();
  return sidebarOpen && !isNarrowViewport;
}
