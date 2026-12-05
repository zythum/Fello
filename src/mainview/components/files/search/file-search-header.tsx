import { useEffect, type KeyboardEvent, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export interface FileSearchHeaderProps {
  inputRef: RefObject<HTMLInputElement | null>;
  value: string;
  resultsOpen: boolean;
  activeDescendantId?: string;
  onChange: (value: string) => void;
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  onClose: () => void;
}

/** 文件面板的搜索模式头部：整行替换标题与操作按钮。 */
export function FileSearchHeader({
  inputRef,
  value,
  resultsOpen,
  activeDescendantId,
  onChange,
  onKeyDown,
  onClose,
}: FileSearchHeaderProps) {
  const { t } = useTranslation();

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [inputRef]);

  return (
    <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-border px-2.5">
      <Search className="size-3.5 shrink-0 text-muted-foreground" />
      <Input
        ref={inputRef}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
        placeholder={t("filePanel.searchPlaceholder")}
        aria-label={t("filePanel.search")}
        role="combobox"
        aria-expanded={resultsOpen}
        aria-controls="file-panel-search-results"
        aria-activedescendant={activeDescendantId}
        aria-autocomplete="list"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        autoSave="off"
        spellCheck={false}
        className="h-6 min-w-0 flex-1 rounded-sm! border-none bg-transparent px-2 text-xs! focus-visible:ring-0"
      />
      <Button
        type="button"
        variant="ghost"
        size="icon"
        tabIndex={-1}
        className="size-6 shrink-0 text-muted-foreground hover:text-foreground"
        onClick={onClose}
        title={t("filePanel.searchClose")}
      >
        <X className="size-3.5" />
      </Button>
    </div>
  );
}
