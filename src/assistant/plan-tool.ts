import { tool } from "ai";
import { PLAN_TOOL_DESCRIPTION, planToolInputSchema, toPlanUpdate } from "../shared/node/plan-tool";
import type { ToolUpdateSender } from "./tool-updates";

/** Replaces the assistant's visible plan. Same contract as the agent's Plan tool. */
export function createPlanTools({ sendUpdate }: { sendUpdate: ToolUpdateSender }) {
  return {
    Plan: tool({
      description: PLAN_TOOL_DESCRIPTION,
      inputSchema: planToolInputSchema,
      execute: async ({ entries }) => {
        await sendUpdate({ sessionUpdate: "plan", ...toPlanUpdate(entries) });
        return { success: true, entriesCount: entries.length };
      },
    }),
  };
}
