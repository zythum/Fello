/**
 * Clipboard utilities with HTTP fallback.
 *
 * `navigator.clipboard` requires a secure context (HTTPS or localhost).
 * - write: falls back to `execCommand("copy")` — works in HTTP.
 * - read: no reliable HTTP fallback — callers should check capability first.
 */

let _hasClipboardApi: boolean | null = null;

function hasElectronBridge(): boolean {
  return typeof window !== "undefined" && typeof window.fello?.invoke === "function";
}

function hasClipboardApi(): boolean {
  if (_hasClipboardApi !== null) return _hasClipboardApi;
  _hasClipboardApi =
    hasElectronBridge() ||
    (typeof navigator !== "undefined" &&
      typeof navigator.clipboard?.writeText === "function" &&
      typeof navigator.clipboard?.readText === "function");
  return _hasClipboardApi;
}

/**
 * Returns true if `navigator.clipboard` is available.
 * Use this to conditionally show/hide paste buttons.
 */
export function isClipboardApiAvailable(): boolean {
  return hasClipboardApi();
}

/**
 * Copy text to clipboard.
 * Uses `navigator.clipboard` when available, falls back to `execCommand("copy")`.
 */
export async function copyText(text: string): Promise<boolean> {
  if (hasClipboardApi()) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Permission denied — fall through to fallback
    }
  }

  // Fallback: execCommand (works in HTTP, deprecated but still supported)
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    textarea.style.pointerEvents = "none";
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

/**
 * Read text from clipboard.
 * Electron 下走主进程 clipboard（渲染层的 `clipboard-read` 权限被拒绝）；
 * WebUI 用 `navigator.clipboard`（仅安全上下文 HTTPS/localhost）。
 * 没有可用的读取方式时返回 null — 调用前用 `isClipboardApiAvailable()` 判断。
 */
export async function readText(): Promise<string | null> {
  if (hasElectronBridge()) {
    try {
      const text = await window.fello!.invoke("readClipboardText");
      return typeof text === "string" ? text : null;
    } catch {
      // 落到浏览器剪贴板 API
    }
  }
  if (!hasClipboardApi()) return null;
  try {
    return await navigator.clipboard.readText();
  } catch {
    return null;
  }
}
