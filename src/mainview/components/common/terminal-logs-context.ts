import { createContext } from "react";

/**
 * Static terminal logs (terminalId -> log).
 * When provided, AgentTerminalOutput reads from it directly and skips the global store and backend.
 */
export const TerminalLogsContext = createContext<Record<string, string> | null>(null);
