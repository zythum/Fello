/**
 * 「这个事件要不要通知、通知什么」的唯一来源。
 *
 * 桌面端（Electron 原生通知）和 Web Push 都从这里取标题、正文和点击目标，规则只维护一份。
 * 这里只管内容和开关；「用户是不是正看着目标」「设备在不在前台」由各自的调用方判断。
 */
import type {
  AskUserRequest,
  FelloIPCSchema,
  SessionInfo,
  SettingNotificationInfo,
} from "../../shared/schema";
import { resolveSessionTitle } from "../../shared/session-title";

type Events = FelloIPCSchema["events"];

/** 点击通知后要打开的位置。 */
export type NotificationTarget =
  | { kind: "session"; sessionId: string }
  | { kind: "assistant"; assistantId: string }
  | { kind: "automation-task"; scheduleId: string; taskId: string };

export interface NotificationContent {
  /** 同一个 id 的通知互相替换。 */
  id: string;
  title: string;
  body: string;
  target: NotificationTarget;
}

export interface NotificationDeps {
  getSettings: () => SettingNotificationInfo;
  getSession: (sessionId: string) => SessionInfo | null | undefined;
  isAssistantSession: (id: string) => boolean;
  isAssistantAvailable: (id: string) => boolean;
  t: (key: string) => string;
}

/** 应用内路由（不含 `#`），WebUI 与桌面端共用同一套 HashRouter。 */
export function targetToRoute(target: NotificationTarget): string {
  switch (target.kind) {
    case "session":
      return `/session-view/${encodeURIComponent(target.sessionId)}`;
    case "assistant":
      return `/assistant/${encodeURIComponent(target.assistantId)}`;
    case "automation-task":
      return `/automation/schedule/${encodeURIComponent(target.scheduleId)}/task/${encodeURIComponent(target.taskId)}`;
  }
}

function describeAskUser(
  request: AskUserRequest,
  deps: NotificationDeps,
): NotificationContent | null {
  if (!deps.getSettings().askUser) return null;
  return {
    id: request.askUserId,
    title: deps.t("askUser.notificationTitle"),
    body: request.title.trim() || deps.t("askUser.notificationBody"),
    target: deps.isAssistantSession(request.sessionId)
      ? { kind: "assistant", assistantId: request.sessionId }
      : { kind: "session", sessionId: request.sessionId },
  };
}

function describeReminder(
  reminder: Events["assistant-reminder-due"],
  deps: NotificationDeps,
): NotificationContent | null {
  if (!deps.getSettings().reminder) return null;
  return {
    id: `reminder:${reminder.assistantId}:${reminder.id}:${reminder.dueAt}`,
    title: reminder.name || deps.t("reminder.notificationTitle"),
    body: reminder.text,
    target: { kind: "assistant", assistantId: reminder.assistantId },
  };
}

function describePromptEnd(
  event: Events["prompt-end"],
  deps: NotificationDeps,
): NotificationContent | null {
  if (!deps.getSettings().promptEnd) return null;
  // User cancelled: they already know.
  if (event.stopReason === "cancelled") return null;
  // A reminder-triggered turn: the reminder notification already told the user (or, with
  // notify=false, they asked not to be disturbed).
  if (event.source === "reminder") return null;

  const isAssistant = deps.isAssistantSession(event.sessionId);
  const session = isAssistant ? undefined : deps.getSession(event.sessionId);
  if (isAssistant ? !deps.isAssistantAvailable(event.sessionId) : !session) return null;

  const failed = Boolean(event.error) || (event.stopReason && event.stopReason !== "end_turn");
  const title = session
    ? resolveSessionTitle(session).trim() || deps.t("promptEnd.fallbackTitle")
    : (event.name ?? "").trim() || deps.t("promptEnd.assistantTitle");
  return {
    id: `prompt-end:${event.sessionId}`,
    title,
    body: failed ? deps.t("promptEnd.bodyFailed") : event.summary || deps.t("promptEnd.bodyDone"),
    target: isAssistant
      ? { kind: "assistant", assistantId: event.sessionId }
      : { kind: "session", sessionId: event.sessionId },
  };
}

function describeAutomation(
  event: Events["automation-task-finished"],
  deps: NotificationDeps,
): NotificationContent | null {
  if (!deps.getSettings().automation) return null;
  return {
    id: `automation:${event.scheduleId}:${event.taskId}`,
    title: event.scheduleName.trim() || deps.t("automation.fallbackTitle"),
    body:
      event.status === "error"
        ? deps.t("automation.bodyFailed")
        : event.summary || deps.t("automation.bodyDone"),
    target: { kind: "automation-task", scheduleId: event.scheduleId, taskId: event.taskId },
  };
}

/** 能产生系统通知的事件；其余事件返回 null。 */
export function describeNotification<K extends keyof Events>(
  channel: K,
  payload: Events[K],
  deps: NotificationDeps,
): NotificationContent | null {
  switch (channel) {
    case "ask-user-request":
      return describeAskUser(payload as Events["ask-user-request"], deps);
    case "assistant-reminder-due":
      return describeReminder(payload as Events["assistant-reminder-due"], deps);
    case "prompt-end":
      return describePromptEnd(payload as Events["prompt-end"], deps);
    case "automation-task-finished":
      return describeAutomation(payload as Events["automation-task-finished"], deps);
    default:
      return null;
  }
}
