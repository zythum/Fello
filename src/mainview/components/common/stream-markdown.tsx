import { useMemo, useId, useRef, isValidElement, useState, useCallback, useEffect } from "react";
import { Streamdown, defaultRehypePlugins, type Components } from "streamdown";
import type { Pluggable, PluggableList } from "unified";
import { mermaid } from "@streamdown/mermaid";
import { math } from "@streamdown/math";
import { cjk } from "@streamdown/cjk";
import remarkBreaks from "remark-breaks";
import { cn } from "@/lib/utils";
import { copyText } from "@/lib/clipboard";
import { Copy, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CodeView } from "./code-view";
import { FileIcon } from "./file-icon";
import {
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
} from "@/components/ui/table";

/**
 * Build rehype plugins that normalize local links before rehype-harden validates them.
 *
 * rehype-harden accepts explicit relative paths such as `./AGENTS.md`, but treats a
 * bare filename such as `AGENTS.md` as an invalid URL. Markdown commonly emits the
 * latter form, so normalize it before the sanitize/harden plugins run.
 *
 * Images are resolved after harden on purpose: rehype-harden only lets http(s)/data/blob
 * image URLs through, so a `fello://web/...` file URL would come out as “Image blocked”.
 * A relative path survives harden as a document-relative reference, and the resolver
 * swaps in the real file URL afterwards.
 */
function buildRehypePlugins(
  transformImageSrc?: (src: string) => string,
  imageSourceKey?: string,
): PluggableList {
  const { raw, sanitize, harden } = defaultRehypePlugins as Record<string, Pluggable>;
  const [sanitizePlugin, sanitizeSchema] = sanitize as [any, Record<string, any>];
  const protocols = sanitizeSchema.protocols as Record<string, string[]>;
  const extendedSchema = {
    ...sanitizeSchema,
    protocols: { ...protocols, src: [...(protocols.src || []), "web", "fello"] },
  };
  const rehypeNormalizeRelativeLinks = () => (tree: any) => {
    const walk = (node: any) => {
      if (node.type === "element" && node.properties) {
        if (node.tagName === "a" && typeof node.properties.href === "string") {
          const href = node.properties.href;
          if (!/^(?:[a-z][a-z\d+.-]*:|\/|#)/i.test(href)) {
            node.properties.href = `./${href}`;
          }
        }
      }
      if (node.children) node.children.forEach(walk);
    };
    walk(tree);
  };
  const rehypeResolveImages = () => (tree: any) => {
    if (!transformImageSrc) return;
    const walk = (node: any) => {
      if (
        node.type === "element" &&
        node.tagName === "img" &&
        typeof node.properties?.src === "string"
      ) {
        node.properties.src = transformImageSrc(node.properties.src);
      }
      if (node.children) node.children.forEach(walk);
    };
    walk(tree);
  };
  // streamdown 会按「插件名 + options」缓存 unified processor，同名插件只会
  // 命中第一个闭包。把 imageSourceKey 放进 options，让不同文件/来源各自命中
  // 独立缓存，否则只有第一个渲染的 markdown 文件的解析器生效。
  const resolveImages: Pluggable = imageSourceKey
    ? [rehypeResolveImages, { key: imageSourceKey }]
    : rehypeResolveImages;
  const rehypeSanitize = transformImageSrc
    ? ([sanitizePlugin, extendedSchema] satisfies Pluggable)
    : sanitize;
  return transformImageSrc
    ? [raw, rehypeNormalizeRelativeLinks, rehypeSanitize, harden, resolveImages]
    : [raw, rehypeNormalizeRelativeLinks, rehypeSanitize, harden];
}

function CodeBlock({
  language,
  highlightLang,
  codeText,
}: {
  language: string;
  highlightLang: string;
  codeText: string;
}) {
  const [hasCopied, setHasCopied] = useState(false);

  const handleCopy = useCallback(async () => {
    const ok = await copyText(codeText);
    if (ok) {
      setHasCopied(true);
      setTimeout(() => setHasCopied(false), 2000);
    }
  }, [codeText]);

  return (
    <div className="py-2">
      <div className="rounded-md border border-foreground/20 overflow-hidden relative">
        <div className="h-8 flex items-center justify-between px-1 border-b border-foreground/10 relative">
          <div className="text-muted-foreground text-xs flex items-center gap-1.5 ml-1">
            <FileIcon name={language} className="size-4" />
            <span>{language}</span>
          </div>
          <Button
            variant="ghost"
            size="icon-xs"
            className="size-6 shrink-0 text-muted-foreground/60 hover:text-muted-foreground/80"
            onClick={handleCopy}
          >
            {hasCopied ? (
              <Check className="size-3.5 text-green-500" />
            ) : (
              <Copy className="size-3.5" />
            )}
          </Button>
        </div>
        <CodeView content={codeText} lang={highlightLang} className="pt-8 -mt-8" />
      </div>
    </div>
  );
}

export interface StreamMarkdownProps {
  className?: string;
  isStreaming?: boolean;
  children?: string;
  forceBreaks?: boolean;
  /** Hash to scroll to after the Markdown headings are rendered. */
  initalHash?: string;
  /** Transform image src before rendering. Use to resolve relative paths. */
  imageSource?: (src: string) => string;
  /**
   * Unique key identifying the `imageSource` resolver (e.g. `${projectId}:${filePath}`).
   * streamdown caches processors by plugin name + options, so without a per-source key
   * the first resolver created in the app would be reused by every other preview.
   */
  imageSourceKey?: string;
  /** Intercept clicks on relative-path links. Return false to prevent default navigation. */
  onLinkClick?: (href: string, e: React.MouseEvent) => boolean | void;
}

const FRONTMATTER_REGEX = /^---\s*([\s\S]*?)\s*---/;

const baseClasses = "max-w-none wrap-anywhere whitespace-pre-wrap";

const typographyClasses = cn(
  baseClasses,
  "prose prose-sm dark:prose-invert",
  "prose-p:leading-normal prose-p:text-foreground/90 prose-p:my-2 prose-p:text-[0.8125rem]",
  "prose-headings:text-foreground prose-headings:font-medium prose-headings:mt-2.5 prose-headings:mb-1",
  "prose-h1:text-[0.9375rem] prose-h2:text-[0.875rem] prose-h3:text-[0.8125rem] prose-h4:text-[0.75rem] prose-h5:text-[0.75rem] prose-h6:text-[0.6875rem]",
  "prose-strong:text-foreground prose-strong:font-medium",
  "prose-a:text-blue-500 dark:prose-a:text-blue-400 prose-a:no-underline prose-a:underline-offset-4 prose-a:text-[0.8125rem]",
  "prose-code:text-foreground/80 prose-code:bg-muted prose-code:px-1.5 prose-code:py-0.5 prose-code:rounded-md prose-code:font-normal prose-code:text-[0.75rem]!",
  "prose-pre:bg-transparent prose-pre:p-0 prose-pre:m-0",
  "prose-li:marker:text-muted-foreground/70 prose-li:text-[0.8125rem]",
  "prose-blockquote:border-l-primary/50 prose-blockquote:text-muted-foreground prose-blockquote:not-italic prose-blockquote:text-[0.8125rem]",
  "prose-table:my-2 prose-th:border-border prose-td:border-border",
);

/** Generate a URL-friendly slug from heading text content */
function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\w\u4e00-\u9fff\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .trim();
}

/** Convert a hash value into the ID used by rendered headings. */
function hashToHeadingId(prefix: string, hash: string): string {
  const rawHash = hash.startsWith("#") ? hash.slice(1) : hash;
  let decodedHash = rawHash;
  try {
    decodedHash = decodeURIComponent(rawHash);
  } catch {
    // Keep the original value when the hash is not valid URI encoding.
  }
  return `${prefix}${slugify(decodedHash)}`;
}

/** Extract plain text from React children (handles nested elements) */
function extractText(children: React.ReactNode): string {
  if (typeof children === "string") return children;
  if (typeof children === "number") return String(children);
  if (Array.isArray(children)) return children.map(extractText).join("");
  if (isValidElement(children)) {
    const props = children.props as Record<string, unknown>;
    if (props.children) return extractText(props.children as React.ReactNode);
  }
  return "";
}

function Heading({
  level,
  prefix,
  children,
  ...props
}: {
  level: 1 | 2 | 3 | 4 | 5 | 6;
  prefix: string;
  children?: React.ReactNode;
  [key: string]: unknown;
}) {
  const Tag = `h${level}` as const;
  const id = `${prefix}${slugify(extractText(children))}`;
  return (
    <Tag id={id} {...props}>
      {children}
    </Tag>
  );
}

// Override the <code> element to render block code blocks with CodeView.
// The default <pre> component adds "data-block" to the <code> element via cloneElement,
// which triggers a React reconciliation — on the second render pass, the "data-block"
// prop is present, allowing us to distinguish block code from inline code.
const baseComponents: Components = {
  code: ({ className, children, node: _node, ...props }) => {
    if (!("data-block" in props)) {
      // Inline code — render as a styled <code> element
      return (
        <code
          className={cn("rounded bg-muted px-1.5 py-0.5 font-mono text-sm", className)}
          {...props}
        >
          {children}
        </code>
      );
    }

    // Block code — extract raw source text and language, then render via CodeView
    const language = className?.match(/language-(\S+)/)?.[1] || "text";
    // Use "text" for highlighting if the language isn't supported by shiki,
    // while keeping the original language label for display in CodeBlock

    // Languages that Shiki doesn't support but commonly appear in code fences
    const LANGUAGE_FALLBACK: Record<string, string> = {
      commit: "text",
      git: "text",
      "git-diff": "diff",
    };
    const highlightLang = LANGUAGE_FALLBACK[language] ?? language;
    let codeText = "";
    if (typeof children === "string") {
      codeText = children;
    } else if (isValidElement(children)) {
      const childProps = children.props as Record<string, unknown>;
      if (typeof childProps.children === "string") {
        codeText = childProps.children;
      }
    }

    return <CodeBlock language={language} highlightLang={highlightLang} codeText={codeText} />;
  },
  table: ({ className, children, node: _node, ...props }) => (
    <Table {...props} className={cn(className, "text-xs")}>
      {children}
    </Table>
  ),
  thead: ({ className, children, node: _node, ...props }) => (
    <TableHeader {...props} className={cn(className, "border-border")}>
      {children}
    </TableHeader>
  ),
  tbody: ({ className, children, node: _node, ...props }) => (
    <TableBody {...props} className={className}>
      {children}
    </TableBody>
  ),
  tr: ({ className, children, node: _node, ...props }) => (
    <TableRow {...props} className={cn(className, "border-border")}>
      {children}
    </TableRow>
  ),
  th: ({ className, children, node: _node, ...props }) => (
    <TableHead {...props} className={cn(className, "py-2")}>
      {children}
    </TableHead>
  ),
  td: ({ className, children, node: _node, ...props }) => (
    <TableCell {...props} className={className}>
      {children}
    </TableCell>
  ),
  ul: ({ className, children, node: _node, ...props }) => (
    <ul {...props} className={cn(className, "list-inside whitespace-normal pl-2")}>
      {children}
    </ul>
  ),
  ol: ({ className, children, node: _node, ...props }) => (
    <ol {...props} className={cn(className, "list-inside whitespace-normal pl-2")}>
      {children}
    </ol>
  ),
  li: ({ className, children, node: _node, ...props }) => (
    <li {...props} className={cn(className, "[&>p]:inline py-0.5")}>
      {children}
    </li>
  ),
  img: ({ node: _node, ...props }) => (
    <div className="w-full rounded-sm overflow-hidden">
      <img {...props} className="max-w-full m-auto" />
    </div>
  ),
};

function createComponents(
  prefix: string,
  onLinkClickRef: React.RefObject<
    ((href: string, e: React.MouseEvent) => boolean | void) | undefined
  >,
): Components {
  return {
    ...baseComponents,
    a: ({ href, children, node: _node, ...props }: any) => {
      if (href && href.startsWith("#")) {
        const handleClick = (e: React.MouseEvent) => {
          e.preventDefault();
          const targetId = hashToHeadingId(prefix, href);
          const el = document.getElementById(targetId);
          if (el) {
            el.scrollIntoView({ behavior: "smooth", block: "start" });
          }
        };
        return (
          <a href={href} onClick={handleClick} {...props}>
            {children}
          </a>
        );
      }
      if (href && !/^(https?:|data:|mailto:|blob:|web:)/.test(href)) {
        const handleClick = (e: React.MouseEvent) => {
          e.preventDefault();
          onLinkClickRef.current?.(href, e);
        };
        return (
          <a href={href} onClick={handleClick} {...props}>
            {children}
          </a>
        );
      }
      return (
        <a href={href || undefined} target="_blank" rel="noopener noreferrer" {...props}>
          {children}
        </a>
      );
    },
    h1: ({ node: _node, children, ...props }: any) => (
      <Heading level={1} prefix={prefix} {...props}>
        {children}
      </Heading>
    ),
    h2: ({ node: _node, children, ...props }: any) => (
      <Heading level={2} prefix={prefix} {...props}>
        {children}
      </Heading>
    ),
    h3: ({ node: _node, children, ...props }: any) => (
      <Heading level={3} prefix={prefix} {...props}>
        {children}
      </Heading>
    ),
    h4: ({ node: _node, children, ...props }: any) => (
      <Heading level={4} prefix={prefix} {...props}>
        {children}
      </Heading>
    ),
    h5: ({ node: _node, children, ...props }: any) => (
      <Heading level={5} prefix={prefix} {...props}>
        {children}
      </Heading>
    ),
    h6: ({ node: _node, children, ...props }: any) => (
      <Heading level={6} prefix={prefix} {...props}>
        {children}
      </Heading>
    ),
  };
}

export function StreamMarkdown({
  className,
  children,
  isStreaming,
  forceBreaks,
  initalHash,
  imageSource,
  imageSourceKey,
  onLinkClick,
}: StreamMarkdownProps) {
  const rehypePlugins = useMemo(
    () => buildRehypePlugins(imageSource, imageSourceKey),
    [imageSource, imageSourceKey],
  );

  const idPrefix = useId();
  const initialHashTargetRef = useRef<string | null>(null);

  const onLinkClickRef = useRef(onLinkClick);
  // eslint-disable-next-line react/refs
  onLinkClickRef.current = onLinkClick;

  // eslint-disable-next-line react/refs
  const resolvedComponents = useMemo(() => createComponents(idPrefix, onLinkClickRef), [idPrefix]);

  const remarkPlugins = useMemo(() => {
    return forceBreaks ? [remarkBreaks] : undefined;
  }, [forceBreaks]);

  // eslint-disable-next-line react/preserve-manual-memoization
  const { frontmatter, content } = useMemo(() => {
    const matched = children?.match(FRONTMATTER_REGEX);
    if (matched) {
      const frontmatter = matched[1];
      const content = children?.slice(matched[0].length);
      return {
        frontmatter: frontmatter.trim(),
        content: content?.trim(),
      };
    }
    return { frontmatter: undefined, content: children };
  }, [children]);

  useEffect(() => {
    if (!initalHash || initalHash === "#") {
      initialHashTargetRef.current = null;
      return;
    }

    const targetId = hashToHeadingId(idPrefix, initalHash);
    if (initialHashTargetRef.current === targetId) return;

    const target = document.getElementById(targetId);
    if (!target) return;

    initialHashTargetRef.current = targetId;
    target.scrollIntoView({ behavior: "smooth" });
  }, [initalHash, content, idPrefix]);

  return (
    <div className={className ?? typographyClasses}>
      {frontmatter && (
        <div className="whitespace-pre-wrap text-foreground/80 rounded bg-sidebar border border-border p-2 mb-2 text-xs leading-relaxed">
          {frontmatter}
        </div>
      )}
      <Streamdown
        plugins={{ mermaid, math, cjk }}
        components={resolvedComponents}
        shikiTheme={["github-light", "github-dark"]}
        isAnimating={isStreaming}
        linkSafety={{ enabled: false }}
        remarkPlugins={remarkPlugins}
        rehypePlugins={rehypePlugins}
        controls={{
          table: { fullscreen: false },
          mermaid: { fullscreen: false },
        }}
      >
        {content}
      </Streamdown>
    </div>
  );
}
