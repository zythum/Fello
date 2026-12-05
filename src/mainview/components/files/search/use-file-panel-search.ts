import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { request } from "../../../backend";
import { extractErrorMessage } from "@/lib/utils";

/** 文件面板搜索结果的防抖时长；mention 补全用的是 100ms，列表搜索稍慢一点更稳。 */
const FILE_SEARCH_DEBOUNCE_MS = 150;

/** 面板列表一次展示的上限；mention 补全仍使用后端默认的 10 条。 */
const FILE_SEARCH_RESULT_LIMIT = 50;

/** 后端索引同时包含目录，多取一些再过滤，保证文件结果能填满列表。 */
const FILE_SEARCH_FETCH_LIMIT = 100;

export interface FileSearchResultItem {
  id: string;
  filename: string;
  isFolder: boolean;
  /** Fuse 匹配区间（闭区间，索引对应 POSIX `id`）。 */
  matches?: Array<[number, number]>;
}

interface FileSearchState {
  open: boolean;
  query: string;
  results: FileSearchResultItem[];
  /** 与 results 属于同一次搜索快照；新结果到达时一起替换。 */
  deletedIds: Set<string>;
  loading: boolean;
  activeIndex: number;
}

function createEmptySearchState(): FileSearchState {
  return {
    open: false,
    query: "",
    results: [],
    deletedIds: new Set(),
    loading: false,
    activeIndex: 0,
  };
}

/** 与文件树的隐藏规则一致：隐藏某个路径时，其子树也一并隐藏。 */
function isHiddenPath(id: string, hiddenPaths: ReadonlySet<string>): boolean {
  for (const hidden of hiddenPaths) {
    if (id === hidden || id.startsWith(`${hidden}/`)) return true;
  }
  return false;
}

export function useFilePanelSearch({
  projectId,
  hiddenPaths,
}: {
  projectId: string;
  /** 与文件树的 hiddenPaths 一致（如自动化任务的 task.json）。 */
  hiddenPaths: string[];
}) {
  const [state, setState] = useState<FileSearchState>(createEmptySearchState);
  const requestIdRef = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const hiddenSet = useMemo(() => new Set(hiddenPaths), [hiddenPaths]);
  // 面板只列文件；目录命中的结果没有可预览的目标，仍从树里浏览。
  const results = useMemo(
    () =>
      state.results
        .filter((item) => !item.isFolder && !isHiddenPath(item.id, hiddenSet))
        .slice(0, FILE_SEARCH_RESULT_LIMIT),
    [state.results, hiddenSet],
  );
  const activeIndex = results.length === 0 ? 0 : Math.min(state.activeIndex, results.length - 1);
  const hasQuery = state.query.trim().length > 0;

  const markDeleted = useCallback((id: string) => {
    setState((prev) => {
      if (prev.deletedIds.has(id)) return prev;
      const next = new Set(prev.deletedIds);
      next.add(id);
      return { ...prev, deletedIds: next };
    });
  }, []);

  const openSearch = useCallback(() => {
    requestIdRef.current += 1;
    setState({ ...createEmptySearchState(), open: true });
  }, []);

  const closeSearch = useCallback(() => {
    requestIdRef.current += 1;
    setState(createEmptySearchState());
  }, []);

  const setQuery = useCallback((query: string) => {
    setState((prev) => ({ ...prev, query, activeIndex: 0 }));
  }, []);

  const setActiveIndex = useCallback((index: number) => {
    setState((prev) => (prev.activeIndex === index ? prev : { ...prev, activeIndex: index }));
  }, []);

  const moveActive = useCallback(
    (delta: number) => {
      setState((prev) => {
        if (results.length === 0) return prev;
        const current = Math.min(prev.activeIndex, results.length - 1);
        const next = Math.max(0, Math.min(results.length - 1, current + delta));
        return next === prev.activeIndex ? prev : { ...prev, activeIndex: next };
      });
    },
    [results.length],
  );

  // 切换项目时退出搜索，避免把上一个项目的搜索结果带到新项目。
  useEffect(() => {
    requestIdRef.current += 1;
    // eslint-disable-next-line react/set-state-in-effect
    setState(createEmptySearchState());
  }, [projectId]);

  useEffect(() => {
    if (!state.open) return;

    const query = state.query.trim();
    if (!query) {
      requestIdRef.current += 1;
      // eslint-disable-next-line react/set-state-in-effect
      setState((prev) =>
        prev.loading ||
        prev.results.length > 0 ||
        prev.activeIndex !== 0 ||
        prev.deletedIds.size > 0
          ? { ...prev, results: [], deletedIds: new Set(), loading: false, activeIndex: 0 }
          : prev,
      );
      return;
    }

    // 保留上一次结果直到新结果到达，避免每敲一个字列表闪空。
    // eslint-disable-next-line react/set-state-in-effect
    setState((prev) => (prev.loading ? prev : { ...prev, loading: true }));

    const requestId = ++requestIdRef.current;
    const timer = window.setTimeout(() => {
      request
        .searchFiles({ projectId, query, limit: FILE_SEARCH_FETCH_LIMIT })
        .then((items) => {
          if (requestId !== requestIdRef.current) return;
          // 每次搜索都是独立快照：新结果与新的 deletedIds 一起替换。
          setState((prev) => ({
            ...prev,
            results: items,
            deletedIds: new Set(),
            loading: false,
            activeIndex: 0,
          }));
        })
        .catch((err) => {
          if (requestId !== requestIdRef.current) return;
          console.error("File search failed:", extractErrorMessage(err));
          setState((prev) => ({
            ...prev,
            results: [],
            deletedIds: new Set(),
            loading: false,
            activeIndex: 0,
          }));
        });
    }, FILE_SEARCH_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
      // 输入变化 / 关闭 / 卸载时让在途响应失效。
      requestIdRef.current += 1;
    };
  }, [state.open, state.query, projectId]);

  return {
    inputRef,
    open: state.open,
    query: state.query,
    hasQuery,
    results,
    loading: state.loading,
    activeIndex,
    deletedIds: state.deletedIds,
    openSearch,
    closeSearch,
    setQuery,
    setActiveIndex,
    moveActive,
    markDeleted,
  };
}
