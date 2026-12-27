import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "next-themes";
import { liveSessionIds, useAppStore } from "./store";
import type { AssistantConfig, SessionInfo } from "../shared/schema";
import i18n from "./i18n";
import { request, subscribe, BackendEvents, isWebUI } from "./backend";
import { reduceSessionNotification } from "./lib/session-state-reducer";
import { isSessionLifecycleBusy } from "./lib/session-lifecycle";
import { isIOSDevice } from "./lib/viewport";
import { TooltipProvider } from "@/components/ui/tooltip";
import { MessageProvider, useMessage } from "./components/providers/message";
import { ThemeProvider } from "./components/providers/theme";

import { GlobalTextContextMenu } from "./components/global/global-text-context-menu";
import { ErrorBoundary } from "./components/global/error-boundary";
import { WebUIConnectionLost } from "./components/global/webui-connection-lost";
import {
  McpOAuthCallbackDialog,
  type McpOAuthCallbackTarget,
} from "./components/global/mcp-oauth-callback-dialog";
import { AppRouter } from "./router";
import { FocusTargetProvider, useFocusTargetRegistry } from "./lib/keyboard";
import { PeripheralRuntime } from "./lib/peripherals/peripheral-runtime";
import { VoicePanelProvider } from "./lib/peripherals/voice-panel-provider";
import { createAppCommands } from "./lib/commands/command-catalog";
import { useCommandShortcuts } from "./lib/commands/use-command-shortcuts";
import { onTtsError } from "./lib/tts/tts-reader";
import { HashRouter, useLocation, useNavigate } from "react-router-dom";
import { electron, UpdaterEvent } from "./electron";
import * as tiks from "@rexa-developer/tiks";

const UPDATE_TOAST_ID = "fello-app-update";

function appendMcpOAuthTarget(
  previous: McpOAuthCallbackTarget[],
  target: McpOAuthCallbackTarget,
): McpOAuthCallbackTarget[] {
  if (previous.some((item) => item.serverId === target.serverId)) return previous;
  return [...previous, target];
}

/**
 * 音效只在「正在看着这个会话 / 助理」时播：当前路由匹配、页面可见、窗口聚焦。
 * 与 Electron 原生通知的跳过条件（isNotificationTargetInView）保持一致，
 * 避免 tick 音效和通知的系统提示音同时响。
 */
function isSessionSoundTargetInView(sessionId: string): boolean {
  if (document.hidden || !document.hasFocus()) return false;
  const hash = window.location.hash.replace(/^#/, "");
  const pathname = hash.split(/[?#]/, 1)[0];
  const match = /^\/(?:session-view|assistant)\/([^/]+)/.exec(pathname);
  if (!match) return false;
  try {
    return decodeURIComponent(match[1]) === sessionId;
  } catch {
    return false;
  }
}

function AppContent() {
  // 逐项按需订阅，避免用无 selector 的 useAppStore() 全量订阅整个 store：
  // 流式期间每个 token 都会写入 sessionStates，全量订阅会让 AppContent 每帧重渲染，
  // 并带着整棵 AppRouter/Sidebar 树一起重渲染，导致点击会话 / 切换路由明显延迟。
  // 下面这些 setter 都是稳定引用，用 selector 取不会引起额外重渲染。
  const isMacApp = useAppStore((s) => s.isMacApp);
  const setSessions = useAppStore((s) => s.setSessions);
  const setProjects = useAppStore((s) => s.setProjects);
  const setConfiguredAgents = useAppStore((s) => s.setConfiguredAgents);
  const setConfiguredMcpServers = useAppStore((s) => s.setConfiguredMcpServers);
  const setFeatures = useAppStore((s) => s.setFeatures);
  const setWebUIStatus = useAppStore((s) => s.setWebUIStatus);
  const setTheme = useAppStore((s) => s.setTheme);
  const setI18n = useAppStore((s) => s.setI18n);
  const setEditor = useAppStore((s) => s.setEditor);
  const setSnippets = useAppStore((s) => s.setSnippets);
  const setImageGeneration = useAppStore((s) => s.setImageGeneration);
  const setSpeechProviders = useAppStore((s) => s.setSpeechProviders);
  const setVoiceInput = useAppStore((s) => s.setVoiceInput);
  const setNotification = useAppStore((s) => s.setNotification);
  const setShortcuts = useAppStore((s) => s.setShortcuts);
  const setPeripherals = useAppStore((s) => s.setPeripherals);
  const setUpdaterEvent = useAppStore((s) => s.setUpdaterEvent);
  const setProxy = useAppStore((s) => s.setProxy);
  const setAssistant = useAppStore((s) => s.setAssistant);
  const setAssistants = useAppStore((s) => s.setAssistants);
  const setAssistantStatus = useAppStore((s) => s.setAssistantStatus);
  const setIsFullScreen = useAppStore((s) => s.setIsFullScreen);
  const setIlinkStatus = useAppStore((s) => s.setIlinkStatus);
  const setActiveIlinkSessionId = useAppStore((s) => s.setActiveIlinkSessionId);
  const shortcuts = useAppStore((state) => state.shortcuts);
  const { resolvedTheme } = useTheme();
  // 只取 t；i18n 用模块单例（见 loadData 里的说明，不能依赖 useTranslation 返回的实例）
  const { t } = useTranslation();
  const { toast } = useMessage();
  const location = useLocation();
  const matchSession = location.pathname.match(/^\/session-view\/(.+)$/);
  const activeSessionId = matchSession ? matchSession[1] : null;
  const activeSessionIdRef = useRef(activeSessionId);
  const { focus } = useFocusTargetRegistry();

  const commands = useMemo(() => createAppCommands(focus), [focus]);
  useCommandShortcuts(commands, shortcuts);
  useEffect(() => {
    activeSessionIdRef.current = activeSessionId;
  }, [activeSessionId]);
  // TTS 错误（未配置 provider / 鉴权失败等）统一 toast；自动朗读本身由 session 视图持有
  useEffect(() => {
    onTtsError((message) => {
      toast.error(message);
    });
    return () => onTtsError(null);
  }, [toast]);
  const navigate = useNavigate();
  const [isReady, setIsReady] = useState(false);
  // MCP OAuth 等待用户粘贴回调的队列：一次授权一个对话框，按顺序处理。
  const [mcpOAuthTargets, setMcpOAuthTargets] = useState<McpOAuthCallbackTarget[]>([]);
  /** 事件回调里需要知道当前有没有这个 server 的对话框（避免在 setState updater 里做副作用）。 */
  const mcpOAuthTargetsRef = useRef<McpOAuthCallbackTarget[]>([]);
  useEffect(() => {
    mcpOAuthTargetsRef.current = mcpOAuthTargets;
  }, [mcpOAuthTargets]);
  const pendingSessionNotificationRef = useRef(
    new Map<string, BackendEvents["session-update"]["notification"][]>(),
  );
  const sessionUpdateFlushRafIdRef = useRef<number | null>(null);
  /**
   * 后台通道：窗口隐藏 / 被遮挡时 requestAnimationFrame 不会回调，
   * 只靠 rAF 调度会让 queue 一直堆到窗口回到前台才排空（表现为「后台不动，
   * 切回来卡一下再一次性喷出来」）。隐藏时改走定时器兜底。
   */
  const sessionUpdateFlushTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (resolvedTheme === "light" || resolvedTheme === "dark") {
      electron.updateTheme(resolvedTheme);
    }
  }, [resolvedTheme]);

  useEffect(() => {
    let cancelled = false;

    /**
     * pending 的 askUser 请求只是「补状态」，不属于首屏必需内容。
     * 以前在这里逐个 await 串行拉取（N 个会话 = N 次往返）：WebUI 走 devtunnel 这类
     * 高 RTT 链路时，几十个会话就要多等十几秒才能出首屏。现在改成并发拉取，
     * 并且放到 isReady 之后启动，不再计入首屏耗时。
     */
    async function restorePendingState(sessions: SessionInfo[], assistants: AssistantConfig[]) {
      await Promise.all(
        sessions.map(async (session) => {
          try {
            const pending = await request.getPendingAskUserRequests({ sessionId: session.id });
            if (cancelled) return;
            for (const req of pending) {
              useAppStore.getState().addAskUserRequest(session.id, req);
            }
          } catch {
            // ignore
          }
        }),
      );

      // 个人助理是伪会话，不在 sessions 列表里，逐个恢复状态与 pending 请求。
      await Promise.all(
        assistants.map(async (assistant) => {
          try {
            const status = await request.getAssistantStatus({ assistantId: assistant.id });
            if (cancelled) return;
            setAssistantStatus(assistant.id, status);
          } catch {
            // ignore
          }
          try {
            const pending = await request.getPendingAskUserRequests({
              sessionId: assistant.id,
            });
            if (cancelled) return;
            if (pending.length > 0) {
              if (!useAppStore.getState().sessionStates.has(assistant.id)) {
                useAppStore.getState().resetSessionState(assistant.id);
              }
              for (const req of pending) {
                useAppStore.getState().addAskUserRequest(assistant.id, req);
              }
            }
          } catch {
            // ignore
          }
        }),
      );
    }

    async function loadData() {
      const [projects, sessions, settings, webUIStatus, ilinkStatus, ilinkActive, assistants] =
        await Promise.all([
          request.listProjects(),
          request.listSessions(),
          request.getSettings(),
          request.getWebUIStatus(),
          request.getIlinkStatus(),
          request.getActiveIlinkSession(),
          request.listAssistants(),
        ]);
      if (cancelled) return;
      setProjects(projects ?? []);
      setSessions(sessions ?? []);
      setAssistants(assistants ?? []);
      setConfiguredAgents(settings.agents);
      setConfiguredMcpServers(settings.mcpServers);
      setFeatures(settings.features);
      setWebUIStatus(webUIStatus);
      setIlinkStatus(ilinkStatus);
      setActiveIlinkSessionId(ilinkActive.sessionId);
      if (settings.theme) setTheme(settings.theme);
      if (settings.i18n) {
        setI18n(settings.i18n);
        // 用模块单例而不是 useTranslation() 返回的实例：后者在语言变化时会换成新的
        // Proxy（react-i18next v18），会污染本 effect 的依赖数组。
        i18n.changeLanguage(settings.i18n.language);
      }
      if (settings.proxy) setProxy(settings.proxy);
      if (settings.assistant) setAssistant(settings.assistant);
      if (settings.editor) setEditor(settings.editor);
      if (settings.snippets) setSnippets(settings.snippets);
      if (settings.imageGeneration) setImageGeneration(settings.imageGeneration);
      if (settings.speechProviders) setSpeechProviders(settings.speechProviders);
      if (settings.voiceInput) setVoiceInput(settings.voiceInput);
      if (settings.notification) setNotification(settings.notification);
      if (settings.shortcuts) setShortcuts(settings.shortcuts);
      if (settings.peripherals) setPeripherals(settings.peripherals);

      tiks.init();
      if (settings.sound.muted) {
        tiks.mute();
      } else {
        tiks.unmute();
      }
      tiks.setVolume(settings.sound.volume / 100);
      tiks.setTheme(settings.sound.theme);
      setIsReady(true);
      // 首屏已就绪，再补齐 pending 状态。
      void restorePendingState(sessions ?? [], assistants ?? []);
      // 页面重载 / WebUI 刷新后恢复「粘贴回调」对话框：后端还保留着进行中的授权流程。
      // 恢复时直接进入粘贴步骤（用户此前已经点过「打开授权页」）。
      void request
        .getPendingMcpOAuthFlows()
        .then((flows) => {
          if (cancelled || !flows?.length) return;
          setMcpOAuthTargets((previous) =>
            flows.reduce(
              (next, flow) => appendMcpOAuthTarget(next, { ...flow, resumeAtPaste: true }),
              previous,
            ),
          );
        })
        .catch((error) => {
          console.warn("[mcp-oauth] Failed to load pending authorization flows:", error);
        });
    }
    void loadData().catch((error: unknown) => {
      // WebUI 首连失败时这里会 reject：连接态已由 backend.ts 标记，由断线遮罩提示。
      console.error("[app] Failed to load initial data:", error);
    });
    return () => {
      cancelled = true;
    };
  }, [
    setProjects,
    setSessions,
    setConfiguredAgents,
    setConfiguredMcpServers,
    setFeatures,
    setWebUIStatus,
    setTheme,
    setI18n,
    // 不要把 i18n 放进依赖：react-i18next v18 在语言变化时返回新的 Proxy 实例，
    // 而 loadData 里会调用 changeLanguage()，放依赖会让整套初始化重跑一遍。
    setEditor,
    setSnippets,
    setImageGeneration,
    setSpeechProviders,
    setVoiceInput,
    setNotification,
    setShortcuts,
    setPeripherals,
    setProxy,
    setAssistant,
    setAssistants,
    setAssistantStatus,
    setIlinkStatus,
    setActiveIlinkSessionId,
  ]);

  useEffect(() => {
    if (!isReady) return;
    void electron.rendererReady();
  }, [isReady]);

  useEffect(() => {
    const map = pendingSessionNotificationRef.current;
    /** 隐藏时定时器的间隔：Chromium 会把隐藏页面的定时器压到约 1Hz，正好当后台限流。 */
    const HIDDEN_FLUSH_INTERVAL_MS = 1000;
    /** 可见时每帧预算，保持原有的逐帧节流手感。 */
    const VISIBLE_FLUSH_BUDGET_MS = 8;
    /** 隐藏时没有可见帧，放宽预算让积压尽快排空，回到前台就不会有长尾。 */
    const HIDDEN_FLUSH_BUDGET_MS = 32;
    const flushPendingSessioNotificationss = () => {
      sessionUpdateFlushRafIdRef.current = null;
      const store = useAppStore.getState();
      // 个人助理是伪会话，同样走 session-update；存活集合必须包含助理，
      // 否则助理的流式通知会在这一层被静默丢弃。
      const liveIds = liveSessionIds(store);
      const budgetMs = document.hidden ? HIDDEN_FLUSH_BUDGET_MS : VISIBLE_FLUSH_BUDGET_MS;
      const start = performance.now();

      for (const [sid, notifications] of pendingSessionNotificationRef.current.entries()) {
        // Remove from queue first. If we don't finish, we will re-insert it at the end (Round-Robin)
        pendingSessionNotificationRef.current.delete(sid);

        let processedCount = 0;

        // Drop queued updates for sessions / assistants that were deleted before this RAF ran.
        if (!liveIds.has(sid)) {
          continue;
        }

        // Apply batch of updates securely on top of the freshest state.
        // The loading check must happen inside the updater because a lifecycle
        // operation may set isLoading after this RAF was scheduled.
        store.updateSessionState(sid, (currentState) => {
          if (currentState.isLoading || isSessionLifecycleBusy(sid)) {
            processedCount = notifications.length;
            return {
              pendingNotifications: [...currentState.pendingNotifications, ...notifications],
            };
          }

          let state = currentState;
          for (let i = 0; i < notifications.length; i++) {
            const notification = notifications[i];
            state = reduceSessionNotification(sid, state, notification);
            processedCount++;

            // Break inner loop if time budget exceeded
            if (performance.now() - start > budgetMs) {
              break;
            }
          }
          return {
            ...state,
            liveHistoryNotifications: [
              ...state.liveHistoryNotifications,
              ...notifications.slice(0, processedCount),
            ],
          };
        });

        // Re-queue unprocessed updates
        if (processedCount < notifications.length) {
          // By setting it again, it moves to the end of Map iteration order
          pendingSessionNotificationRef.current.set(sid, notifications.slice(processedCount));
        }

        // Break outer loop if time budget exceeded
        if (performance.now() - start > budgetMs) {
          break;
        }
      }

      // Schedule next flush if there are still items in the queue
      if (pendingSessionNotificationRef.current.size > 0) {
        scheduleFlushPendingSessioNnotificationss();
      }
    };

    const cancelScheduledFlush = () => {
      if (sessionUpdateFlushRafIdRef.current != null) {
        cancelAnimationFrame(sessionUpdateFlushRafIdRef.current);
        sessionUpdateFlushRafIdRef.current = null;
      }
      if (sessionUpdateFlushTimerRef.current != null) {
        clearTimeout(sessionUpdateFlushTimerRef.current);
        sessionUpdateFlushTimerRef.current = null;
      }
    };

    /**
     * 可见时按帧刷新；隐藏时 rAF 不回调，改用定时器。
     * 两条通道互斥，避免隐藏期间不停白排 rAF。
     */
    const scheduleFlushPendingSessioNnotificationss = () => {
      if (sessionUpdateFlushRafIdRef.current != null) return;
      if (sessionUpdateFlushTimerRef.current != null) return;
      if (document.hidden) {
        sessionUpdateFlushTimerRef.current = window.setTimeout(() => {
          sessionUpdateFlushTimerRef.current = null;
          flushPendingSessioNotificationss();
        }, HIDDEN_FLUSH_INTERVAL_MS);
        return;
      }
      sessionUpdateFlushRafIdRef.current = requestAnimationFrame(flushPendingSessioNotificationss);
    };

    const handleVisibilityChange = () => {
      if (document.hidden) return;
      // 回到可见：先把后台攒下的通知排空，而不是只处理下一帧的 8ms 预算。
      cancelScheduledFlush();
      flushPendingSessioNotificationss();
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);

    const handleSessionUpdate = (detail: BackendEvents["session-update"]) => {
      const sid = detail.sessionId;
      const notification = detail.notification;

      const store = useAppStore.getState();

      if (!store.sessionStates.has(sid)) {
        return; // Hibernated, discard
      }

      const sessionState = store.sessionStates.get(sid);
      if (sessionState?.isLoading) {
        store.updateSessionState(sid, (s) => ({
          pendingNotifications: [...s.pendingNotifications, notification],
        }));
        return;
      }

      let pending = pendingSessionNotificationRef.current.get(sid);
      if (!pending) {
        pending = [];
        pendingSessionNotificationRef.current.set(sid, pending);
      }
      pending.push(notification);

      scheduleFlushPendingSessioNnotificationss();
    };

    const handleAskUserRequest = (detail: BackendEvents["ask-user-request"]) => {
      const sid = detail.sessionId;
      if (!sid) return;
      // 助理页面关闭时它的 store 桶可能不存在，必须先建桶，否则请求会被丢弃。
      const isAssistant = useAppStore
        .getState()
        .assistants.some((assistant) => assistant.id === sid);
      if (isAssistant && !useAppStore.getState().sessionStates.has(sid)) {
        useAppStore.getState().resetSessionState(sid);
      }
      useAppStore.getState().addAskUserRequest(sid, detail);
      if (isSessionSoundTargetInView(sid)) tiks.pop();
    };

    const handleAskUserResponse = (detail: BackendEvents["ask-user-response"]) => {
      const sid = detail.sessionId;
      if (!sid) return;
      useAppStore.getState().removeAskUserRequest(sid, detail.askUserId);
    };

    const handleOpenSessionRequested = (detail: BackendEvents["open-session-requested"]) => {
      if (!detail.sessionId) return;
      navigate(`/session-view/${detail.sessionId}`);
    };

    const handleOpenAssistantRequested = (detail: BackendEvents["open-assistant-requested"]) => {
      if (!detail?.assistantId) return;
      const store = useAppStore.getState();
      const assistant = store.assistants.find((item) => item.id === detail.assistantId);
      if (!assistant || assistant.disabled || !store.assistant.enabled) return;
      navigate(`/assistant/${detail.assistantId}`);
    };

    const handleMcpOAuthOpenUrl = (detail: BackendEvents["mcp-oauth-open-url"]) => {
      if (!detail?.url || !detail.serverId) return;
      // 不在这里直接打开浏览器：WebUI 下事件回调里的 window.open 不是用户手势，会被弹窗拦截。
      // 先弹对话框说明哪个 MCP 需要 OAuth 登录，用户点按钮后再打开授权页。
      setMcpOAuthTargets((previous) =>
        appendMcpOAuthTarget(previous, { serverId: detail.serverId, url: detail.url }),
      );
    };

    // 授权状态不再是「进行中」时关掉这个 server 的对话框：
    // 桌面端和 WebUI 会同时收到 mcp-oauth-open-url，一侧完成 / 失败 / 超时 / 清除授权后另一侧的
    // 对话框要跟着消失；对话框「取消」只是本地关闭，不改授权状态，所以不会关掉对方的对话框。
    const handleMcpOAuthStatusChanged = (detail: BackendEvents["mcp-oauth-status-changed"]) => {
      if (!detail?.serverId || detail.status === "authorizing") return;
      const hasDialog = mcpOAuthTargetsRef.current.some(
        (item) => item.serverId === detail.serverId,
      );
      if (!hasDialog) return;
      if (detail.status === "error" && detail.error) {
        toast.error(detail.error);
      }
      setMcpOAuthTargets((previous) =>
        previous.filter((item) => item.serverId !== detail.serverId),
      );
    };

    // Clicking a Web Push notification asks the already-open page to navigate (no reload).
    const handleServiceWorkerMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; route?: unknown } | null;
      if (data?.type !== "fello-navigate") return;
      if (typeof data.route !== "string" || !data.route.startsWith("#/")) return;
      // The assistant page has its own availability check; reuse it instead of navigating blindly.
      const assistantId = /^#\/assistant\/([^/?#]+)/.exec(data.route)?.[1];
      if (assistantId) {
        handleOpenAssistantRequested({ assistantId: decodeURIComponent(assistantId) });
        return;
      }
      navigate(data.route.slice(1));
    };
    if (isWebUI && "serviceWorker" in navigator) {
      navigator.serviceWorker.addEventListener("message", handleServiceWorkerMessage);
    }

    const handleOpenAutomationTaskRequested = (
      detail: BackendEvents["open-automation-task-requested"],
    ) => {
      if (!detail?.scheduleId || !detail.taskId) return;
      navigate(`/automation/schedule/${detail.scheduleId}/task/${detail.taskId}`);
    };

    const handleAgentTerminalOutput = (detail: BackendEvents["agent-terminal-output"]) => {
      const store = useAppStore.getState();
      if (!store.sessionStates.has(detail.sessionId)) {
        return; // Hibernated, discard
      }
      store.appendTerminalLog(detail.sessionId, detail.terminalId, detail.data);
    };

    const handleWebUIStatusChanged = (detail: BackendEvents["webui-status-changed"]) => {
      useAppStore.getState().setWebUIStatus(detail.status);
    };

    const handleSessionChanged = (detail: BackendEvents["session-changed"]) => {
      useAppStore.getState().updateSession(detail.session);
    };

    const handlePromptEnd = (detail: BackendEvents["prompt-end"]) => {
      const store = useAppStore.getState();
      if (!store.sessionStates.has(detail.sessionId)) return; // Session deleted, skip
      const isSuccess = !detail.error && detail.stopReason === "end_turn";
      store.updateSessionState(detail.sessionId, () => ({
        completedAt: detail.error ? null : Date.now(),
        completedStatus: detail.error ? null : isSuccess ? "success" : "error",
      }));
      if (isSessionSoundTargetInView(detail.sessionId)) {
        if (isSuccess) {
          tiks.success();
        } else {
          tiks.error();
        }
      }
    };

    const handleAssistantStatusChanged = (detail: BackendEvents["assistant-status-changed"]) => {
      useAppStore.getState().setAssistantStatus(detail.assistantId, detail.status);
    };

    const handlePendingPromptsChanged = (detail: BackendEvents["pending-prompts-changed"]) => {
      const store = useAppStore.getState();
      // 没打开的会话没有 store 桶，忽略即可；打开时会主动拉一次后端列表。
      if (!store.sessionStates.has(detail.sessionId)) return;
      store.updateSessionState(detail.sessionId, () => ({
        pendingSubmits: detail.prompts,
        pendingAutoSend: detail.autoSend,
      }));
    };

    const handlePendingPromptFailed = (detail: BackendEvents["pending-prompt-failed"]) => {
      const stopReasonLabels: Record<string, string> = {
        max_tokens: t("chatInput.stopReasonMaxTokens", "Reached maximum token limit"),
        max_turn_requests: t("chatInput.stopReasonMaxTurnRequests", "Reached maximum turn limit"),
        refusal: t("chatInput.stopReasonRefusal", "Model refused to respond"),
        cancelled: t("chatInput.stopReasonCancelled", "Generation was cancelled"),
      };
      const reason =
        detail.error ||
        (detail.stopReason
          ? stopReasonLabels[detail.stopReason] || detail.stopReason
          : t("chatInput.generationFailed", "Generation failed."));
      toast.error(
        t("chatInput.pendingSendFailed", "Failed to send queued message: {{error}}", {
          error: reason,
        }),
      );
    };

    let currentProjectsFetchId = 0;
    const handleProjectsChanged = async () => {
      const fetchId = ++currentProjectsFetchId;
      const nextProjects = await request.listProjects();
      if (fetchId !== currentProjectsFetchId) return;
      useAppStore.getState().setProjects(nextProjects ?? []);
    };

    let currentSessionsFetchId = 0;
    const handleSessionsChanged = async () => {
      const fetchId = ++currentSessionsFetchId;
      const currentActiveSessionId = activeSessionIdRef.current;
      const nextSessions = (await request.listSessions()) ?? [];
      if (fetchId !== currentSessionsFetchId) return;

      const store = useAppStore.getState();

      store.setSessions(nextSessions);

      const sessionIds = new Set(nextSessions.map((s) => s.id));
      const liveIds = liveSessionIds(useAppStore.getState());

      // Only update sessionStates if entries were actually removed
      const currentStates = store.sessionStates;
      let hasStale = false;
      for (const sid of currentStates.keys()) {
        if (!liveIds.has(sid)) {
          hasStale = true;
          break;
        }
      }
      if (hasStale) {
        const nextStates = new Map(
          Array.from(currentStates.entries()).filter(([sid]) => liveIds.has(sid)),
        );
        useAppStore.setState({ sessionStates: nextStates });
      }

      // 同步清理 pendingSessionUpdatesRef 中已删除的会话
      for (const sid of pendingSessionNotificationRef.current.keys()) {
        if (!liveIds.has(sid)) {
          pendingSessionNotificationRef.current.delete(sid);
        }
      }

      if (currentActiveSessionId && !sessionIds.has(currentActiveSessionId)) {
        navigate("/");
      }
    };

    const handleAssistantsChanged = (list: AssistantConfig[]) => {
      const store = useAppStore.getState();
      const previousIds = new Set(store.assistants.map((assistant) => assistant.id));
      store.setAssistants(list ?? []);
      const nextIds = new Set((list ?? []).map((assistant) => assistant.id));
      const removed = [...previousIds].filter((id) => !nextIds.has(id));
      if (removed.length > 0) {
        const states = new Map(useAppStore.getState().sessionStates);
        const statuses = new Map(useAppStore.getState().assistantStatuses);
        for (const id of removed) {
          states.delete(id);
          statuses.delete(id);
        }
        useAppStore.setState({ sessionStates: states, assistantStatuses: statuses });
      }
      const path = window.location.hash.replace(/^#/, "");
      const match = path.match(/^\/assistant\/([^/?#]+)/);
      if (match) {
        const assistantId = decodeURIComponent(match[1]);
        const target = (list ?? []).find((assistant) => assistant.id === assistantId);
        if (!target || target.disabled || !useAppStore.getState().assistant.enabled) {
          navigate("/", { replace: true });
        }
      }
    };

    const handleIlinkStatusChanged = (detail: BackendEvents["ilink-status-changed"]) => {
      useAppStore.getState().setIlinkStatus(detail.status);
    };
    const handleIlinkActiveSessionChanged = (
      detail: BackendEvents["ilink-active-session-changed"],
    ) => {
      useAppStore.getState().setActiveIlinkSessionId(detail.sessionId);
    };

    subscribe.on("session-update", handleSessionUpdate);
    subscribe.on("ask-user-request", handleAskUserRequest);
    subscribe.on("ask-user-response", handleAskUserResponse);
    subscribe.on("open-session-requested", handleOpenSessionRequested);
    subscribe.on("open-assistant-requested", handleOpenAssistantRequested);
    subscribe.on("open-automation-task-requested", handleOpenAutomationTaskRequested);
    subscribe.on("mcp-oauth-open-url", handleMcpOAuthOpenUrl);
    subscribe.on("mcp-oauth-status-changed", handleMcpOAuthStatusChanged);
    subscribe.on("assistants-changed", handleAssistantsChanged);
    subscribe.on("assistant-status-changed", handleAssistantStatusChanged);
    subscribe.on("agent-terminal-output", handleAgentTerminalOutput);
    subscribe.on("webui-status-changed", handleWebUIStatusChanged);
    subscribe.on("projects-changed", handleProjectsChanged);
    subscribe.on("sessions-changed", handleSessionsChanged);
    subscribe.on("session-changed", handleSessionChanged);
    subscribe.on("prompt-end", handlePromptEnd);
    subscribe.on("pending-prompts-changed", handlePendingPromptsChanged);
    subscribe.on("pending-prompt-failed", handlePendingPromptFailed);
    subscribe.on("ilink-status-changed", handleIlinkStatusChanged);
    subscribe.on("ilink-active-session-changed", handleIlinkActiveSessionChanged);

    let unlistenFullScreen: (() => void) | undefined;
    if (isMacApp) {
      unlistenFullScreen = electron.onMacFullScreen((isFull) => setIsFullScreen(isFull));
    }

    let unlistenUpdater: (() => void) | undefined;
    /**
     * 更新状态只写进 store，由侧边栏的升级卡片展示，不再用常驻 toast 抢占视野。
     * 仅「用户手动检查」的结果仍用一次性 toast 反馈，否则点了菜单没有任何回音。
     */
    const handleUpdaterEvent = (event: UpdaterEvent) => {
      switch (event.type) {
        case "checking":
          if (event.manual) {
            toast.loading(t("updater.checking", "Checking for updates..."), {
              id: UPDATE_TOAST_ID,
              duration: Infinity,
            });
          }
          break;
        case "available":
          // 用户主动检查发现更新时展开侧边栏：卡片在侧边栏里，收起状态下等于没有提示。
          if (event.manual) useAppStore.getState().openSidebar();
          // 「同一版本已下载」的情况由主进程改写为 downloaded 事件，这里直接采用即可。
          setUpdaterEvent(event);
          toast.dismiss(UPDATE_TOAST_ID);
          break;
        case "download-progress":
          setUpdaterEvent(event);
          toast.dismiss(UPDATE_TOAST_ID);
          break;
        case "downloaded":
          // 手动检查发现「同一版本已下载」时也展开侧边栏，否则收起的侧边栏看不到待重启状态。
          if (event.manual) useAppStore.getState().openSidebar();
          setUpdaterEvent(event);
          toast.dismiss(UPDATE_TOAST_ID);
          break;
        case "download-failed":
          // 下载失败：卡片保持在原位并提供「重试」，另用一次性 toast 说明原因。
          setUpdaterEvent(event);
          toast.error(event.message || t("updater.downloadFailed", "Update download failed"), {
            id: UPDATE_TOAST_ID,
            duration: 5000,
          });
          break;
        case "install-failed":
          // 安装失败：后端已经关闭，卡片引导重启应用后重新更新。
          setUpdaterEvent(event);
          toast.error(
            event.message || t("updater.installFailedHint", "Restart the app and try again"),
            { id: UPDATE_TOAST_ID, duration: 5000 },
          );
          break;
        case "not-available":
          setUpdaterEvent(null);
          if (event.manual) {
            toast.success(t("updater.upToDate", "Fello is up to date."), {
              id: UPDATE_TOAST_ID,
              duration: 3000,
            });
          } else {
            toast.dismiss(UPDATE_TOAST_ID);
          }
          break;
        case "disabled":
          if (event.manual) {
            toast.info(t("updater.disabled", "Updates are available only in packaged builds."), {
              id: UPDATE_TOAST_ID,
              duration: 4000,
            });
          } else {
            toast.dismiss(UPDATE_TOAST_ID);
          }
          break;
        case "error":
          // 检查失败只提示，不动卡片：下载失败已由 download-failed 单独处理。
          if (event.manual) {
            toast.error(event.message, {
              id: UPDATE_TOAST_ID,
              duration: 5000,
            });
          } else {
            toast.dismiss(UPDATE_TOAST_ID);
          }
          break;
      }
    };
    // 渲染层重新挂载时恢复后端记住的更新状态（例如下载到一半刷新了窗口）。
    void electron.getUpdaterStatus().then((event) => {
      if (
        event &&
        (event.type === "available" ||
          event.type === "download-progress" ||
          event.type === "downloaded" ||
          event.type === "download-failed" ||
          event.type === "install-failed")
      ) {
        setUpdaterEvent(event);
      }
    });
    void electron.checkForUpdates(false).catch(() => {});
    unlistenUpdater = electron.onUpdater((event) => handleUpdaterEvent(event));

    return () => {
      if (unlistenFullScreen) unlistenFullScreen();
      if (unlistenUpdater) unlistenUpdater();
      subscribe.off("session-update", handleSessionUpdate);
      subscribe.off("ask-user-request", handleAskUserRequest);
      subscribe.off("ask-user-response", handleAskUserResponse);
      subscribe.off("open-session-requested", handleOpenSessionRequested);
      subscribe.off("open-assistant-requested", handleOpenAssistantRequested);
      subscribe.off("open-automation-task-requested", handleOpenAutomationTaskRequested);
      subscribe.off("mcp-oauth-open-url", handleMcpOAuthOpenUrl);
      subscribe.off("mcp-oauth-status-changed", handleMcpOAuthStatusChanged);
      if (isWebUI && "serviceWorker" in navigator) {
        navigator.serviceWorker.removeEventListener("message", handleServiceWorkerMessage);
      }
      subscribe.off("assistants-changed", handleAssistantsChanged);
      subscribe.off("assistant-status-changed", handleAssistantStatusChanged);
      subscribe.off("agent-terminal-output", handleAgentTerminalOutput);
      subscribe.off("webui-status-changed", handleWebUIStatusChanged);
      subscribe.off("projects-changed", handleProjectsChanged);
      subscribe.off("sessions-changed", handleSessionsChanged);
      subscribe.off("session-changed", handleSessionChanged);
      subscribe.off("prompt-end", handlePromptEnd);
      subscribe.off("pending-prompts-changed", handlePendingPromptsChanged);
      subscribe.off("pending-prompt-failed", handlePendingPromptFailed);
      subscribe.off("ilink-status-changed", handleIlinkStatusChanged);
      subscribe.off("ilink-active-session-changed", handleIlinkActiveSessionChanged);

      document.removeEventListener("visibilitychange", handleVisibilityChange);
      cancelScheduledFlush();
      map.clear();
    };
  }, [isMacApp, setIsFullScreen, setUpdaterEvent, toast, t, navigate]);

  if (!isReady) {
    // 首屏数据/主题加载期间渲染主题背景色，避免空白（白闪）
    return <div className="h-full w-full bg-background" />;
  }

  const currentMcpOAuthTarget = mcpOAuthTargets[0] ?? null;

  return (
    <TooltipProvider>
      <AppRouter />
      <GlobalTextContextMenu />
      <McpOAuthCallbackDialog
        key={currentMcpOAuthTarget?.serverId ?? "none"}
        target={currentMcpOAuthTarget}
        onClose={() =>
          setMcpOAuthTargets((previous) =>
            previous.filter((item) => item.serverId !== currentMcpOAuthTarget?.serverId),
          )
        }
      />
    </TooltipProvider>
  );
}

function App() {
  const showIOSTopEdge = isWebUI && isIOSDevice();
  return (
    <ErrorBoundary>
      <>
        <ThemeProvider>
          <MessageProvider>
            <HashRouter>
              <FocusTargetProvider>
                {/* 外设语音面板的状态机必须在 FocusTargetProvider 内：面板发送后要移动焦点 */}
                <VoicePanelProvider>
                  <AppContent />
                  <PeripheralRuntime />
                </VoicePanelProvider>
              </FocusTargetProvider>
            </HashRouter>
          </MessageProvider>
          {/* WebUI 断线遮罩：盖住整个应用（含首屏未就绪时的空白页），只影响浏览器形态。 */}
          <WebUIConnectionLost />
        </ThemeProvider>
        {/*
          iOS 26+ Home Screen PWA 顶部 scroll edge 模糊：WebKit 需要顶部中心附近有一个
          fixed/sticky、不透明、宽度 ≥90% 视口、高度 >10px 的元素才会隐藏模糊带并填充状态栏颜色。
          用 background-clip: text + transparent 文字让它只声明背景色、不绘制任何像素
          （WebKit 快路径读 computed background-color，不看实际像素），避免出现顶部色条。
          z-5 低于侧栏开关(z-10) 与弹层(z-50)，pointer-events-none 不拦截交互。
        */}
        {showIOSTopEdge && (
          <div
            aria-hidden="true"
            className="pointer-events-none fixed inset-x-0 top-0 z-5 h-3 select-none bg-background bg-clip-text text-transparent [-webkit-background-clip:text]"
          />
        )}
      </>
    </ErrorBoundary>
  );
}

export default App;
