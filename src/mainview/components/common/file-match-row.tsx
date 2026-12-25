import type { ReactNode } from "react";
import { FolderOpen } from "lucide-react";
import { cn } from "@/lib/utils";
import { FileIcon } from "./file-icon";

/** 把全局路径上的匹配区间裁到某段文本内（offset/length），并合并相邻区间。 */
function localizeRanges(
  matches: Array<[number, number]> | undefined,
  offset: number,
  length: number,
): Array<[number, number]> {
  if (!matches || length <= 0) return [];
  const end = offset + length;
  const local: Array<[number, number]> = [];
  for (const [from, to] of matches) {
    const start = Math.max(from, offset);
    const stop = Math.min(to + 1, end);
    if (start < stop) local.push([start - offset, stop - offset - 1]);
  }
  local.sort((a, b) => a[0] - b[0]);

  const merged: Array<[number, number]> = [];
  for (const range of local) {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1] + 1) {
      last[1] = Math.max(last[1], range[1]);
    } else {
      merged.push(range);
    }
  }
  return merged;
}

function HighlightedText({ text, ranges }: { text: string; ranges: Array<[number, number]> }) {
  if (ranges.length === 0) return <>{text}</>;

  const nodes: ReactNode[] = [];
  let cursor = 0;
  for (const [start, end] of ranges) {
    if (start > cursor) nodes.push(text.slice(cursor, start));
    nodes.push(
      <span key={`${start}-${end}`} className="rounded-[2px] bg-primary/15 text-foreground">
        {text.slice(start, end + 1)}
      </span>,
    );
    cursor = end + 1;
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return <>{nodes}</>;
}

export interface FileMatchRowProps {
  /** 文件名 / 文件夹名 */
  name: string;
  /** 完整 POSIX 相对路径；matches 的索引对应这个字符串 */
  path: string;
  matches?: Array<[number, number]>;
  isFolder?: boolean;
  /** 行尾附加内容，如 git 状态 */
  trailing?: ReactNode;
  className?: string;
  iconClassName?: string;
  nameClassName?: string;
  pathClassName?: string;
}

/**
 * 文件 / 文件夹候选行：图标 + 名称 + 完整路径，名称和路径都按 Fuse 区间高亮。
 * 文件面板搜索与 chat-input 的 # 补全共用，保证展示形式一致。
 */
export function FileMatchRow({
  name,
  path,
  matches,
  isFolder = false,
  trailing,
  className,
  iconClassName,
  nameClassName,
  pathClassName,
}: FileMatchRowProps) {
  const nameRanges = localizeRanges(matches, path.length - name.length, name.length);
  const pathRanges = localizeRanges(matches, 0, path.length);

  return (
    <div className={cn("flex min-w-0 items-center gap-1.5", className)}>
      {isFolder ? (
        <FolderOpen className={cn("size-3.5 shrink-0 text-muted-foreground/90", iconClassName)} />
      ) : (
        <FileIcon
          name={name}
          className={cn("size-3.5 shrink-0 text-muted-foreground/90", iconClassName)}
        />
      )}
      <span className={cn("min-w-0 truncate font-normal", nameClassName)}>
        <HighlightedText text={name} ranges={nameRanges} />
      </span>
      <span
        className={cn(
          "min-w-0 flex-1 truncate text-[0.625rem] text-muted-foreground/50",
          pathClassName,
        )}
      >
        <HighlightedText text={path} ranges={pathRanges} />
      </span>
      {trailing}
    </div>
  );
}
