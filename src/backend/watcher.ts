import { statSync, watch, type FSWatcher } from "fs";
import watcher from "@parcel/watcher";
import { join, relative } from "path";
import type { BackendContext } from "./types";
import { toPosixPath } from "../shared/node/path-utils";
import { isSelfWrite } from "./self-write";
import { assistantProjectId } from "../shared/assistant";
import { assistantWorkspacePath, listAssistantConfigs } from "../assistant/config";
import { getGitDir } from "./project/git-utils";

const MAX_BATCH_CHANGES = 1000;

const IGNORE = [
  "**/.git/**",
  "**/.svn/**",
  "**/.hg/**",
  "**/node_modules/**",
  "**/bower_components/**",
  "**/.cache/**",
  "**/venv/**",
  "**/.venv/**",
  "**/vendor/**",
  "**/__pycache__/**",
];

/**
 * 监听 git 目录里会影响 `git status` / HEAD 内容的文件，监听数固定为 2（git 目录本身 + `logs/`），
 * 与分支数、提交数、`.git` 里有多少其他目录（objects、annex、modules 等）都无关。
 *
 * 之所以不用 @parcel/watcher：它只有 ignore 没有 include，并且递归监听。Linux 上递归监听
 * 每个目录占一个 inotify watch，黑名单写不全就会把 `.git` 里未知的大目录也监听起来。
 * `fs.watch` 不递归，只看这两个目录的直接子项。
 *
 * 关心的文件：
 * - `index`：暂存、取消暂存、`rm --cached` 等
 * - `HEAD`：切换分支、detached HEAD
 * - `logs/HEAD`：HEAD 的 reflog，commit / reset / merge / rebase 等移动 HEAD 的操作都会追加一行，
 *   因此不必监听 `refs/**`
 *
 * git 更新 `index` / `HEAD` 是「写 .lock 再重命名」，目录监听能收到重命名事件；`*.lock` 本身被忽略。
 */
interface GitDirWatcher {
  close: () => void;
}

function watchGitDir(
  gitDir: string,
  onChange: () => void,
  options: { debounceMs?: number; onError?: (error: unknown) => void } = {},
): GitDirWatcher {
  const { debounceMs = 200, onError } = options;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let logsWatcher: FSWatcher | null = null;

  const trigger = () => {
    if (closed) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (!closed) onChange();
    }, debounceMs);
  };

  const openWatcher = (
    dir: string,
    isRelevant: (filename: string) => boolean,
    onBroken?: () => void,
  ): FSWatcher => {
    const fsWatcher = watch(dir, { persistent: false }, (_event, filename) => {
      // 个别平台拿不到文件名，保守地当作相关
      if (filename === null || filename === undefined) return trigger();
      const name = filename.toString();
      if (isRelevant(name)) trigger();
    });
    // 目录被删除等情况会抛 error；不处理会变成未捕获异常，拖垮整个进程
    fsWatcher.on("error", (error) => {
      onError?.(error);
      onBroken?.();
    });
    return fsWatcher;
  };

  // `logs/` 不一定存在（新仓库第一次提交前，或 core.logAllRefUpdates=false）；缺失时跳过，
  // 等 git 目录里出现 `logs` 再补上。`logs/` 被删除导致监听出错时同样关掉并置空，
  // 之后它重新出现会再补上。
  const tryOpenLogsWatcher = () => {
    if (closed || logsWatcher) return;
    try {
      const opened: FSWatcher = openWatcher(
        join(gitDir, "logs"),
        (name) => name === "HEAD",
        () => {
          opened.close();
          if (logsWatcher === opened) logsWatcher = null;
        },
      );
      logsWatcher = opened;
    } catch {
      logsWatcher = null;
    }
  };

  const gitDirWatcher = openWatcher(gitDir, (name) => {
    if (name === "logs") tryOpenLogsWatcher();
    return name === "index" || name === "HEAD" || name === "logs";
  });
  tryOpenLogsWatcher();

  return {
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      timer = null;
      gitDirWatcher.close();
      logsWatcher?.close();
      logsWatcher = null;
    },
  };
}

export interface WatcherModule {
  syncWatchers: () => Promise<void>;
  stopAll: () => Promise<void>;
}

export function createWatcherModule(ctx: BackendContext): WatcherModule {
  const { sendEvent, storage } = ctx;
  const subscriptions = new Map<string, watcher.AsyncSubscription>();
  // 与 subscriptions 同生命周期：项目被移除、开关关闭、stopAll 时一并退订。
  // 不是 git 仓库的项目没有条目。
  const gitSubscriptions = new Map<string, GitDirWatcher>();

  function isFileWatcherEnabled(): boolean {
    return storage.getSettings().fileWatcher?.enabled ?? true;
  }

  async function runSync() {
    const enabled = isFileWatcherEnabled();
    const projects = storage.listProjects();
    const currentProjects = new Map(projects.map((p) => [p.id, p]));
    // Assistant workspaces are virtual projects: watch each one so its file panel
    // receives the same fs-changed events as project sessions.
    //
    // 这里刻意不 mkdir：工作区目录由助理运行时（ensureAssistantDirectories / start）创建。
    // 同步是按磁盘列表重建视图的，若在这里建目录，一次「删除前发起的在途同步」就会把刚删掉的
    // 工作区目录重新建出来，留下没有 config.json 的孤儿目录。
    for (const assistant of listAssistantConfigs()) {
      const cwd = assistantWorkspacePath(assistant.id);
      const projectId = assistantProjectId(assistant.id);
      currentProjects.set(projectId, {
        id: projectId,
        title: assistant.name,
        cwd,
        createdAt: assistant.createdAt,
      });
    }

    if (!enabled) {
      await unsubscribeAll();
      return;
    }

    for (const projectId of [...subscriptions.keys()]) {
      if (!currentProjects.has(projectId)) {
        await unsubscribe(projectId);
      }
    }

    for (const [projectId, project] of currentProjects) {
      if (!subscriptions.has(projectId)) {
        await createWatcherSubscription(projectId, project.cwd);
      }
    }
  }

  /**
   * 停掉一个订阅：单个失败只记日志，不拖垮整轮同步；失败时保留条目，下一轮同步再试。
   */
  async function unsubscribe(projectId: string): Promise<void> {
    unsubscribeGit(projectId);
    const subscription = subscriptions.get(projectId);
    if (!subscription) return;
    try {
      await subscription.unsubscribe();
    } catch (error) {
      console.error(`[Watcher] Failed to unsubscribe ${projectId}:`, error);
      return;
    }
    subscriptions.delete(projectId);
  }

  function unsubscribeGit(projectId: string): void {
    gitSubscriptions.get(projectId)?.close();
    gitSubscriptions.delete(projectId);
  }

  async function unsubscribeAll(): Promise<void> {
    for (const projectId of [...subscriptions.keys()]) {
      await unsubscribe(projectId);
    }
  }

  // 同一时间只跑一轮同步：`updateSettings`、建/删项目、建/删助理都会触发，并发同步会重复
  // subscribe（map 里只留后一个，前一个原生订阅永久泄漏，fs-changed 事件翻倍）——期间再来的
  // 调用只记一次「跑完再来一轮」，保证最终一致。
  let syncing: Promise<void> | null = null;
  let resyncRequested = false;

  async function syncWatchers(): Promise<void> {
    if (syncing) {
      resyncRequested = true;
      return syncing;
    }
    syncing = (async () => {
      try {
        do {
          resyncRequested = false;
          await runSync();
        } while (resyncRequested);
      } finally {
        syncing = null;
      }
    })();
    return syncing;
  }

  async function createWatcherSubscription(projectId: string, cwd: string) {
    const changes = new Set<string>();
    let overflowed = false;
    let timeout: ReturnType<typeof setTimeout> | null = null;

    const flush = () => {
      if (changes.size > 0) {
        const allChanges = Array.from(changes);
        // 命中「应用自写」记录的变更单独标记，供前端区分自保存与外部修改
        const selfChanges = allChanges.filter((p) => {
          let st: ReturnType<typeof statSync> | undefined;
          try {
            st = statSync(join(cwd, p), { throwIfNoEntry: false });
          } catch {
            // stat 失败（如权限错误）时按非自写处理，避免中断整个事件派发
            st = undefined;
          }
          return isSelfWrite(projectId, p, st ? { mtimeMs: st.mtimeMs, size: st.size } : null);
        });
        sendEvent("fs-changed", {
          projectId,
          changes: allChanges,
          ...(selfChanges.length > 0 ? { selfChanges } : {}),
        });
        changes.clear();
        overflowed = false;
      }
    };

    const onChange = (path: string) => {
      if (!overflowed) {
        if (changes.size < MAX_BATCH_CHANGES) {
          changes.add(path);
        } else {
          overflowed = true;
          changes.clear();
          changes.add(".");
        }
      }
      if (timeout) clearTimeout(timeout);
      timeout = setTimeout(flush, 500);
    };

    try {
      const subscription = await watcher.subscribe(
        cwd,
        (err, events) => {
          if (err) {
            console.error(`[Watcher] Error for ${projectId} (${cwd}):`, err);
            return;
          }
          for (const event of events) {
            onChange(toPosixPath(relative(cwd, event.path)));
          }
        },
        { ignore: IGNORE },
      );
      subscriptions.set(projectId, subscription);
    } catch (err) {
      console.error(`[Watcher] Failed to subscribe for ${projectId} (${cwd}):`, err);
      return;
    }
    await createGitSubscription(projectId, cwd);
  }

  /**
   * 订阅项目所在仓库的 git 目录，变化时发 `git-changed`。非 git 项目直接跳过。
   * git 目录用 `git rev-parse` 解析，而不是拼 `<cwd>/.git`：worktree / submodule 里 `.git` 是文件，
   * cwd 也可能是仓库子目录。具体监听哪些文件、为什么监听数固定，见 watchGitDir 的注释。
   * 已知限制：项目目录里后来才 `git init` 时，工作区 watcher 忽略了 `.git`，不会收到事件，
   * 要等下一次 syncWatchers（重启、增删项目、改设置）才会补上订阅。
   */
  async function createGitSubscription(projectId: string, cwd: string) {
    try {
      const gitDir = await getGitDir(cwd);
      if (!gitDir) return;

      const gitWatcher = watchGitDir(gitDir, () => sendEvent("git-changed", { projectId }), {
        onError: (error) =>
          console.error(`[Watcher] Git dir error for ${projectId} (${gitDir}):`, error),
      });

      // 解析 git 目录期间项目可能已被移除或关闭监听：此时立即关闭，避免泄漏
      if (!subscriptions.has(projectId)) {
        gitWatcher.close();
        return;
      }
      gitSubscriptions.set(projectId, gitWatcher);
    } catch (err) {
      console.error(`[Watcher] Failed to subscribe git dir for ${projectId} (${cwd}):`, err);
    }
  }

  async function stopAll() {
    await unsubscribeAll();
  }

  // Fire initial sync
  void syncWatchers();

  return { syncWatchers, stopAll };
}
