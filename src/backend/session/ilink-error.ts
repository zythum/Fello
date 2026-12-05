/**
 * 标记某个错误已经由 session 层通过 finishIlinkTurn 推送给 iLink。
 *
 * iLink 消息入口和服务分层都会兜底回一条通用错误；如果轮次已经开始，
 * finishIlinkTurn 已经发过提示，入口就不能再发第二条。
 */
const ILINK_ERROR_REPORTED = "__felloIlinkErrorReported";

export function markIlinkErrorReported(error: unknown): void {
  if (!error || typeof error !== "object") return;
  try {
    (error as Record<string, unknown>)[ILINK_ERROR_REPORTED] = true;
  } catch {
    // 只读 / 冻结对象上标记失败时退回入口兜底，不影响主流程。
  }
}

export function isIlinkErrorReported(error: unknown): boolean {
  return Boolean(
    error && typeof error === "object" && (error as Record<string, unknown>)[ILINK_ERROR_REPORTED],
  );
}
