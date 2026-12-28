import { useState, useEffect, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { PackageSearch, Search, Download, Loader2, ExternalLink } from "lucide-react";
import { electron } from "../../../electron";
import { request } from "../../../backend";
import { Input } from "../../ui/input";
import { Button } from "../../ui/button";
import { toast } from "sonner";
import { ScrollArea } from "../../ui/scroll-area";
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

/** 技能市场搜索结果（skills.sh / SkillHub 归一化后的形状） */
type MarketSkill = {
  /** 市场内的唯一标识，同时也是安装后的 Skill 目录名 */
  skillId: string;
  name: string;
  description?: string;
  /** 作者/来源，展示在标题下方 */
  author: string;
  /** 热度数值（安装数或下载数），单位由各市场的文案决定 */
  metric: number;
};

type MarketSource = "skillsSh" | "skillhub";

type MarketConfig = {
  /** 文案 namespace 前缀，页面文案 key 全部挂在该前缀下 */
  i18nPrefix: "skills.skillsSh" | "skills.skillhub";
  /** 市场官网 */
  homepage: string;
  search: (query: string) => Promise<MarketSkill[]>;
  install: (item: MarketSkill) => Promise<void>;
};

// 模块级常量，保证 search/install 引用稳定，不会让下面的 effect 反复触发搜索
const MARKETS: Record<MarketSource, MarketConfig> = {
  skillsSh: {
    i18nPrefix: "skills.skillsSh",
    homepage: "https://skills.sh",
    async search(query) {
      const results = await request.searchSkillsFromSkillsSh({ query });
      return results.map((result) => ({
        skillId: result.skillId,
        name: result.name,
        author: result.source,
        metric: result.installs,
      }));
    },
    async install(item) {
      await request.installSkillFromSkillsSh({ source: item.author, slug: item.skillId });
    },
  },
  skillhub: {
    i18nPrefix: "skills.skillhub",
    homepage: "https://skillhub.cn",
    async search(query) {
      const results = await request.searchSkillsFromSkillhub({ query });
      return results.map((result) => ({
        skillId: result.skillId,
        name: result.name,
        description: result.description,
        author: result.author,
        metric: result.downloads,
      }));
    },
    async install(item) {
      await request.installSkillFromSkillhub({ slug: item.skillId });
    },
  },
};

type SkillMarketProps = {
  source: MarketSource;
};

export function SkillMarket({ source }: SkillMarketProps) {
  const { t } = useTranslation();
  const { i18nPrefix, homepage, search, install } = MARKETS[source];
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<MarketSkill[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [hasSearched, setHasSearched] = useState(false);
  const [installedSkills, setInstalledSkills] = useState<SkillInfo[]>([]);

  useEffect(() => {
    // Load installed skills to check status
    request
      .getSkillsCatalog({})
      .then((catalog) => {
        setInstalledSkills(catalog);
      })
      .catch(console.error);
  }, []);

  const performSearch = useCallback(
    async (searchQuery: string) => {
      setIsLoading(true);
      setHasSearched(true);
      try {
        const data = await search(searchQuery);
        setResults(data);
      } catch (error) {
        console.error("Search failed:", error);
        toast.error(t(`${i18nPrefix}.noResults`));
      } finally {
        setIsLoading(false);
      }
    },
    [i18nPrefix, search, t],
  );

  useEffect(() => {
    const timer = setTimeout(() => {
      if (query.trim()) {
        performSearch(query);
      } else {
        setResults([]);
        setHasSearched(false);
      }
    }, 500);

    return () => clearTimeout(timer);
  }, [query, performSearch]);

  const handleInstall = async (item: MarketSkill) => {
    setInstallingId(item.skillId);
    try {
      await install(item);
      toast.success(t(`${i18nPrefix}.installSuccess`, { name: item.name }));
      // Refresh installed catalog
      const newCatalog = await request.getSkillsCatalog({});
      setInstalledSkills(newCatalog);
    } catch (error: any) {
      console.error("Install failed:", error);
      toast.error(`${t(`${i18nPrefix}.installFailed`)}: ${error.message}`);
    } finally {
      setInstallingId(null);
    }
  };

  const isInstalled = (skillId: string) => {
    return installedSkills.some(
      (s) => s.id === `user://fello/${skillId}` || s.id === `project://fello/${skillId}`,
    );
  };

  return (
    <div className="flex flex-1 flex-col h-full">
      {/* Search Bar */}
      <div className="p-4 w-full max-w-4xl mx-auto">
        <div className="relative z-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
          <Input
            placeholder={t(`${i18nPrefix}.searchPlaceholder`)}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="pl-9 h-10 bg-accent focus-visible:ring-0.5"
            autoFocus
          />
          {isLoading && (
            <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 size-4 animate-spin text-muted-foreground" />
          )}
        </div>
        <div className="mt-2 flex justify-end">
          <button
            type="button"
            onClick={() => void electron.openInBrowser(homepage)}
            title={homepage}
            className="inline-flex cursor-default items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            {t(`${i18nPrefix}.visitWebsite`)}
            <ExternalLink className="size-3" />
          </button>
        </div>
      </div>

      {/* Content Area */}
      <ScrollArea className="flex-1 w-full -mt-4 overflow-hidden">
        <div className="p-2 w-full max-w-4xl mx-auto">
          {!hasSearched ? (
            <div className="flex flex-col items-center justify-center py-10 text-center">
              <div className="flex size-16 items-center justify-center rounded-2xl bg-primary/10 mb-6">
                <PackageSearch className="size-8 text-primary" />
              </div>
              <h2 className="text-xl font-semibold tracking-tight">{t(`${i18nPrefix}.title`)}</h2>
              <p className="mt-2 max-w-sm text-sm text-muted-foreground">
                {t(`${i18nPrefix}.desc`)}
              </p>
            </div>
          ) : results.length > 0 ? (
            <ItemGroup className="px-2 pb-6 gap-0">
              {results.map((item, index) => {
                const installed = isInstalled(item.skillId);
                const isInstalling = installingId === item.skillId;

                return (
                  <div key={index}>
                    <Item size="xs">
                      <ItemContent>
                        <ItemTitle className="text-foreground/90 truncate">{item.name}</ItemTitle>
                        {item.description && <ItemDescription>{item.description}</ItemDescription>}
                        <ItemDescription className="flex items-center gap-3 text-xs">
                          <span className="truncate">
                            {t(`${i18nPrefix}.authorPrefix`)}
                            {item.author}
                          </span>
                          <span className="flex items-center gap-1 shrink-0">
                            <Download className="size-3" />
                            {t(`${i18nPrefix}.metric`, {
                              count: item.metric.toLocaleString(),
                            })}
                          </span>
                        </ItemDescription>
                      </ItemContent>
                      <ItemActions className="gap-0">
                        {installed ? (
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled
                            className="w-16 text-xs font-normal"
                          >
                            {t(`${i18nPrefix}.installedStatus`)}
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            variant="outline"
                            className="w-16 text-xs font-normal text-accent-foreground"
                            onClick={() => handleInstall(item)}
                            disabled={isInstalling || installingId !== null}
                          >
                            {isInstalling ? (
                              <Loader2 className="size-3 animate-spin" />
                            ) : (
                              t(`${i18nPrefix}.install`)
                            )}
                          </Button>
                        )}
                      </ItemActions>
                    </Item>
                    {index < results.length - 1 && <ItemSeparator />}
                  </div>
                );
              })}
            </ItemGroup>
          ) : !isLoading ? (
            <div className="flex flex-col items-center justify-center py-20 text-center">
              <p className="text-sm text-muted-foreground">{t(`${i18nPrefix}.noResults`)}</p>
            </div>
          ) : null}
        </div>
      </ScrollArea>
    </div>
  );
}
