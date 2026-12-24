import { useState, type MouseEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Outlet, NavLink, useLocation, useNavigate, Navigate } from "react-router-dom";
import {
  Bot,
  Globe,
  HatGlasses,
  MessageCircle,
  SlidersHorizontal,
  Wrench,
  Clipboard,
  Brain,
  ImageIcon,
  Mic,
  Command,
  Gamepad2,
  Blocks,
  ShieldCogCorner,
  ChevronDown,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { useAppStore } from "../../store";
import { useSidebarInlineOpen } from "../../lib/sidebar-layout";
import { useIsNarrowViewport } from "../../lib/viewport";

interface SettingsTab {
  id: string;
  href: string;
  icon: ReactNode;
  label: string;
}

export function SettingsLayout() {
  const { t } = useTranslation();
  const location = useLocation();
  const navigate = useNavigate();
  const sidebarInlineOpen = useSidebarInlineOpen();
  const isNarrowViewport = useIsNarrowViewport();
  const isMacApp = useAppStore((s) => s.isMacApp);
  const isFullScreen = useAppStore((s) => s.isFullScreen);
  const showMacTrafficLightSpace = isMacApp && !isFullScreen;
  // 抽屉只在「当前路径 + 窄屏」这一组合下有效：路由切换或拉宽到桌面布局后，
  // key 变化会让抽屉自动变为关闭，无需 effect 里 setState。
  const navDrawerKey = `${location.pathname}:${isNarrowViewport ? "narrow" : "wide"}`;
  const [navDrawerFor, setNavDrawerFor] = useState<string | null>(null);
  const navDrawerOpen = navDrawerFor === navDrawerKey;

  if (location.pathname === "/settings" || location.pathname === "/settings/") {
    return <Navigate to="/settings/general" replace />;
  }

  const tabs: SettingsTab[] = [
    {
      id: "general",
      href: "/settings/general",
      icon: <SlidersHorizontal className="size-4" />,
      label: t("settings.general.title", "General"),
    },
    {
      id: "shortcuts",
      href: "/settings/shortcuts",
      icon: <Command className="size-4" />,
      label: t("settings.shortcuts.title", "Shortcuts"),
    },
    {
      id: "agents",
      href: "/settings/agents",
      icon: <Bot className="size-4" />,
      label: t("settings.agents.title", "Agents"),
    },
    {
      id: "assistant",
      href: "/settings/assistant",
      icon: <HatGlasses className="size-4" />,
      label: t("settings.assistant.title", "Personal Assistant"),
    },
    {
      id: "features",
      href: "/settings/features",
      icon: <Blocks className="size-4" />,
      label: t("settings.features.title", "Features"),
    },
    {
      id: "mcp",
      href: "/settings/mcp",
      icon: <Wrench className="size-4" />,
      label: t("settings.mcp.title", "MCP Servers"),
    },
    {
      id: "image-generation",
      href: "/settings/image-generation",
      icon: <ImageIcon className="size-4" />,
      label: t("settings.imageGeneration.title", "Image Generation"),
    },
    {
      id: "speech",
      href: "/settings/speech",
      icon: <Mic className="size-4" />,
      label: t("settings.speech.title", "Speech"),
    },
    {
      id: "snippets",
      href: "/settings/snippets",
      icon: <Clipboard className="size-4" />,
      label: t("settings.snippets.title", "Snippets"),
    },
    {
      id: "memory",
      href: "/settings/memory",
      icon: <Brain className="size-4" />,
      label: t("settings.memory.title", "Memory"),
    },
    {
      id: "ilink",
      href: "/settings/ilink",
      icon: <MessageCircle className="size-4" />,
      label: t("settings.ilink.title", "WeChat iLink"),
    },
    {
      id: "peripherals",
      href: "/settings/peripherals",
      icon: <Gamepad2 className="size-4" />,
      label: t("settings.peripherals.title", "Peripherals"),
    },
    {
      id: "webui",
      href: "/settings/webui",
      icon: <Globe className="size-4" />,
      label: t("settings.webui.title", "WebUI"),
    },
  ];

  const advancedTab: SettingsTab = {
    id: "advanced",
    href: "/settings/advanced",
    icon: <ShieldCogCorner className="size-4" />,
    label: t("settings.advanced.title", "Advanced"),
  };

  const activeTab =
    [...tabs, advancedTab].find(
      (tab) => location.pathname === tab.href || location.pathname.startsWith(`${tab.href}/`),
    ) ?? tabs[0];

  // Cmd/Ctrl/Shift/Alt-click and middle-click on an anchor open a new window.
  // Suppress that and navigate in place, like a plain click.
  const handleTabClick = (e: MouseEvent<HTMLAnchorElement>, href: string) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
      e.preventDefault();
      navigate(href);
    }
  };

  const handleTabAuxClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.button === 1) {
      e.preventDefault();
    }
  };

  const tabLinkClass = ({ isActive }: { isActive: boolean }) =>
    cn(
      "flex items-center gap-2 rounded-md px-3 py-2 text-xs transition-colors cursor-default",
      isActive
        ? "bg-accent text-accent-foreground font-medium"
        : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
    );

  // 桌面端左侧栏与窄屏抽屉共用同一份导航列表，避免两处漂移。
  const renderNav = (onNavigate?: () => void) => (
    <nav className="flex flex-col gap-1 p-4 transition-all">
      {tabs.map((tab) => (
        <NavLink
          key={tab.id}
          to={tab.href}
          className={tabLinkClass}
          onClick={(e) => {
            handleTabClick(e, tab.href);
            onNavigate?.();
          }}
          onAuxClick={handleTabAuxClick}
        >
          {tab.icon}
          {tab.label}
        </NavLink>
      ))}
      <Separator className="my-0.5" />
      <NavLink
        to={advancedTab.href}
        className={tabLinkClass}
        onClick={(e) => {
          handleTabClick(e, advancedTab.href);
          onNavigate?.();
        }}
        onAuxClick={handleTabAuxClick}
      >
        {advancedTab.icon}
        {advancedTab.label}
      </NavLink>
    </nav>
  );

  return (
    <div className="flex flex-1 flex-col overflow-hidden bg-background relative">
      <div
        className={cn(
          "h-12 shrink-0 border-b border-border flex items-center pr-2 transition-[padding] duration-200",
          sidebarInlineOpen ? "pl-6" : showMacTrafficLightSpace ? "pl-27" : "pl-12",
        )}
        style={{ WebkitAppRegion: "drag" }}
      >
        {isNarrowViewport ? (
          <Button
            variant="ghost"
            size="sm"
            className="h-7 min-w-0 shrink gap-1.5 px-2 text-xs font-medium"
            style={{ WebkitAppRegion: "no-drag" }}
            onClick={() => setNavDrawerFor(navDrawerKey)}
          >
            {activeTab.icon}
            <span className="truncate">{activeTab.label}</span>
            <ChevronDown className="size-3.5 text-muted-foreground" />
          </Button>
        ) : (
          <h1 className="text-sm font-medium">{t("settings.title", "Settings")}</h1>
        )}
      </div>
      <div className="flex flex-1 overflow-hidden">
        {isNarrowViewport ? (
          // 窄屏（<768px）：二级导航改为左侧抽屉，把整屏宽度让给设置内容。
          <Sheet
            open={navDrawerOpen}
            onOpenChange={(open) => setNavDrawerFor(open ? navDrawerKey : null)}
          >
            <SheetContent
              side="left"
              showCloseButton={false}
              overlayClassName="bg-black/30"
              className="w-60 gap-0 bg-background p-0 data-[side=left]:w-60"
            >
              {/* 抽屉不显示标题与关闭按钮：点遮罩 / Esc / 选分区均可关闭，标题保留给读屏 */}
              <SheetTitle className="sr-only">{t("settings.title", "Settings")}</SheetTitle>
              {showMacTrafficLightSpace && (
                // 抽屉覆盖窗口左上角：macOS 窗口化时顶部留出红绿灯高度（同主侧栏抽屉）
                <div className="h-10 shrink-0" style={{ WebkitAppRegion: "drag" }} />
              )}
              <ScrollArea className="flex-1 overflow-hidden">
                {renderNav(() => setNavDrawerFor(null))}
              </ScrollArea>
            </SheetContent>
          </Sheet>
        ) : (
          <aside className="w-48 shrink-0 border-r border-border bg-muted/10 transition-all flex flex-col">
            <ScrollArea className="flex-1 overflow-hidden">{renderNav()}</ScrollArea>
          </aside>
        )}
        <main className="flex-1 min-w-0 flex flex-col bg-background">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
