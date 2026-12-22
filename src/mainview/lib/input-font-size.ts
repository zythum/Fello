/**
 * 输入框字号工具。
 *
 * iOS Safari / WKWebView 在聚焦 `font-size < 16px` 的 input / textarea 时会自动放大页面，
 * 因此在移动端 / 触屏设备上把输入框字号提到 16px；桌面端沿用设计字号。
 */
const MOBILE_INPUT_FONT_SIZE = 16;

/** 按设备取输入框字号：移动端（coarse pointer）不低于 16px，避免聚焦时页面被缩放。 */
export function inputFontSize(desktopSize: number, mobile: boolean): number {
  return mobile ? Math.max(desktopSize, MOBILE_INPUT_FONT_SIZE) : desktopSize;
}
