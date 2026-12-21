import { useState, type MouseEvent, type ReactNode } from "react";
import { Outlet, NavLink, useLocation, useNavigate, Navigate } from "react-router-dom";
import { Library, PackageSearch, ChevronDown } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { useAppStore } from "../../store";
import { useSidebarInlineOpen } from "../../lib/sidebar-layout";
import { useIsNarrowViewport } from "../../lib/viewport";

interface SkillsTab {
  id: string;
  href: string;
  icon: ReactNode;
  label: string;
}

export function SkillsLayout() {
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

  if (location.pathname === "/skills" || location.pathname === "/skills/") {
    return <Navigate to="/skills/installed" replace />;
  }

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

  const tabs: SkillsTab[] = [
    {
      id: "installed",
      href: "/skills/installed",
      icon: <Library className="size-4" />,
      label: t("skills.installed.label"),
    },
    {
      id: "skills-sh",
      href: "/skills/skills-sh",
      icon: <PackageSearch className="size-4" />,
      label: t("skills.skillsSh.label"),
    },
  ];

  const activeTab =
    tabs.find(
      (tab) => location.pathname === tab.href || location.pathname.startsWith(`${tab.href}/`),
    ) ?? tabs[0];

  // 桌面端左侧栏与窄屏抽屉共用同一份导航列表，避免两处漂移。
  const renderNav = (onNavigate?: () => void) => (
    <nav className="flex flex-col gap-1 p-4">
      {tabs.map((tab) => (
        <NavLink
          key={tab.id}
          to={tab.href}
          onClick={(e) => {
            handleTabClick(e, tab.href);
            onNavigate?.();
          }}
          onAuxClick={handleTabAuxClick}
          className={({ isActive }) =>
            cn(
              "flex items-center gap-2 rounded-md px-3 py-2 text-xs transition-colors cursor-default",
              isActive
                ? "bg-accent text-accent-foreground font-medium"
                : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
            )
          }
        >
          {tab.icon}
          {tab.label}
        </NavLink>
      ))}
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
          <h1 className="text-sm font-medium">{t("skills.title")}</h1>
        )}
      </div>
      <div className="flex flex-1 overflow-hidden">
        {isNarrowViewport ? (
          // 窄屏（<768px）：二级导航改为左侧抽屉，把整屏宽度让给内容。
          <Sheet
            open={navDrawerOpen}
            onOpenChange={(open) => setNavDrawerFor(open ? navDrawerKey : null)}
          >
            <SheetContent
              side="left"
              overlayClassName="bg-black/30"
              className="w-60 gap-0 bg-background p-0 data-[side=left]:w-60"
            >
              <SheetHeader className="h-12 shrink-0 flex-row items-center border-b border-border px-4 py-0">
                <SheetTitle className="text-sm font-medium">{t("skills.title")}</SheetTitle>
              </SheetHeader>
              <ScrollArea className="flex-1 overflow-hidden">
                {renderNav(() => setNavDrawerFor(null))}
              </ScrollArea>
            </SheetContent>
          </Sheet>
        ) : (
          <aside className="w-48 shrink-0 border-r border-border bg-muted/10 flex flex-col">
            <ScrollArea className="flex-1 overflow-hidden">{renderNav()}</ScrollArea>
          </aside>
        )}
        <main className="flex-1 flex flex-col bg-background">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
