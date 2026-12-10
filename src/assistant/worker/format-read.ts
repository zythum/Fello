import { formatLocalIso } from "../../shared/local-time";
import { formatTurnMarkdown } from "../../shared/turn-markdown";
import type { WorkerReadResult } from "./types";

function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest > 0 ? `${minutes}m${rest}s` : `${minutes}m`;
}

/**
 * Renders a worker_read result: a YAML header with the turn's facts, then the agent's messages.
 * The prompt is exactly what the worker received, including the report instructions the app adds.
 */
export function formatWorkerRead({ workerId, turn }: WorkerReadResult): string {
  if (!turn) return `Worker ${workerId} has no such turn yet.`;
  const status = turn.error ? "failed" : turn.endedAt ? "finished" : "running";
  return formatTurnMarkdown({
    meta: {
      worker: workerId,
      turn: turn.id,
      status,
      stop_reason: turn.stopReason,
      error: turn.error,
      started_at: formatLocalIso(turn.startedAt),
      duration: turn.endedAt ? formatDuration(turn.endedAt - turn.startedAt) : null,
      prompt: turn.prompt,
    },
    replies: turn.replies,
  });
}
