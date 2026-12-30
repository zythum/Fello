import { useState, useEffect } from "react";
import { useTranslation } from "react-i18next";
import type {
  HttpMcpServerInfo,
  McpOAuthStatusInfo,
  McpServerInfo,
  SseMcpServerInfo,
  StdioMcpServerInfo,
} from "../../../../shared/schema";
import { hasStaticAuthorizationHeader } from "../../../../shared/mcp-auth";
import { useAppStore } from "../../../store";
import { request, subscribe } from "../../../backend";
import { openGuide } from "@/lib/open-guide";
import { electron } from "@/electron";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Switch } from "@/components/ui/switch";
import {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import {
  Plus,
  Pencil,
  Trash2,
  BookmarkPlus,
  BookOpen,
  ExternalLink,
  KeyRound,
  LogOut,
} from "lucide-react";
import { extractErrorMessage } from "@/lib/utils";
import { useMessage } from "../../providers/message";
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical } from "lucide-react";
import { SettingsMcpStdioDialog } from "./settings-mcp-stdio-dialog";
import { SettingsMcpHttpDialog } from "./settings-mcp-http-dialog";
import { SettingsMcpSseDialog } from "./settings-mcp-sse-dialog";

function McpSortableItem({ id, children }: { id: string; children: React.ReactNode }) {
  const { t } = useTranslation();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id,
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
    zIndex: isDragging ? 50 : "auto",
  };

  return (
    <div ref={setNodeRef} style={style}>
      <div className="flex items-center w-full">
        <button
          type="button"
          {...attributes}
          {...listeners}
          className="-ml-4.5 size-4.5 shrink-0 cursor-grab active:cursor-grabbing rounded hover:bg-accent/50 text-muted-foreground flex items-center justify-center -translate-x-px"
          title={t("settings.mcp.dragToReorder", "Drag to reorder")}
        >
          <GripVertical className="size-3.5" />
        </button>
        <div className="flex-1 min-w-0">{children}</div>
      </div>
    </div>
  );
}

function isStdioMcp(mcp: McpServerInfo): mcp is StdioMcpServerInfo {
  return mcp.type === "stdio";
}

function isHttpMcp(mcp: McpServerInfo): mcp is HttpMcpServerInfo {
  return mcp.type === "http";
}

function isSseMcp(mcp: McpServerInfo): mcp is SseMcpServerInfo {
  return mcp.type === "sse";
}

/**
 * http / sse 且 headers 里没有静态 `Authorization` 的 server 才适用 MCP OAuth
 *（静态 Authorization 视作用户指定了凭证，不再走 OAuth）。
 */
function isMcpOAuthServer(mcp: McpServerInfo): mcp is HttpMcpServerInfo | SseMcpServerInfo {
  return (mcp.type === "http" || mcp.type === "sse") && !hasStaticAuthorizationHeader(mcp.headers);
}

/** 只有出现 OAuth 相关状态（有凭证 / 授权中 / 出错）才在行上显示状态徽章，避免普通 server 也显示「未授权」。 */
function shouldShowOAuthStatus(info: McpOAuthStatusInfo | undefined): info is McpOAuthStatusInfo {
  return !!info && (info.hasCredentials || info.status !== "unauthorized");
}

interface RecommendedMcpBase {
  id: string;
  vendor: string;
  repo: string;
  fallbackName: string;
  fallbackDesc: string;
}

type RecommendedMcp =
  | (RecommendedMcpBase & { type: "http"; url: string })
  | (RecommendedMcpBase & { type: "stdio"; command: string; args: string[] });

const RECOMMENDED_MCPS = [
  {
    id: "exa",
    vendor: "exa.ai",
    repo: "https://github.com/exa-labs/exa-mcp-server",
    type: "http",
    url: "https://mcp.exa.ai/mcp",
    fallbackName: "Exa",
    fallbackDesc: "Exa MCP Server — AI Web Search",
  },
  {
    id: "chrome-devtools",
    vendor: "github.com/ChromeDevTools",
    repo: "https://github.com/ChromeDevTools/chrome-devtools-mcp",
    type: "stdio",
    command: "npx",
    args: ["-y", "chrome-devtools-mcp@latest"],
    fallbackName: "Chrome DevTools",
    fallbackDesc: "Chrome DevTools MCP Server — Browser Automation & Debugging",
  },
  {
    id: "blender",
    vendor: "blender.org",
    repo: "https://www.blender.org/lab/mcp-server/",
    type: "stdio",
    command: "uvx",
    args: ["blender-mcp"],
    fallbackName: "Blender",
    fallbackDesc: "Blender MCP Server — Natural Language Blender Control",
  },
  {
    id: "mijia-api",
    vendor: "github.com/zythum",
    repo: "https://github.com/zythum/mijia-api",
    type: "stdio",
    command: "npx",
    args: ["-y", "@zythum02/mijia-api", "mcp"],
    fallbackName: "Mijia",
    fallbackDesc: "Mijia MCP Server — Xiaomi Smart Home Control",
  },
] satisfies RecommendedMcp[];

export function SettingsMcp() {
  const { t, i18n } = useTranslation();
  const { configuredMcpServers, setConfiguredMcpServers } = useAppStore();
  const { toast, confirm } = useMessage();
  const [mcpServers, setMcpServers] = useState<McpServerInfo[]>([]);

  const [contextMenuMcpId, setContextMenuMcpId] = useState<string | null>(null);
  const [dialogOriginalId, setDialogOriginalId] = useState<string | null>(null);
  const [stdioDialogOpen, setStdioDialogOpen] = useState(false);
  const [httpDialogOpen, setHttpDialogOpen] = useState(false);
  const [sseDialogOpen, setSseDialogOpen] = useState(false);
  const [stdioDialogItem, setStdioDialogItem] = useState<StdioMcpServerInfo | null>(null);
  const [httpDialogItem, setHttpDialogItem] = useState<HttpMcpServerInfo | null>(null);
  const [sseDialogItem, setSseDialogItem] = useState<SseMcpServerInfo | null>(null);
  const [oauthStatuses, setOauthStatuses] = useState<Record<string, McpOAuthStatusInfo>>({});

  useEffect(() => {
    // eslint-disable-next-line react/set-state-in-effect
    setMcpServers(configuredMcpServers);
  }, [configuredMcpServers]);

  useEffect(() => {
    let active = true;
    void request
      .getMcpOAuthStatuses()
      .then((statuses) => {
        if (active) setOauthStatuses(statuses);
      })
      .catch((error) => {
        console.warn("[mcp-oauth] Failed to load statuses:", error);
      });
    const handleStatusChanged = (info: McpOAuthStatusInfo) => {
      setOauthStatuses((previous) => ({ ...previous, [info.serverId]: info }));
    };
    subscribe.on("mcp-oauth-status-changed", handleStatusChanged);
    return () => {
      active = false;
      subscribe.off("mcp-oauth-status-changed", handleStatusChanged);
    };
  }, [configuredMcpServers]);

  const handleSave = async (updatedMcpServers: McpServerInfo[]) => {
    try {
      await request.updateSettings({ mcpServers: updatedMcpServers });
      setConfiguredMcpServers(updatedMcpServers);
    } catch (err) {
      toast.error(
        extractErrorMessage(err) ||
          t("settings.mcp.updateFailed", "Failed to update configuration."),
      );
    }
  };

  const closeDialogs = () => {
    setStdioDialogOpen(false);
    setHttpDialogOpen(false);
    setSseDialogOpen(false);
    setStdioDialogItem(null);
    setHttpDialogItem(null);
    setSseDialogItem(null);
    setDialogOriginalId(null);
  };

  const upsertMcp = async (nextMcp: McpServerInfo) => {
    const duplicate = mcpServers.some(
      (item) =>
        item.id === nextMcp.id && item.id !== dialogOriginalId && !item.id.startsWith("__new_mcp_"),
    );
    if (duplicate) {
      toast.error(t("settings.mcp.errorDuplicateId", "A server with this ID already exists."));
      return;
    }

    const isNew = dialogOriginalId === null;
    const updated = isNew
      ? [...mcpServers, nextMcp]
      : mcpServers.map((item) => (item.id === dialogOriginalId ? nextMcp : item));

    setMcpServers(updated);
    closeDialogs();
    // 开启 OAuth 的 server 由后端在保存后自动尝试连接，需要登录时会发起授权并弹出浏览器。
    await handleSave(updated);
  };

  const openAddStdioDialog = () => {
    setDialogOriginalId(null);
    setHttpDialogItem(null);
    setSseDialogItem(null);
    setStdioDialogItem({
      id: "",
      type: "stdio",
      command: "",
      args: [],
      env: {},
      disabled: false,
    });
    setStdioDialogOpen(true);
  };

  const openAddHttpDialog = () => {
    setDialogOriginalId(null);
    setStdioDialogItem(null);
    setSseDialogItem(null);
    setHttpDialogItem({
      id: "",
      type: "http",
      url: "",
      headers: {},
      disabled: false,
    });
    setHttpDialogOpen(true);
  };

  const openAddSseDialog = () => {
    setDialogOriginalId(null);
    setStdioDialogItem(null);
    setHttpDialogItem(null);
    setSseDialogItem({
      id: "",
      type: "sse",
      url: "",
      headers: {},
      disabled: false,
    });
    setSseDialogOpen(true);
  };

  const openRecommendedMcpDialog = (mcp: RecommendedMcp) => {
    setDialogOriginalId(null);
    setStdioDialogItem(null);
    setHttpDialogItem(null);
    setSseDialogItem(null);
    if (mcp.type === "http") {
      setHttpDialogItem({
        id: mcp.id,
        type: "http",
        url: mcp.url,
        headers: {},
        disabled: false,
      });
      setHttpDialogOpen(true);
      return;
    }
    setStdioDialogItem({
      id: mcp.id,
      type: "stdio",
      command: mcp.command,
      args: [...mcp.args],
      env: {},
      disabled: false,
    });
    setStdioDialogOpen(true);
  };

  const openEditDialog = (mcp: McpServerInfo) => {
    setDialogOriginalId(mcp.id);
    if (isStdioMcp(mcp)) {
      setHttpDialogItem(null);
      setSseDialogItem(null);
      setStdioDialogItem({ ...mcp });
      setStdioDialogOpen(true);
      return;
    }
    if (isHttpMcp(mcp)) {
      setStdioDialogItem(null);
      setSseDialogItem(null);
      setHttpDialogItem({ ...mcp });
      setHttpDialogOpen(true);
      return;
    }
    if (isSseMcp(mcp)) {
      setStdioDialogItem(null);
      setHttpDialogItem(null);
      setSseDialogItem({ ...mcp });
      setSseDialogOpen(true);
    }
  };

  const getServerSummary = (mcp: McpServerInfo): string => {
    if (mcp.type === "http" || mcp.type === "sse") return mcp.url;
    return [mcp.command, ...(mcp.args || [])].join(" ");
  };

  const handleDelete = async (id: string) => {
    const result = await confirm({
      title: t("settings.mcp.confirmDeleteTitle", "Delete MCP Server"),
      content: t(
        "settings.mcp.confirmDeleteDesc",
        "Are you sure you want to delete this MCP server? This action cannot be undone.",
      ),
      buttons: [
        { text: t("message.cancel", "Cancel"), value: null, variant: "outline" },
        { text: t("settings.mcp.delete", "Delete"), value: "confirm", variant: "destructive" },
      ],
    });
    if (!result) return;
    const updated = mcpServers.filter((a) => a.id !== id);
    setMcpServers(updated);
    // OAuth 凭证由后端 updateSettings 在 server 被移除时一并清理。
    await handleSave(updated);
  };

  const handleToggleDisabled = async (id: string, disabled: boolean) => {
    const updated = mcpServers.map((a) => (a.id === id ? { ...a, disabled } : a));
    setMcpServers(updated);
    await handleSave(updated);
  };

  const handleStartOAuth = async (mcp: McpServerInfo) => {
    try {
      const info = await request.startMcpOAuth({ serverId: mcp.id });
      setOauthStatuses((previous) => ({ ...previous, [mcp.id]: info }));
    } catch (error) {
      toast.error(
        extractErrorMessage(error) ||
          t("settings.mcp.oauthStartFailed", "Failed to start OAuth authorization."),
      );
    }
  };

  const handleClearOAuth = async (mcp: McpServerInfo) => {
    try {
      await request.clearMcpOAuth({ serverId: mcp.id });
      setOauthStatuses((previous) => ({
        ...previous,
        [mcp.id]: {
          serverId: mcp.id,
          status: "unauthorized",
          hasCredentials: false,
          updatedAt: Date.now(),
        },
      }));
      toast.success(t("settings.mcp.oauthCleared", "Authorization credentials cleared."));
    } catch (error) {
      toast.error(
        extractErrorMessage(error) ||
          t("settings.mcp.updateFailed", "Failed to update configuration."),
      );
    }
  };

  const getOAuthStatusLabel = (info: McpOAuthStatusInfo | undefined): string => {
    if (info?.status === "authorizing") {
      return t("settings.mcp.oauthStatusAuthorizing", "Authorizing...");
    }
    if (info?.status === "error") {
      return t("settings.mcp.oauthStatusError", "Authorization failed");
    }
    if (info?.hasCredentials) {
      return t("settings.mcp.oauthStatusAuthorized", "Credentials authorized");
    }
    return t("settings.mcp.oauthStatusUnauthorized", "Not authorized");
  };

  // 授权登录 / 清除授权按状态决定可用性（行内按钮与右键菜单共用同一套规则）：
  // - 授权中：可再次点击（后端不会重复发起，只会重新弹出授权对话框）；清除授权可用（等于取消进行中的授权）
  // - 已授权（有凭证且不是失败状态）：不能再发起授权
  // - 未授权（无凭证）：没有凭证可清
  // - 授权失败：可重新授权；有残留凭证时也可清除
  const canStartOAuth = (id: string): boolean => {
    const info = oauthStatuses[id];
    if (!info) return true;
    if (info.status === "authorizing" || info.status === "error") return true;
    return !info.hasCredentials;
  };

  const canClearOAuth = (id: string): boolean => {
    const info = oauthStatuses[id];
    return info?.status === "authorizing" || !!info?.hasCredentials;
  };

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 5,
      },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  const handleDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;
    if (over && active.id !== over.id) {
      const oldIndex = mcpServers.findIndex((a) => a.id === active.id);
      const newIndex = mcpServers.findIndex((a) => a.id === over.id);
      if (oldIndex !== -1 && newIndex !== -1) {
        const updated = [...mcpServers];
        const [moved] = updated.splice(oldIndex, 1);
        updated.splice(newIndex, 0, moved);
        setMcpServers(updated);
        await handleSave(updated);
      }
    }
  };

  return (
    <div className="flex-1 flex flex-col h-full">
      <div className="px-5 py-4 w-full max-w-4xl mx-auto">
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-medium">{t("settings.mcp.title", "MCP Servers")}</h3>
          <button
            type="button"
            onClick={() => openGuide(i18n.language, "mcp-servers.md")}
            className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors cursor-default"
          >
            <BookOpen className="size-3.5" />
            {t("settings.mcp.guide", "User Guide")}
          </button>
        </div>
        <p className="text-sm text-muted-foreground">
          {t("settings.mcp.desc", "Manage MCP server configurations and startup commands.")}
        </p>
      </div>

      <div className="space-y-2 px-4 w-full max-w-4xl mx-auto">
        <div className="flex flex-col items-stretch gap-2 p-1 md:flex-row md:items-center md:justify-between">
          <h3 className="text-xs text-foreground/50">
            {t("settings.mcp.description", "Configure MCP Servers")}
          </h3>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="xs"
              onClick={openAddStdioDialog}
              className="h-7 text-xs text-foreground/70"
            >
              <Plus className="mr-1 size-3" />
              {t("settings.mcp.addStdioMcp", "Add Stdio MCP")}
            </Button>
            <Button
              variant="outline"
              size="xs"
              onClick={openAddHttpDialog}
              className="h-7 text-xs text-foreground/70"
            >
              <Plus className="mr-1 size-3" />
              {t("settings.mcp.addHttpMcp", "Add HTTP MCP")}
            </Button>
            <Button
              variant="outline"
              size="xs"
              onClick={openAddSseDialog}
              className="h-7 text-xs text-foreground/70"
            >
              <Plus className="mr-1 size-3" />
              {t("settings.mcp.addSseMcp", "Add SSE MCP")}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger className="inline-flex shrink-0 items-center justify-center rounded-lg border border-border bg-background hover:bg-muted hover:text-foreground h-7 w-7 text-xs text-foreground/70">
                <BookmarkPlus className="size-3" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-80">
                {RECOMMENDED_MCPS.map((mcp) => (
                  <DropdownMenuItem key={mcp.id} onClick={() => openRecommendedMcpDialog(mcp)}>
                    <div className="flex flex-col gap-1 min-w-0 py-0.5">
                      <span className="truncate flex flex-row items-center">
                        <span>
                          {t(`settings.mcp.recommended.${mcp.id}.name`, mcp.fallbackName)}
                        </span>
                        <span className="text-[0.625rem] text-muted-foreground/40! font-normal ml-1.5">
                          · {mcp.vendor}
                        </span>
                      </span>
                      <span className="text-[0.625rem] text-muted-foreground/60 -mt-0.5 font-normal truncate">
                        {t(`settings.mcp.recommended.${mcp.id}.desc`, mcp.fallbackDesc)}
                      </span>
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          void electron.openInBrowser(mcp.repo);
                        }}
                        title={mcp.repo}
                        className="flex flex-row items-center gap-1 min-w-0 max-w-full -mt-0.5 text-[0.625rem] font-normal text-muted-foreground/50 hover:text-foreground cursor-pointer"
                      >
                        <ExternalLink className="size-2.5 shrink-0" />
                        <span className="truncate">{mcp.repo.replace(/^https?:\/\//, "")}</span>
                      </button>
                    </div>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
        <div className="border-t border-border -mx-4"></div>
      </div>

      <ScrollArea className="flex-1 w-full overflow-hidden">
        <div className="w-full max-w-4xl mx-auto">
          <div className="space-y-3 m-5 pb-6">
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragEnd={handleDragEnd}
            >
              <SortableContext
                items={mcpServers.map((a) => a.id)}
                strategy={verticalListSortingStrategy}
              >
                {mcpServers.map((mcp) => (
                  <McpSortableItem key={mcp.id} id={mcp.id}>
                    <ContextMenu onOpenChange={(open) => setContextMenuMcpId(open ? mcp.id : null)}>
                      <ContextMenuTrigger>
                        <div
                          className={`flex items-center gap-2 rounded-lg border p-1.5 min-h-10 text-sm bg-secondary/50 cursor-default select-none overflow-hidden ${contextMenuMcpId === mcp.id ? "ring-1 ring-primary" : ""}`}
                        >
                          <span
                            className={`font-bold text-xs ml-1 truncate shrink-0 max-w-24 select-none ${mcp.disabled ? "text-muted-foreground/50 line-through" : ""}`}
                          >
                            {mcp.id}
                          </span>
                          <span className="text-[0.5625rem] shrink-0 px-1 py-0.5 rounded bg-muted text-muted-foreground/70 uppercase font-medium">
                            {mcp.type}
                          </span>
                          <span className="text-[0.625rem] flex-1 w-0 text-muted-foreground font-mono truncate">
                            {getServerSummary(mcp)}
                          </span>
                          <div className="flex items-center gap-1 shrink-0 ml-1">
                            {isMcpOAuthServer(mcp) &&
                              shouldShowOAuthStatus(oauthStatuses[mcp.id]) && (
                                <button
                                  type="button"
                                  title={
                                    oauthStatuses[mcp.id]?.error ??
                                    (oauthStatuses[mcp.id]?.hasCredentials
                                      ? getOAuthStatusLabel(oauthStatuses[mcp.id])
                                      : t("settings.mcp.oauthAuthorize", "Authorize"))
                                  }
                                  disabled={!canStartOAuth(mcp.id)}
                                  onClick={() => void handleStartOAuth(mcp)}
                                  className={`mr-1 text-[0.5625rem] shrink-0 px-1 py-0.5 rounded bg-muted font-medium cursor-pointer disabled:cursor-default ${
                                    oauthStatuses[mcp.id]?.status === "error"
                                      ? "text-destructive"
                                      : oauthStatuses[mcp.id]?.hasCredentials
                                        ? "text-emerald-600 dark:text-emerald-400"
                                        : "text-muted-foreground/70"
                                  }`}
                                >
                                  {getOAuthStatusLabel(oauthStatuses[mcp.id])}
                                </button>
                              )}
                            <Switch
                              size="sm"
                              checked={!mcp.disabled}
                              onCheckedChange={(checked) => handleToggleDisabled(mcp.id, !checked)}
                            />
                          </div>
                        </div>
                      </ContextMenuTrigger>
                      <ContextMenuContent className="w-40">
                        <ContextMenuItem onClick={() => openEditDialog(mcp)}>
                          <Pencil className="size-3" />
                          {t("settings.mcp.edit", "Edit")}
                        </ContextMenuItem>
                        {isMcpOAuthServer(mcp) && (
                          <>
                            <ContextMenuSeparator />
                            <ContextMenuItem
                              disabled={!canStartOAuth(mcp.id)}
                              onClick={() => void handleStartOAuth(mcp)}
                            >
                              <KeyRound className="size-3" />
                              {t("settings.mcp.oauthAuthorize", "Authorize")}
                            </ContextMenuItem>
                            <ContextMenuItem
                              disabled={!canClearOAuth(mcp.id)}
                              onClick={() => void handleClearOAuth(mcp)}
                            >
                              <LogOut className="size-3" />
                              {t("settings.mcp.oauthClear", "Clear Authorization")}
                            </ContextMenuItem>
                          </>
                        )}
                        <ContextMenuSeparator />
                        <ContextMenuItem variant="destructive" onClick={() => handleDelete(mcp.id)}>
                          <Trash2 className="size-3" />
                          {t("settings.mcp.delete", "Delete")}
                        </ContextMenuItem>
                      </ContextMenuContent>
                    </ContextMenu>
                  </McpSortableItem>
                ))}
              </SortableContext>
            </DndContext>
            {mcpServers.length === 0 && (
              <div className="py-8 text-center text-sm text-muted-foreground">
                {t("settings.mcp.noMcpServers", "No MCP servers configured")}
              </div>
            )}
          </div>
        </div>
      </ScrollArea>

      <SettingsMcpStdioDialog
        open={stdioDialogOpen}
        onOpenChange={(open) => {
          if (!open) closeDialogs();
          else setStdioDialogOpen(open);
        }}
        initialMcp={stdioDialogItem}
        onSave={upsertMcp}
      />

      <SettingsMcpHttpDialog
        open={httpDialogOpen}
        onOpenChange={(open) => {
          if (!open) closeDialogs();
          else setHttpDialogOpen(open);
        }}
        initialMcp={httpDialogItem}
        onSave={upsertMcp}
      />

      <SettingsMcpSseDialog
        open={sseDialogOpen}
        onOpenChange={(open) => {
          if (!open) closeDialogs();
          else setSseDialogOpen(open);
        }}
        initialMcp={sseDialogItem}
        onSave={upsertMcp}
      />
    </div>
  );
}
