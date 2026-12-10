import { execFileSync } from "child_process";

export type TerminalOutputEncoding = "utf-8" | "gbk";

function detect(): TerminalOutputEncoding {
  if (process.platform !== "win32") {
    return "utf-8";
  }
  try {
    const output = execFileSync("cmd", ["/d", "/s", "/c", "chcp"], {
      encoding: "buffer",
      windowsHide: true,
    });
    const codePage = Number.parseInt(output.toString("latin1").match(/(\d+)/)?.[1] ?? "936", 10);
    if (codePage === 65001) return "utf-8";
    if (codePage === 936 || codePage === 54936) return "gbk";
  } catch {}
  return "utf-8";
}

let cached: TerminalOutputEncoding | undefined;

/**
 * Encoding of what a console program writes to a pipe: the system code page on Windows (GBK on a
 * Chinese system), UTF-8 elsewhere. The code page does not change while the app runs, so it is
 * detected once, because the detection starts a process and blocks until it ends.
 */
export function getTerminalOutputEncoding(): TerminalOutputEncoding {
  cached ??= detect();
  return cached;
}
