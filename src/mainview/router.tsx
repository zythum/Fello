import { Suspense, useEffect } from "react";
import { useParams, useNavigate, useLocation } from "react-router-dom";
import { Routes, Route } from "react-router-dom";
import { Sidebar } from "./components/sidebar/sidebar";
import { useAppStore } from "./store";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { useIsNarrowViewport } from "./lib/viewport";
import { lazyNamed, preloadWhenIdle } from "./lib/lazy-named";

// 首屏必需的「壳 + 落地页」保持同步导入；其余页面（设置/技能/自动化/会话等）
// 全部按需懒加载，拆成独立 chunk，缩小首屏 bundle，缓解打包后首次冷启动的白屏
// （首次需从 asar 冷读 + V8 整段编译，二次启动 OS 缓存已热则很快）。
import { Welcome } from "./components/welcome/welcome";

const Session = lazyNamed(() => import("./components/session/session"), "Session");
const SettingsLayout = lazyNamed(
  () => import("./components/settings/settings-layout"),
  "SettingsLayout",
);
const SettingsGeneral = lazyNamed(
  () => import("./components/settings/general/settings-general"),
  "SettingsGeneral",
);
const SettingsShortcuts = lazyNamed(
  () => import("./components/settings/shortcuts/settings-shortcuts"),
  "SettingsShortcuts",
);
const SettingsAgents = lazyNamed(
  () => import("./components/settings/agents/settings-agents"),
  "SettingsAgents",
);
const SettingsAssistant = lazyNamed(
  () => import("./components/settings/assistant/settings-assistant"),
  "SettingsAssistant",
);
const SettingsFeatures = lazyNamed(
  () => import("./components/settings/features/settings-features"),
  "SettingsFeatures",
);
const SettingsMcp = lazyNamed(
  () => import("./components/settings/mcp/settings-mcp"),
  "SettingsMcp",
);
const SettingsWebUI = lazyNamed(
  () => import("./components/settings/webui/settings-webui"),
  "SettingsWebUI",
);
const SettingsILink = lazyNamed(
  () => import("./components/settings/ilink/settings-ilink"),
  "SettingsILink",
);
const SettingsSnippets = lazyNamed(
  () => import("./components/settings/snippets/settings-snippets"),
  "SettingsSnippets",
);
const SettingsMemory = lazyNamed(
  () => import("./components/settings/memory/settings-memory"),
  "SettingsMemory",
);
const SettingsImageGeneration = lazyNamed(
  () => import("./components/settings/image-generation/settings-image-generation"),
  "SettingsImageGeneration",
);
const SettingsSpeech = lazyNamed(
  () => import("./components/settings/speech/settings-speech"),
  "SettingsSpeech",
);
const SettingsPeripherals = lazyNamed(
  () => import("./components/settings/peripherals/settings-peripherals"),
  "SettingsPeripherals",
);
const SettingsAdvanced = lazyNamed(
  () => import("./components/settings/advanced/settings-advanced"),
  "SettingsAdvanced",
);
const SkillsLayout = lazyNamed(() => import("./components/skills/skills-layout"), "SkillsLayout");
const SkillsInstalled = lazyNamed(
  () => import("./components/skills/installed/skills-installed"),
  "SkillsInstalled",
);
const SkillsSh = lazyNamed(
  () => import("./components/skills/skills-sh/skills-skills-sh"),
  "SkillsSh",
);
const SkillsSkillhub = lazyNamed(
  () => import("./components/skills/skillhub/skills-skillhub"),
  "SkillsSkillhub",
);
const Automation = lazyNamed(() => import("./components/automation/automation"), "Automation");
const Schedule = lazyNamed(() => import("./components/automation/schedule/schedule"), "Schedule");
const Task = lazyNamed(() => import("./components/automation/task/task"), "Task");
const Assistant = lazyNamed(() => import("./components/assistant/assistant"), "Assistant");

function SessionWrapper() {
  const { sessionId } = useParams<{ sessionId: string }>();
  const sessionInfo = useAppStore((s) => s.sessions.find((x) => x.id === sessionId));
  const navigate = useNavigate();

  useEffect(() => {
    if (!sessionId || !sessionInfo) {
      navigate("/", { replace: true });
    }
  }, [sessionId, sessionInfo, navigate]);

  if (!sessionId || !sessionInfo) {
    return null;
  }

  return <Session session={sessionInfo} />;
}

function AssistantWrapper() {
  const { assistantId } = useParams<{ assistantId: string }>();
  const assistants = useAppStore((s) => s.assistants);
  const assistantsReady = useAppStore((s) => s.assistantsReady);
  const assistantEnabled = useAppStore((s) => s.assistant.enabled);
  const navigate = useNavigate();
  const assistant = assistants.find((item) => item.id === assistantId);

  useEffect(() => {
    if (!assistantsReady) return;
    if (!assistantId || !assistant || assistant.disabled || !assistantEnabled) {
      navigate("/", { replace: true });
    }
  }, [assistant, assistantEnabled, assistantId, assistantsReady, navigate]);

  if (!assistantsReady || !assistantId || !assistant || assistant.disabled || !assistantEnabled) {
    return null;
  }

  return <Assistant key={assistant.id} assistantId={assistant.id} />;
}

export function AppRouter() {
  const sidebarOpen = useAppStore((s) => s.sidebarOpen);
  const setSidebarOpen = useAppStore((s) => s.setSidebarOpen);
  const sidebarDrawerOpen = useAppStore((s) => s.sidebarDrawerOpen);
  const setSidebarDrawerOpen = useAppStore((s) => s.setSidebarDrawerOpen);
  const isMacApp = useAppStore((s) => s.isMacApp);
  const isFullScreen = useAppStore((s) => s.isFullScreen);
  const showMacTrafficLightSpace = isMacApp && !isFullScreen;
  const assistantEnabled = useAppStore((s) => s.assistant.enabled);
  const isNarrowViewport = useIsNarrowViewport();
  const location = useLocation();

  // 会话页和助理页最常用：首屏画完、浏览器空闲后提前下载它们的 chunk。
  useEffect(
    () => preloadWhenIdle([Session.preload, ...(assistantEnabled ? [Assistant.preload] : [])]),
    [assistantEnabled],
  );

  // 路由变化后收起窄屏抽屉（路由外部触发的跳转兜底）。
  useEffect(() => {
    setSidebarDrawerOpen(false);
  }, [location.pathname, setSidebarDrawerOpen]);

  // 拉宽到桌面布局后清掉抽屉状态，避免再次拖窄时抽屉突然处于展开态。
  useEffect(() => {
    if (!isNarrowViewport) setSidebarDrawerOpen(false);
  }, [isNarrowViewport, setSidebarDrawerOpen]);

  const sidebarVisible = isNarrowViewport ? sidebarDrawerOpen : sidebarOpen;

  return (
    <div className="flex h-full bg-background text-foreground">
      {isNarrowViewport ? (
        // 窄屏（<768px）：侧栏改为左侧抽屉，不再占据布局宽度。
        // keepMounted 让 Sidebar 内的全局事件监听与会话状态在抽屉关闭时保持存活。
        <Sheet open={sidebarDrawerOpen} onOpenChange={setSidebarDrawerOpen}>
          <SheetContent
            side="left"
            showCloseButton={false}
            keepMounted
            overlayClassName="bg-black/30"
            className="w-60 gap-0 bg-sidebar p-0 data-[side=left]:w-60"
          >
            <Sidebar inDrawer />
          </SheetContent>
        </Sheet>
      ) : (
        <Sidebar />
      )}
      <Suspense fallback={<div className="flex-1 bg-background" />}>
        <Routes>
          <Route path="/" element={<Welcome />} />
          <Route path="/assistant/:assistantId" element={<AssistantWrapper />} />
          <Route path="/session-view/:sessionId" element={<SessionWrapper />} />
          <Route path="/settings" element={<SettingsLayout />}>
            <Route path="general" element={<SettingsGeneral />} />
            <Route path="shortcuts" element={<SettingsShortcuts />} />
            <Route path="agents" element={<SettingsAgents />} />
            <Route path="assistant" element={<SettingsAssistant />} />
            <Route path="features" element={<SettingsFeatures />} />
            <Route path="mcp" element={<SettingsMcp />} />
            <Route path="webui" element={<SettingsWebUI />} />
            <Route path="ilink" element={<SettingsILink />} />
            <Route path="snippets" element={<SettingsSnippets />} />
            <Route path="memory" element={<SettingsMemory />} />
            <Route path="image-generation" element={<SettingsImageGeneration />} />
            <Route path="speech" element={<SettingsSpeech />} />
            <Route path="peripherals" element={<SettingsPeripherals />} />
            <Route path="advanced" element={<SettingsAdvanced />} />
          </Route>
          <Route path="/skills" element={<SkillsLayout />}>
            <Route path="installed" element={<SkillsInstalled />} />
            <Route path="skills-sh" element={<SkillsSh />} />
            <Route path="skillhub" element={<SkillsSkillhub />} />
          </Route>
          <Route path="/automation" element={<Automation />} />
          <Route path="/automation/schedule/:scheduleId" element={<Schedule />}>
            <Route path="task/:taskId" element={<Task />} />
          </Route>
        </Routes>
      </Suspense>
      <div
        className={cn(
          "flex h-12 w-12 absolute z-10 top-0 items-center justify-center transition-all duration-200",
          !isNarrowViewport && sidebarOpen
            ? "left-49 -ml-px"
            : showMacTrafficLightSpace
              ? "left-17"
              : "left-0",
        )}
        style={{ WebkitAppRegion: "no-drag" }}
      >
        <Button
          variant="ghost"
          size="icon"
          className={cn(
            "size-6 hover:bg-sidebar-accent hover:text-sidebar-foreground/70",
            sidebarVisible ? "text-sidebar-foreground/60" : "text-sidebar-foreground/70",
          )}
          onClick={() => {
            if (isNarrowViewport) {
              setSidebarDrawerOpen(!sidebarDrawerOpen);
            } else {
              setSidebarOpen(!sidebarOpen);
            }
          }}
        >
          {sidebarVisible ? (
            <PanelLeftClose className="size-4" />
          ) : (
            <PanelLeftOpen className="size-4" />
          )}
        </Button>
      </div>
    </div>
  );
}
