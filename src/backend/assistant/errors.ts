/** 忙碌信号的人类可读文案；只在日志里出现，跨层识别一律用类型。 */
const ASSISTANT_BUSY_MESSAGE = "Assistant is busy.";

/**
 * The assistant refused to start a turn because one is already streaming or a Dream is
 * running. Callers must read it as "this turn never started" — a wake waits, the session
 * layer queues a desktop message — never as a turn failure.
 *
 * Kept in its own module (besides the runtime) so same-process callers such as the session
 * layer can use `instanceof` without importing the whole assistant runtime or comparing the
 * message text.
 */
export class AssistantBusyError extends Error {
  constructor() {
    super(ASSISTANT_BUSY_MESSAGE);
    this.name = "AssistantBusyError";
  }
}

export function isAssistantBusyError(error: unknown): error is AssistantBusyError {
  return error instanceof AssistantBusyError;
}
