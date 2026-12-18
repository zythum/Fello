import { lazy, type ComponentType } from "react";

type ComponentOf<M, K extends keyof M> = Extract<M[K], ComponentType<any>>;

/**
 * 支持具名导出的 lazy 包装，保留组件的 props 类型。
 *
 * `preload()` 提前把 chunk 拉下来：模块系统会缓存，之后真正渲染时不会再下载一次。
 */
export function lazyNamed<M, K extends keyof M>(loader: () => Promise<M>, name: K) {
  const load = () => loader().then((mod) => ({ default: mod[name] as ComponentOf<M, K> }));
  return Object.assign(lazy(load), {
    preload: () => {
      void load().catch(() => {});
    },
  });
}

/**
 * 浏览器空闲时依次执行预加载；返回取消函数（用于 effect 清理）。
 *
 * 路由与文件查看器默认走 startTransition，chunk 没到时界面会停在旧内容上没有反馈；
 * 对最常用的部分提前下载，既避免这种等待，也不增加首屏体积。
 */
export function preloadWhenIdle(tasks: Array<() => void>): () => void {
  const run = () => tasks.forEach((task) => task());
  if (typeof requestIdleCallback === "function") {
    const id = requestIdleCallback(run, { timeout: 3000 });
    return () => cancelIdleCallback(id);
  }
  // Safari 没有 requestIdleCallback。
  const id = window.setTimeout(run, 1000);
  return () => window.clearTimeout(id);
}
