import { stringify } from "yaml";

/**
 * One text format for "what the agent said in a turn", shared by `worker_read` and the chat
 * copy button: the agent's messages as Markdown, optionally behind a YAML header with the
 * turn's metadata (prompt, times, status). Tool calls and reasoning are not part of it.
 * The main process and the renderer both import this, so it must stay free of Node APIs.
 */

export type TurnMarkdownMeta = Record<string, string | number | boolean | null | undefined>;

export type TurnMarkdownInput = {
  /** The agent's messages in order. Blank ones are skipped. */
  replies: readonly string[];
  /** When given, written as a YAML header before the replies. Empty values are left out. */
  meta?: TurnMarkdownMeta;
};

export function formatTurnMarkdown({ replies, meta }: TurnMarkdownInput): string {
  const body = replies
    .map((reply) => reply.trim())
    .filter(Boolean)
    .join("\n\n");
  if (!meta) return body;

  const entries = Object.entries(meta).filter(
    ([, value]) => value !== undefined && value !== null && value !== "",
  );
  if (entries.length === 0) return body;
  // lineWidth 0 keeps long values on one line; multi-line text becomes a block scalar.
  const header = `---\n${stringify(Object.fromEntries(entries), { lineWidth: 0 })}---`;
  return body ? `${header}\n\n${body}` : header;
}
