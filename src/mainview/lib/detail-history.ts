import { useCallback, useMemo, useReducer } from "react";

/**
 * Component-local back/forward history for a detail panel.
 * State is a list of entries plus a cursor. Closing the detail resets it.
 */
export interface DetailHistoryState<T> {
  entries: readonly T[];
  index: number;
}

export type IsSameEntry<T> = (a: T, b: T) => boolean;

export type DetailHistoryAction<T> =
  | { type: "push"; entry: T; isSame?: IsSameEntry<T> }
  | { type: "back" }
  | { type: "forward" }
  | { type: "reset" };

export const emptyDetailHistory = <T>(): DetailHistoryState<T> => ({ entries: [], index: -1 });

/**
 * Pure transition function.
 * - Pushing after going back drops the forward entries.
 * - Pushing an entry equal to the current one is a no-op, so re-opening the same view
 *   does not add duplicate history entries.
 */
export function detailHistoryReducer<T>(
  state: DetailHistoryState<T>,
  action: DetailHistoryAction<T>,
): DetailHistoryState<T> {
  switch (action.type) {
    case "push": {
      const current = state.entries[state.index];
      if (current !== undefined && action.isSame?.(current, action.entry)) return state;
      const entries = [...state.entries.slice(0, state.index + 1), action.entry];
      return { entries, index: entries.length - 1 };
    }
    case "back":
      return state.index > 0 ? { ...state, index: state.index - 1 } : state;
    case "forward":
      return state.index < state.entries.length - 1 ? { ...state, index: state.index + 1 } : state;
    case "reset":
      // Already empty: keep the same state so React skips the re-render.
      return state.entries.length === 0 ? state : emptyDetailHistory<T>();
  }
}

export interface DetailHistory<T> {
  /** The entry being shown, or null when the detail is closed. */
  current: T | null;
  canBack: boolean;
  canForward: boolean;
  push: (entry: T) => void;
  back: () => void;
  forward: () => void;
  /** Clears all history, which closes the detail. */
  close: () => void;
}

/** The navigation part of a detail history that a header needs. */
export type DetailHistoryNav = Pick<
  DetailHistory<unknown>,
  "canBack" | "canForward" | "back" | "forward"
>;

/**
 * @param isSame optional equality used to skip duplicate pushes. Pass a module-level
 * function so the returned callbacks stay stable.
 */
export function useDetailHistory<T>(isSame?: IsSameEntry<T>): DetailHistory<T> {
  const [state, dispatch] = useReducer(detailHistoryReducer<T>, undefined, () =>
    emptyDetailHistory<T>(),
  );

  const push = useCallback((entry: T) => dispatch({ type: "push", entry, isSame }), [isSame]);
  const back = useCallback(() => dispatch({ type: "back" }), []);
  const forward = useCallback(() => dispatch({ type: "forward" }), []);
  const close = useCallback(() => dispatch({ type: "reset" }), []);

  return useMemo(
    () => ({
      current: state.entries[state.index] ?? null,
      canBack: state.index > 0,
      canForward: state.index < state.entries.length - 1,
      push,
      back,
      forward,
      close,
    }),
    [state, push, back, forward, close],
  );
}
