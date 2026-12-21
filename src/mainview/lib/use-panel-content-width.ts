import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from "react";

/**
 * 展开时按 Panel 最终的 flex-grow 反算实际会展开到多宽。
 * 收起后调整窗口大小再展开时，库恢复的宽度会随窗口变化，不能沿用收起前的旧宽度。
 *
 * 依赖 react-resizable-panels v4 的 flex 布局与 DOM 结构（data-panel / data-separator /
 * Panel 外层内联 flex-grow），升级该库时需复核。
 */
function measureExpandedPanelWidth(el: HTMLElement): number | null {
  const panelEl = el.parentElement?.parentElement;
  const groupEl = panelEl?.parentElement;
  if (!panelEl || !groupEl || !panelEl.hasAttribute("data-panel")) return null;

  let totalGrow = 0;
  let ownGrow = 0;
  let fixedWidth = 0;
  for (const child of Array.from(groupEl.children)) {
    if (!(child instanceof HTMLElement)) continue;
    if (child.hasAttribute("data-panel")) {
      const raw = child.style.flexGrow;
      const grow = raw === "" ? 1 : Number.parseFloat(raw);
      if (!Number.isFinite(grow)) continue;
      totalGrow += grow;
      if (child === panelEl) ownGrow = grow;
    } else if (child.hasAttribute("data-separator")) {
      fixedWidth += child.getBoundingClientRect().width;
    }
  }
  if (ownGrow <= 0 || totalGrow <= 0) return null;

  const available = groupEl.getBoundingClientRect().width - fixedWidth;
  if (available <= 0) return null;
  return Math.round((available * ownGrow) / totalGrow);
}

/**
 * 右侧面板收起/展开动画期间，把内容宽度冻结为实际宽度：
 * - 收起：冻结为收起瞬间面板的实际宽度（ResizeObserver 持续记录）；
 * - 展开：先沿用收起前宽度，下一帧按最终 flex-grow 反算目标宽度校正；
 * 容器宽度变化时只裁切内容，不触发内部重新排版；展开稳态与拖拽调整时返回 undefined。
 */
export function usePanelContentWidth(
  open: boolean,
  transitioning: boolean,
  fallbackWidth: number,
): { ref: RefObject<HTMLDivElement | null>; style: CSSProperties | undefined } {
  const ref = useRef<HTMLDivElement>(null);
  const lastWidthRef = useRef<number | null>(null);
  const [frozenWidth, setFrozenWidth] = useState<number | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const record = () => {
      if (!open || transitioning) return;
      const width = el.getBoundingClientRect().width;
      if (width > 0) lastWidthRef.current = Math.round(width);
    };
    record();
    const observer = new ResizeObserver(record);
    observer.observe(el);
    return () => observer.disconnect();
  }, [open, transitioning]);

  // 在浏览器绘制前同步冻结 / 解冻宽度，避免动画首帧内容先被压窄。
  // 还没量到过展开宽度（例如一打开页面面板就是收起态）时，用调用方给的默认宽度兜底。
  useLayoutEffect(() => {
    if (!open || transitioning) {
      setFrozenWidth(lastWidthRef.current ?? fallbackWidth);
      if (!open) return;
      // 展开：等库把目标 flex-grow 写入 DOM 后（首帧绘制前）校正为实际展开宽度
      const el = ref.current;
      if (!el) return;
      const frame = window.requestAnimationFrame(() => {
        const target = measureExpandedPanelWidth(el);
        if (target) setFrozenWidth(target);
      });
      return () => window.cancelAnimationFrame(frame);
    }
    setFrozenWidth(null);
  }, [fallbackWidth, open, transitioning]);

  return {
    ref,
    style: frozenWidth ? { width: frozenWidth, minWidth: frozenWidth } : undefined,
  };
}
