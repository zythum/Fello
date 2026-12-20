import type { MouseEvent } from "react";
import { Outlet, NavLink, useLocation, useNavigate, Navigate } from "react-router-dom";
import { Library, PackageSearch } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { useAppStore } from "../../store";
import { useSidebarInlineOpen } from "../../lib/sidebar-layout";

export function SkillsLayout() {
  const { t } = useTranslation();
  const location = useLocation();
  const navigate = useNavigate();
  const sidebarInlineOpen = useSidebarInlineOpen();
  const isMacApp = useAppStore((s) => s.isMacApp);
  const isFullScreen = useAppStore((s) => s.isFullScreen);
  const showMacTrafficLightSpace = isMacApp && !isFullScreen;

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

  const tabs = [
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

  return (
    <div className="flex flex-1 flex-col overflow-hidden bg-background relative">
      <div
        className={cn(
          "h-12 shrink-0 border-b border-border flex items-center pr-2 transition-[padding] duration-200",
          sidebarInlineOpen ? "pl-6" : showMacTrafficLightSpace ? "pl-27" : "pl-12",
        )}
        style={{ WebkitAppRegion: "drag" }}
      >
        <h1 className="text-sm font-medium">{t("skills.title")}</h1>
      </div>
      <div className="flex flex-1 overflow-hidden">
        <aside className="w-48 shrink-0 border-r border-border bg-muted/10">
          <nav className="flex flex-col gap-1 p-4">
            {tabs.map((tab) => (
              <NavLink
                key={tab.id}
                to={tab.href}
                onClick={(e) => handleTabClick(e, tab.href)}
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
        </aside>
        <main className="flex-1 flex flex-col bg-background">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
