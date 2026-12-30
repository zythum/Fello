import { Cron } from "croner";
import type { McpServer, SessionNotification } from "@agentclientprotocol/sdk";
import { store, normalizeRemainingRuns } from "./store";
import { NOTIFICATION_SUMMARY_LENGTH } from "../../shared/constants";
import { summarizeTaskOutput } from "../../shared/turn-summary";
import type { BackendContext } from "../types";
import type { InferenceFailure, InferenceModule } from "../inference";
import { buildMcpHeadersWithOAuthToken, prepareMcpOAuthHeadersForStdioAgents } from "../mcp-oauth";
import type { Schedule, Task, SessionNotificationFelloExt } from "../../shared/schema";

// ── Types ────────────────────────────────────────────────────────────

export interface AutomationModule {
  listSchedules: () => (Schedule & { nextRunAt: number | null })[];
  createSchedule: (params: {
    name: string;
    agentId: string;
    modelId?: string;
    prompt: string;
    cron: Schedule["cron"];
    remainingRuns?: Schedule["remainingRuns"];
    features?: Schedule["features"];
    mcpServers?: Schedule["mcpServers"];
  }) => Schedule;
  updateSchedule: (scheduleId: string, updates: Partial<Schedule>) => Schedule;
  deleteSchedule: (scheduleId: string) => void;
  executeTask: (scheduleId: string, source?: "cron" | "manual") => Promise<Task>;
  listTasks: (scheduleId: string) => Task[];
  getTaskDir: (scheduleId: string, taskId: string) => string;
  deleteTask: (scheduleId: string, taskId: string) => void;
  setTaskRead: (scheduleId: string, taskId: string, read: boolean) => Task;
  stopAllCrons: () => void;
}

// ── Factory ──────────────────────────────────────────────────────────

export function createAutomationModule(
  ctx: BackendContext,
  deps: { inference: InferenceModule },
): AutomationModule {
  const { sendEvent, storage } = ctx;
  const { inference } = deps;

  // ── Scheduler state ────────────────────────────────────────────────

  const scheduledCrons = new Map<string, Cron>();
  /** scheduleId → 正在运行的任务 id（同一计划同时只跑一个任务） */
  const runningTasks = new Map<string, string>();
  /**
   * 运行期间被用户删除的任务（「scheduleId:taskId」）。运行无法中断，收尾时不能再写回
   * task.json、会话快照与 schedule.json，否则已删除的任务 / 计划会以幽灵形式复活。
   * 删除整个计划时，会把它的运行中任务一并登记（见 deleteSchedule）。
   */
  const deletedTasks = new Set<string>();

  const taskKey = (scheduleId: string, taskId: string) => scheduleId + ":" + taskId;

  function getNextRun(schedule: Schedule): number | null {
    // 单次计划：已执行（remainingRuns 归零）或已过期都视为无下次；否则返回计划时间点本身
    // （不要走 job.nextDate()：once 的时间点若已过去，cron 库会抛异常）
    if (schedule.cron.type === "once") {
      if (isRunLimitReached(schedule)) return null;
      const at = schedule.cron.at;
      return at && at > Date.now() ? at : null;
    }
    const job = scheduledCrons.get(schedule.id);
    if (!job) return null;
    try {
      return job.nextRun()?.getTime() ?? null;
    } catch {
      return null;
    }
  }

  /** 剩余执行次数已耗尽（remainingRuns 为 null 表示不限次数） */
  function isRunLimitReached(schedule: Schedule): boolean {
    return schedule.remainingRuns !== null && schedule.remainingRuns <= 0;
  }

  /** 消耗一次执行配额；归零后注销 cron，避免继续触发 */
  function consumeRun(schedule: Schedule) {
    if (schedule.remainingRuns === null) return;
    schedule.remainingRuns = Math.max(0, schedule.remainingRuns - 1);
    schedule.updatedAt = Date.now();
    store.saveSchedule(schedule);
    if (isRunLimitReached(schedule)) {
      unscheduleCron(schedule.id);
      console.log(`[Automation] "${schedule.name}" reached its run limit, unscheduled`);
    }
    sendEvent("schedules-changed", undefined);
  }

  function scheduleCron(schedule: Schedule) {
    unscheduleCron(schedule.id);
    if (isRunLimitReached(schedule)) return;

    // 单次计划：用 Date 一次性调度（传入 Date 时 croner 只触发一次）
    if (schedule.cron.type === "once") {
      const at = schedule.cron.at;
      // 已过期的时间点不注册；启动时由 restoreActiveSchedules 判定为「已错过」
      if (!at || at <= Date.now()) return;
      try {
        const onceJob = new Cron(new Date(at), async () => {
          try {
            await executeTask(schedule.id, "cron");
          } catch (err) {
            console.error(`[Automation] Failed to run once task for "${schedule.name}":`, err);
          } finally {
            unscheduleCron(schedule.id);
          }
        });
        scheduledCrons.set(schedule.id, onceJob);
        console.log(
          `[Automation] Scheduled once "${schedule.name}" at ${new Date(at).toLocaleString(storage.getSettings().i18n?.language)}`,
        );
      } catch (err) {
        console.error(`[Automation] Failed to schedule once "${schedule.name}":`, err);
      }
      return;
    }

    if (schedule.cron.type !== "cron" || !schedule.cron.expr) return;
    try {
      const cronJob = new Cron(schedule.cron.expr, { mode: "5-part" }, async () => {
        if (runningTasks.has(schedule.id)) return;
        try {
          await executeTask(schedule.id, "cron");
        } catch (err) {
          console.error(`[Automation] Failed to start task for "${schedule.name}":`, err);
        }
      });
      scheduledCrons.set(schedule.id, cronJob);
      const next = getNextRun(schedule);
      console.log(
        `[Automation] Scheduled "${schedule.name}" (${schedule.cron.expr}) next: ${next ? new Date(next).toLocaleString(storage.getSettings().i18n?.language) : "?"}`,
      );
    } catch (err) {
      console.error(`[Automation] Failed to schedule "${schedule.name}":`, err);
    }
  }

  function unscheduleCron(scheduleId: string) {
    const existing = scheduledCrons.get(scheduleId);
    if (existing) {
      existing.stop();
      scheduledCrons.delete(scheduleId);
    }
  }

  function stopAllCrons() {
    for (const job of scheduledCrons.values()) job.stop();
    scheduledCrons.clear();
  }

  function restoreActiveSchedules() {
    const schedules = store.listSchedules();
    for (const s of schedules) {
      if (s.cron.type === "cron" && s.cron.expr) {
        scheduleCron(s);
      } else if (s.cron.type === "once") {
        // 已执行过（remainingRuns 归零）：不再恢复
        if (isRunLimitReached(s)) continue;
        const at = s.cron.at;
        if (at && at > Date.now()) {
          scheduleCron(s);
        } else {
          // 应用关闭期间错过：不补跑，仅保留记录（UI 依据 remainingRuns>0 且时间已过显示「已错过」）
          console.log(
            `[Automation] "${s.name}" once trigger missed (scheduled at ${at ? new Date(at).toLocaleString(storage.getSettings().i18n?.language) : "?"})`,
          );
        }
      }
    }
    console.log(`[Automation] Restored ${scheduledCrons.size} active schedule(s)`);
  }

  // ── Runner ─────────────────────────────────────────────────────────

  async function buildAutomationMcpServers(mcpIds: string[]): Promise<McpServer[]> {
    const settings = storage.getSettings();
    const servers: McpServer[] = [];
    // 与普通会话一致：把 Fello 的 OAuth 凭证以 Authorization 头注入给 stdio agent
    // （必要时刷新 / 走授权流程；无头环境没有窗口时授权会立刻失败并跳过该 server）。
    const oauthTokens = await prepareMcpOAuthHeadersForStdioAgents(mcpIds);
    for (const id of mcpIds) {
      const config = settings.mcpServers?.find((s) => s.id === id);
      if (!config) continue;
      if (config.type === "stdio") {
        servers.push({
          name: id,
          command: config.command,
          args: config.args,
          env: Object.entries(config.env).map(([k, v]) => ({ name: k, value: v })),
        });
      } else if (config.type === "http") {
        servers.push({
          type: "http",
          name: id,
          url: config.url,
          headers: buildMcpHeadersWithOAuthToken(config.headers, oauthTokens.get(id)),
        });
      } else if (config.type === "sse") {
        servers.push({
          type: "sse",
          name: id,
          url: config.url,
          headers: buildMcpHeadersWithOAuthToken(config.headers, oauthTokens.get(id)),
        });
      }
    }
    return servers;
  }

  /**
   * 写入任务会话快照。成功与失败都写；失败时把错误信息放进 meta，
   * 即使还没有任何通知也保留 prompt、终端日志与失败原因。
   */
  function writeTaskConversation(
    schedule: Schedule,
    taskId: string,
    startedAt: number,
    notifications: SessionNotification[],
    terminalLogs: Record<string, string>,
    error?: string,
  ) {
    // 任务已被删除：不再落盘，避免把已删除的任务目录建回来
    if (deletedTasks.has(taskKey(schedule.id, taskId))) return;

    const enriched: SessionNotificationFelloExt[] = notifications.map((n, i) => ({
      ...n,
      update: {
        ...n.update,
        _meta: {
          ...n.update?._meta,
          fello: {
            ...(n.update?._meta?.fello as {}),
            receivedAt: Date.now(),
            displayId: `auto-${i}`,
          },
        },
      },
    }));

    store.writeTaskFile(
      schedule.id,
      taskId,
      ".fello-conversation.json",
      JSON.stringify(
        {
          __type: "fello-conversation",
          meta: {
            name: schedule.name,
            agentId: schedule.agentId,
            modelId: schedule.modelId ?? null,
            prompt: schedule.prompt,
            startedAt,
            completedAt: Date.now(),
            ...(error ? { error } : {}),
          },
          notifications: enriched,
          terminalLogs,
        },
        null,
        2,
      ),
    );
  }

  async function executeTask(
    scheduleId: string,
    source: "cron" | "manual" = "manual",
  ): Promise<Task> {
    if (runningTasks.has(scheduleId)) throw new Error("Schedule task is already running");

    const schedule = store.getSchedule(scheduleId);
    if (!schedule) throw new Error("Schedule not found");
    // 执行次数只约束定时触发；手动触发不受剩余次数限制
    if (source === "cron" && isRunLimitReached(schedule))
      throw new Error("Schedule run limit reached");

    const taskId = String(Date.now());
    runningTasks.set(scheduleId, taskId);
    const startedAt = Date.now();
    const task: Task = {
      id: taskId,
      scheduleId,
      startedAt,
      completedAt: null,
      status: "running",
      readAt: null,
    };

    store.saveTask(scheduleId, task);
    sendEvent("task-update", { scheduleId, task });

    // 在「触发瞬间」记录 lastRunAt：自动与手动触发都写，成功、失败都写
    schedule.lastRunAt = Date.now();
    schedule.updatedAt = Date.now();
    store.saveSchedule(schedule);
    sendEvent("schedules-changed", undefined);

    const taskDir = store.taskDir(scheduleId, taskId);
    const partial: { value: InferenceFailure | null } = { value: null };

    try {
      // 自动触发消耗一次执行配额：周期计划自减 remainingRuns，单次计划由 1 归 0；
      // 手动触发不扣次数（「现在就跑一次」）
      if (source === "cron") consumeRun(schedule);

      const mcpServers = await buildAutomationMcpServers(schedule.mcpServers ?? []);

      const result = await inference.runInference({
        agentId: schedule.agentId,
        prompt: schedule.prompt,
        model: schedule.modelId ?? undefined,
        cwd: taskDir,
        mcpServers,
        features: schedule.features ?? [],
        onError: (failure) => {
          partial.value = failure;
        },
      });

      writeTaskConversation(schedule, taskId, startedAt, result.notifications, result.terminalLogs);

      // 计划可能在运行期间被删除：只丢弃本轮结果，不再把 schedule.json 写回来
      if (!deletedTasks.has(taskKey(scheduleId, taskId))) {
        schedule.updatedAt = Date.now();
        store.saveSchedule(schedule);
        sendEvent("schedules-changed", undefined);
      }

      task.completedAt = Date.now();
      task.status = "success";
      task.summary = summarizeTaskOutput(result.notifications);
      const notificationSummary = summarizeTaskOutput(
        result.notifications,
        NOTIFICATION_SUMMARY_LENGTH,
      );
      // 运行期间用户可能已打开过详情并置为已读，完成时不要用启动时的快照覆盖 readAt
      task.readAt = store.getTask(scheduleId, taskId)?.readAt ?? null;
      if (!deletedTasks.has(taskKey(scheduleId, taskId))) {
        store.saveTask(scheduleId, task);
        sendEvent("task-update", { scheduleId, task });
        sendEvent("automation-task-finished", {
          scheduleId,
          scheduleName: schedule.name,
          taskId,
          status: "success",
          ...(notificationSummary ? { summary: notificationSummary } : {}),
        });
      }
      return task;
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      // 失败时也保存会话快照，方便从文件面板查看过程、终端日志与失败原因
      try {
        writeTaskConversation(
          schedule,
          taskId,
          startedAt,
          partial.value?.notifications ?? [],
          partial.value?.terminalLogs ?? {},
          errorMessage,
        );
      } catch (snapshotErr) {
        console.error(`[Automation] Failed to write failure snapshot:`, snapshotErr);
      }
      task.completedAt = Date.now();
      task.status = "error";
      task.error = errorMessage;
      // 同成功路径：保留运行期间已写入的已读状态
      task.readAt = store.getTask(scheduleId, taskId)?.readAt ?? null;
      if (!deletedTasks.has(taskKey(scheduleId, taskId))) {
        store.saveTask(scheduleId, task);
        sendEvent("task-update", { scheduleId, task });
        sendEvent("automation-task-finished", {
          scheduleId,
          scheduleName: schedule.name,
          taskId,
          status: "error",
        });
      }
      console.error(`[Automation] Task failed:`, errorMessage);
      return task;
    } finally {
      runningTasks.delete(scheduleId);
      // 运行期间被删除的任务：工具写入可能已经把目录建回来，收尾时再清一次并通知列表。
      // 若整个计划也已删除，则连计划目录一起清掉（否则会留下没有 schedule.json 的空壳）。
      if (deletedTasks.delete(taskKey(scheduleId, taskId))) {
        try {
          if (store.getSchedule(scheduleId)) {
            store.deleteTask(scheduleId, taskId);
            sendEvent("tasks-changed", { scheduleId });
          } else {
            store.deleteSchedule(scheduleId);
            sendEvent("schedules-changed", undefined);
          }
        } catch (err) {
          // 清理是 best-effort：文件可能被短暂占用（Windows），不能让异常覆盖本次运行的结果
          console.error("[Automation] Failed to clean up deleted task/schedule:", err);
        }
      }
    }
  }

  // ── Schedule CRUD ──────────────────────────────────────────────────

  function listSchedules() {
    return store.listSchedules().map((s) => ({ ...s, nextRunAt: getNextRun(s) }));
  }

  function createSchedule(params: {
    name: string;
    agentId: string;
    modelId?: string;
    prompt: string;
    cron: Schedule["cron"];
    remainingRuns?: Schedule["remainingRuns"];
    features?: Schedule["features"];
    mcpServers?: Schedule["mcpServers"];
  }): Schedule {
    const schedule = store.createSchedule(params);
    if (schedule.cron.type !== "manual") scheduleCron(schedule);
    return schedule;
  }

  function updateSchedule(scheduleId: string, updates: Partial<Schedule>): Schedule {
    const schedule = store.getSchedule(scheduleId);
    if (!schedule) throw new Error("Schedule not found");
    Object.assign(schedule, updates);
    if (schedule.cron.type === "once") {
      // 单次计划用 remainingRuns 作为「是否已执行」标记（1 = 待执行，0 = 已执行）。
      // 保存为单次时一律重置为 1，确保每次配置都是一次干净的待执行。
      schedule.remainingRuns = 1;
    } else if ("remainingRuns" in updates) {
      schedule.remainingRuns = normalizeRemainingRuns(updates.remainingRuns);
    }
    schedule.updatedAt = Date.now();
    store.saveSchedule(schedule);
    if (schedule.cron.type !== "manual") scheduleCron(schedule);
    else unscheduleCron(scheduleId);
    return schedule;
  }

  function deleteSchedule(scheduleId: string) {
    // 运行中的任务一并作废：登记墓碑后，收尾既不会写回 task.json / 会话快照，
    // 也不会把 schedule.json 建回来；finally 里再把计划目录清一次。
    const runningTaskId = runningTasks.get(scheduleId);
    if (runningTaskId) deletedTasks.add(taskKey(scheduleId, runningTaskId));
    unscheduleCron(scheduleId);
    store.deleteSchedule(scheduleId);
  }

  function listTasks(scheduleId: string) {
    return store.listTasks(scheduleId);
  }
  function getTaskDir(scheduleId: string, taskId: string) {
    return store.taskDir(scheduleId, taskId);
  }
  function deleteTask(scheduleId: string, taskId: string) {
    // 运行中的任务也允许删除：登记墓碑，运行收尾时不再写回记录与快照
    if (store.getTask(scheduleId, taskId)?.status === "running") {
      deletedTasks.add(taskKey(scheduleId, taskId));
    }
    store.deleteTask(scheduleId, taskId);
    // 批量删除由前端逐条调用，前端会合并短时间内的多次通知
    sendEvent("tasks-changed", { scheduleId });
  }

  /** 设置单条任务的已读/未读状态；批量操作由前端逐条调用 */
  function setTaskRead(scheduleId: string, taskId: string, read: boolean): Task {
    const task = store.getTask(scheduleId, taskId);
    if (!task) throw new Error("Task not found");
    // 状态没有变化时不写盘、不广播（旧数据 readAt 缺失按已读处理）
    if (read ? task.readAt != null : task.readAt === null) return task;
    task.readAt = read ? Date.now() : null;
    store.saveTask(scheduleId, task);
    sendEvent("task-update", { scheduleId, task });
    return task;
  }

  // ── Init: restore crons ────────────────────────────────────────────
  restoreActiveSchedules();

  return {
    listSchedules,
    createSchedule,
    updateSchedule,
    deleteSchedule,
    executeTask,
    listTasks,
    getTaskDir,
    deleteTask,
    setTaskRead,
    stopAllCrons,
  };
}
