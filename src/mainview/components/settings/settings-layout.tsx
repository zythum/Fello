import type { MouseEvent } from "react";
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
} from "lucide-react";
import { cn } from "@/lib/utils";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { useAppStore } from "../../store";
import { useSidebarInlineOpen } from "../../lib/sidebar-layout";

export function SettingsLayout() {
  const { t } = useTranslation();
  const location = useLocation();
  const navigate = useNavigate();
  const sidebarInlineOpen = useSidebarInlineOpen();
  const isMacApp = useAppStore((s) => s.isMacApp);
  const isFullScreen = useAppStore((s) => s.isFullScreen);
  const showMacTrafficLightSpace = isMacApp && !isFullScreen;

  if (location.pathname === "/settings" || location.pathname === "/settings/") {
    return <Navigate to="/settings/general" replace />;
  }

  const tabs = [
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

  return (
    <div className="flex flex-1 flex-col overflow-hidden bg-background relative">
      <div
        className={cn(
          "h-12 shrink-0 border-b border-border flex items-center pr-2 transition-[padding] duration-200",
          sidebarInlineOpen ? "pl-6" : showMacTrafficLightSpace ? "pl-27" : "pl-12",
        )}
        style={{ WebkitAppRegion: "drag" }}
      >
        <h1 className="text-sm font-medium">{t("settings.title", "Settings")}</h1>
      </div>
      <div className="flex flex-1 overflow-hidden">
        <aside className="w-48 max-md:w-36 shrink-0 border-r border-border bg-muted/10 transition-all flex flex-col">
          <ScrollArea className="flex-1 overflow-hidden">
            <nav className="flex flex-col gap-1 p-4 max-md:px-2 transition-all">
              {tabs.map((tab) => (
                <NavLink
                  key={tab.id}
                  to={tab.href}
                  className={tabLinkClass}
                  onClick={(e) => handleTabClick(e, tab.href)}
                  onAuxClick={handleTabAuxClick}
                >
                  {tab.icon}
                  {tab.label}
                </NavLink>
              ))}
              <Separator className="my-0.5" />
              <NavLink
                to="/settings/advanced"
                className={tabLinkClass}
                onClick={(e) => handleTabClick(e, "/settings/advanced")}
                onAuxClick={handleTabAuxClick}
              >
                <ShieldCogCorner className="size-4" />
                {t("settings.advanced.title", "Advanced")}
              </NavLink>
            </nav>
          </ScrollArea>
        </aside>
        <main className="flex-1 flex flex-col bg-background">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
