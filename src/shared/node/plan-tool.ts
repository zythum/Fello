import type { Plan, PlanEntry } from "@agentclientprotocol/sdk";
import { z } from "zod";

/** Description and input schema shared by every agent that exposes the Plan tool. */
export const PLAN_TOOL_DESCRIPTION = `Create or update an execution plan for the current session.
Plans consist of multiple entries representing tasks or goals.
Each entry has a content description, priority (high/medium/low), and status (pending/in_progress/completed).
This tool directly sends a plan update to the client, which replaces the entire plan with the provided entries.`;

export const planToolInputSchema = z.object({
  entries: z
    .array(
      z.object({
        content: z.string().describe("Human-readable description of the task."),
        priority: z.enum(["high", "medium", "low"]).describe("Relative importance of the task."),
        status: z
          .enum(["pending", "in_progress", "completed"])
          .describe("Current execution status of the task."),
      }),
    )
    .describe("The list of plan entries. The client replaces the entire plan with this list."),
});

/** Builds the ACP `plan` session update body from the tool input. */
export function toPlanUpdate(entries: z.infer<typeof planToolInputSchema>["entries"]): Plan {
  return {
    entries: entries.map((entry): PlanEntry => ({
      content: entry.content,
      priority: entry.priority,
      status: entry.status,
    })),
  };
}
