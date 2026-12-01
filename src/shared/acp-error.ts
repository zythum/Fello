/**
 * Flatten an ACP request error into an Error whose message is the agent's own
 * failure text.
 *
 * ACP agents that throw inside a handler are serialized by the SDK as
 * JSON-RPC `-32603 "Internal error"`, with the thrown `Error.message` moved to
 * `error.data.details` (see the SDK's errorToResult). Keeping only `.message`
 * turns every agent-side failure into "Internal error", so both the UI toast
 * and the iLink reply lose the actual cause.
 */
export function normalizeAcpError(error: unknown): Error {
  if (!(error instanceof Error)) {
    return new Error(error === undefined ? "Request failed" : String(error));
  }

  const data = (error as { data?: unknown }).data;
  // { details } is the common shape (the thrown message isn't JSON); the SDK
  // parses JSON-looking messages instead, in which case data itself is the
  // value and the original text would be lost.
  const details =
    typeof data === "string"
      ? data
      : data && typeof data === "object"
        ? (data as Record<string, unknown>).details
        : undefined;
  if (typeof details === "string" && details.trim() && details.trim() !== error.message) {
    return new Error(details.trim(), { cause: error });
  }
  return error;
}
