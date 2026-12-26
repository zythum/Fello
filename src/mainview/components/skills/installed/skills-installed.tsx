import { useState, useEffect, useMemo, useCallback } from "react";
import { request, isWebUI } from "../../../backend";
import { electron } from "../../../electron";
import { useTranslation } from "react-i18next";
import { useMessage } from "../../providers/message";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { StreamMarkdown } from "../../common/stream-markdown";
import { FolderOpen, Trash2, FileText, Loader2 } from "lucide-react";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Item,
  ItemGroup,
  ItemSeparator,
  ItemContent,
  ItemTitle,
  ItemDescription,
  ItemActions,
} from "@/components/ui/item";
import type { SkillInfo } from "../../../../shared/schema";

export function SkillsInstalled() {
  const { t } = useTranslation();
  const { toast, confirm } = useMessage();
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [selectedSkill, setSelectedSkill] = useState<SkillInfo | null>(null);
  const [skillContent, setSkillContent] = useState<string>("");
  const [isModalOpen, setIsModalOpen] = useState(false);

  const fetchSkills = useCallback(async () => {
    setIsLoading(true);
    try {
      const catalog = await request.getSkillsCatalog({ all: true });
      setSkills(catalog);
    } catch (err: any) {
      toast.error(err.message || t("skills.installed.loadFailed"));
    } finally {
      setIsLoading(false);
    }
  }, [t, toast]);

  useEffect(() => {
    // eslint-disable-next-line react/set-state-in-effect
    fetchSkills();
  }, [fetchSkills]);

  const groups = useMemo(() => {
    const grouped: Record<string, SkillInfo[]> = {
      fello: [],
      agents: [],
      claude: [],
    };
    for (const skill of skills) {
      if (skill.scope === "fello") {
        grouped["fello"].push(skill);
      } else if (skill.scope === "agents") {
        grouped["agents"].push(skill);
      } else if (skill.scope === "claude") {
        grouped["claude"].push(skill);
      }
    }
    return grouped;
  }, [skills]);

  const handleViewSkill = async (skill: SkillInfo) => {
    setSelectedSkill(skill);
    setSkillContent("");
    setIsModalOpen(true);
    try {
      // 等弹窗滑入动画（100ms）跑完再渲染大段 markdown，避免内容渲染阻塞主线程导致动画掉帧闪烁
      const [content] = await Promise.all([
        request.readSkillFile({ skillId: skill.id }),
        new Promise((resolve) => setTimeout(resolve, 150)),
      ]);
      setSkillContent(content);
    } catch (err: any) {
      setSkillContent(t("skills.installed.loadContentFailed", { message: err.message }));
    }
  };

  const handleUninstall = async (skill: SkillInfo) => {
    const isFello = skill.scope === "fello";
    if (!isFello) return;

    const res = await confirm({
      title: t("skills.installed.uninstallTitle"),
      content: t("skills.installed.uninstallConfirm", { name: skill.name }),
      buttons: [
        { text: t("skills.installed.cancel"), value: null, variant: "outline" },
        { text: t("skills.installed.uninstall"), value: "uninstall", variant: "destructive" },
      ],
    });

    if (res === "uninstall") {
      try {
        await request.uninstallSkill({ skillId: skill.id });
        toast.success(t("skills.installed.uninstalledSuccess", { name: skill.name }));
        fetchSkills();
      } catch (err: any) {
        toast.error(t("skills.installed.uninstallFailed", { message: err.message }));
      }
    }
  };

  const handleReveal = async (skill: SkillInfo) => {
    if (isWebUI) return;
    try {
      const path = await request.getSkillFileSystemFilePath({ skillId: skill.id });
      await electron.revealInFinder(path);
    } catch (err: any) {
      toast.error(t("skills.installed.revealFailed", { message: err.message }));
    }
  };

  if (isLoading) {
    return (
      <div className="flex h-full items-center justify-center">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col h-full">
      <ScrollArea className="flex-1 overflow-hidden">
        <div className="space-y-6 px-3 py-4 w-full max-w-4xl mx-auto md:px-5">
          {Object.entries(groups).map(([groupName, groupSkills]) => {
            if (groupSkills.length === 0) return null;
            return (
              <div key={groupName} className="space-y-3">
                <h3 className="text-xs text-muted-foreground font-medium uppercase tracking-wider">
                  {groupName}
                </h3>
                <ItemGroup className="gap-0">
                  {groupSkills.map((skill, index) => {
                    const isFello = skill.scope === "fello";
                    return (
                      <div key={`${skill.scope}:${skill.id}`}>
                        <Item size="sm">
                          <ItemContent>
                            <ItemTitle className="truncate" title={skill.name}>
                              {skill.name}
                            </ItemTitle>
                            <ItemDescription className="line-clamp-1 text-xs">
                              {skill.description || t("skills.installed.noDescription")}
                            </ItemDescription>
                          </ItemContent>
                          <ItemActions className="gap-0">
                            <Button
                              variant="ghost"
                              size="icon"
                              className="size-7"
                              onClick={() => handleViewSkill(skill)}
                              title={t("skills.installed.viewSkill")}
                            >
                              <FileText className="size-3.5" />
                            </Button>
                            {!isWebUI && (
                              <Button
                                variant="ghost"
                                size="icon"
                                className="size-7"
                                onClick={() => handleReveal(skill)}
                                title={t("skills.installed.revealInFinder")}
                              >
                                <FolderOpen className="size-3.5" />
                              </Button>
                            )}
                            <Button
                              variant="ghost"
                              size="icon"
                              className={
                                isFello
                                  ? "size-7 text-destructive hover:text-destructive hover:bg-destructive/10"
                                  : "size-7 opacity-50 cursor-not-allowed"
                              }
                              disabled={!isFello}
                              onClick={() => handleUninstall(skill)}
                              title={t("skills.installed.uninstall")}
                            >
                              <Trash2 className="size-3.5" />
                            </Button>
                          </ItemActions>
                        </Item>
                        {index < groupSkills.length - 1 && <ItemSeparator />}
                      </div>
                    );
                  })}
                </ItemGroup>
              </div>
            );
          })}
        </div>
      </ScrollArea>
      {skills.length === 0 && (
        <div className="text-center text-muted-foreground text-sm py-8">
          {t("skills.installed.noSkills")}
        </div>
      )}

      <Dialog open={isModalOpen} onOpenChange={setIsModalOpen}>
        <DialogContent className="md:max-w-200 md:h-[80vh]" bodyClassName="gap-2">
          <DialogHeader>
            <DialogTitle className="text-sm">{selectedSkill?.name}</DialogTitle>
          </DialogHeader>
          <div className="-mx-4 border-t border-border bg-secondary/50">
            <div className="p-4">
              {skillContent ? (
                <StreamMarkdown>{skillContent}</StreamMarkdown>
              ) : (
                <div className="flex justify-center py-10">
                  <Loader2 className="size-6 animate-spin text-muted-foreground" />
                </div>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
