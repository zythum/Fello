import { spawn, type ChildProcess } from "child_process";
import { randomBytes } from "crypto";
import { killProcessGroupLater, terminateProcess } from "../../shared/node/process-tree";
import { getTerminalOutputEncoding } from "../../shared/node/terminal-encoding";

export interface AgentTerminalProcess {
  id: string;
  sessionId: string;
  process: ChildProcess;
  outputBuffer: Buffer;
  outputByteLimit: number;
  /** 缓冲区是否曾因超过 outputByteLimit 丢弃过开头的数据 */
  truncated: boolean;
  exitCode: number | null;
  signal: string | null;
  isFinished: boolean;
  /**
   * The command leads its own process group (POSIX), so `kill` and `release` reach everything a
   * shell started, not only the shell. Without it, a compound command such as `a && b` is
   * reported as finished while `b` keeps running.
   */
  group: boolean;
  onData: (data: string) => void;
  onExit: (exitCode: number | null, signal: string | null) => void;
  outputDecoder: InstanceType<typeof TextDecoder>;
}

/** Time a command gets to end on `kill` (SIGTERM) before it is killed with SIGKILL. */
const KILL_GRACE_MS = 3000;

export class AgentTerminalManager {
  private terminals = new Map<string, AgentTerminalProcess>();

  constructor(private emitOutput: (sessionId: string, terminalId: string, data: string) => void) {}

  create(
    sessionId: string,
    command: string,
    args: string[],
    cwd: string,
    env: Record<string, string>,
    outputByteLimit: number,
  ): string {
    const terminalId = "term_" + randomBytes(6).toString("hex");

    const group = process.platform !== "win32";
    const proc = spawn(command, args, {
      cwd,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
      shell: true, // Use shell to support commands like 'npm' easily on Windows
      windowsHide: true,
      detached: group,
    });

    const terminal: AgentTerminalProcess = {
      id: terminalId,
      sessionId,
      process: proc,
      outputBuffer: Buffer.alloc(0),
      outputByteLimit,
      truncated: false,
      exitCode: null,
      signal: null,
      isFinished: false,
      group,
      onData: () => {},
      onExit: () => {},
      outputDecoder: new TextDecoder(getTerminalOutputEncoding(), { fatal: false }),
    };

    const handleData = (chunk: Buffer) => {
      let newBuffer = Buffer.concat([terminal.outputBuffer, chunk]);
      if (newBuffer.length > terminal.outputByteLimit) {
        // truncate from the beginning；切点若落在多字节字符中间，则后移到字符边界，
        // 避免缓冲区（进而 rawOutput / 工具返回值）以替换字符开头
        let start = newBuffer.length - terminal.outputByteLimit;
        while (start < newBuffer.length && (newBuffer.readUInt8(start) & 0xc0) === 0x80) {
          start += 1;
        }
        newBuffer = newBuffer.subarray(start);
        terminal.truncated = true;
      }
      terminal.outputBuffer = newBuffer;
      const text = terminal.outputDecoder.decode(chunk, { stream: true });
      this.emitOutput(sessionId, terminalId, text);
    };

    proc.stdout?.on("data", handleData);
    proc.stderr?.on("data", handleData);

    const finishTerminal = (code: number | null, signal: string | null) => {
      if (terminal.isFinished) return;
      terminal.isFinished = true;
      terminal.exitCode = code;
      terminal.signal = signal;
      terminal.onExit(code, signal);
    };

    proc.on("exit", (code, signal) => finishTerminal(code, signal));

    proc.on("error", (err) => {
      handleData(Buffer.from(`\n[Error: ${err.message}]\n`));
      // A process that could not start, such as a missing cwd, never emits `exit`. Without this,
      // `waitForExit` would wait for ever. Other errors (a failed kill) leave a live process.
      if (proc.pid === undefined) finishTerminal(null, null);
    });

    this.terminals.set(terminalId, terminal);
    return terminalId;
  }

  getOutput(terminalId: string): { output: string; truncated: boolean } {
    const terminal = this.terminals.get(terminalId);
    if (!terminal) {
      throw new Error(`Terminal ${terminalId} not found`);
    }
    return {
      output: terminal.outputDecoder.decode(terminal.outputBuffer),
      truncated: terminal.truncated,
    };
  }

  getTerminal(terminalId: string): AgentTerminalProcess | undefined {
    return this.terminals.get(terminalId);
  }

  async waitForExit(
    terminalId: string,
  ): Promise<{ exitCode: number | null; signal: string | null }> {
    const terminal = this.terminals.get(terminalId);
    if (!terminal) {
      throw new Error(`Terminal ${terminalId} not found`);
    }
    if (terminal.isFinished) {
      return { exitCode: terminal.exitCode, signal: terminal.signal };
    }
    return new Promise((resolve) => {
      const originalOnExit = terminal.onExit;
      terminal.onExit = (code, signal) => {
        originalOnExit(code, signal);
        resolve({ exitCode: code, signal });
      };
    });
  }

  kill(terminalId: string): void {
    const terminal = this.terminals.get(terminalId);
    if (!terminal) return;
    if (!terminal.isFinished) {
      terminateProcess(terminal.process, "SIGTERM", { group: terminal.group });
      // A command that ignores SIGTERM would otherwise run on, and the stop button would do nothing.
      if (terminal.group && terminal.process.pid !== undefined) {
        killProcessGroupLater(terminal.process.pid, KILL_GRACE_MS);
      }
    }
  }

  release(terminalId: string): void {
    const terminal = this.terminals.get(terminalId);
    if (!terminal) return;
    if (!terminal.isFinished) {
      terminateProcess(terminal.process, "SIGKILL", { group: terminal.group });
    }
    this.terminals.delete(terminalId);
  }

  /** 杀死指定 session 的所有 agent 终端（发送 SIGTERM） */
  killBySession(sessionId: string): number {
    let count = 0;
    for (const terminal of this.terminals.values()) {
      if (terminal.sessionId === sessionId) {
        this.kill(terminal.id);
        count++;
      }
    }
    return count;
  }
}
