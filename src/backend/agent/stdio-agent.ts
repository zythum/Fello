import { spawn, ChildProcess, execFileSync } from "child_process";
import { existsSync } from "fs";
import type { AgentProcess } from "./base-agent";
import { Writable, Readable } from "stream";

interface StdioAgentOptions {
  cwd: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
}

export function spawnStdioAgent(options: StdioAgentOptions): AgentProcess {
  // cwd 不存在时 Node 也会报 `spawn <command> ENOENT`，容易误判成命令找不到，所以先单独检查。
  if (!existsSync(options.cwd)) {
    throw new Error(`工作目录不存在：${options.cwd}`);
  }
  const shouldDetach = process.platform !== "win32";
  const proc = spawn(options.command, options.args, {
    stdio: ["pipe", "pipe", "pipe"],
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    detached: shouldDetach,
    windowsHide: true,
    shell: !shouldDetach && process.platform === "win32", // Windows 上用 shell 解析命令
  });
  if (shouldDetach) {
    proc.unref();
  }

  // 没有 error 监听时，spawn 失败（命令不在 PATH、cwd 不存在等）会变成
  // uncaughtException 使整个应用崩溃。这里把错误交给输出流，让连接以可读的错误失败。
  proc.on("error", (err: NodeJS.ErrnoException) => {
    const hint =
      err.code === "ENOENT"
        ? `无法启动 "${options.command}"：命令不在 PATH 中`
        : `启动 "${options.command}" 失败`;
    const spawnError = new Error(`${hint}（${err.message}）`, { cause: err });
    proc.stdout?.destroy(spawnError);
    proc.stdin?.destroy();
  });

  // Consume stderr to prevent pipe buffer from filling up and blocking the child process
  proc.stderr?.resume();

  let closed = false;

  async function close(): Promise<void> {
    if (closed) {
      return;
    }
    closed = true;
    try {
      proc.stdin.end();
    } catch {}
    await new Promise<void>((resolve) => {
      if (proc.exitCode !== null) {
        resolve();
        return;
      }
      let killTimer: NodeJS.Timeout | null = null;
      const onExit = () => {
        if (killTimer) {
          clearTimeout(killTimer);
        }
        resolve();
      };
      proc.once("exit", onExit);
      killProcessGroup(proc, "SIGTERM");
      killTimer = setTimeout(() => {
        killProcessGroup(proc, "SIGKILL");
        resolve();
      }, 2000);
    });
  }

  function killProcessGroup(proc: ChildProcess, signal: NodeJS.Signals): void {
    const pid = proc.pid;
    if (pid == null) return;
    if (process.platform === "win32") {
      try {
        execFileSync("taskkill", ["/pid", String(pid), "/t", "/f"], {
          stdio: "ignore",
          windowsHide: true,
        });
        return;
      } catch {
        try {
          proc.kill(signal);
          return;
        } catch {}
      }
    }
    try {
      process.kill(-pid, signal);
    } catch {
      try {
        proc.kill(signal);
      } catch {}
    }
  }

  const input = Writable.toWeb(proc.stdin!);
  const output = Readable.toWeb(proc.stdout!) as ReadableStream<any>;

  return {
    input,
    output,
    close,
  };
}
