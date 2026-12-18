export type McpInboxImage = {
  /** Caption of the image in the request. */
  name: string;
  /** Absolute path of the saved file. */
  path: string;
};

/**
 * Where images returned by MCP tools wait until the next model step. The MCP tools live as long
 * as the session and the image tools as long as a turn, so the two meet here.
 */
export type McpImageInbox = {
  push: (image: McpInboxImage) => void;
  /** Takes everything that is waiting, in the order it arrived. */
  drain: () => McpInboxImage[];
};

export function createMcpImageInbox(): McpImageInbox {
  let waiting: McpInboxImage[] = [];
  return {
    push: (image) => {
      waiting.push(image);
    },
    drain: () => {
      const taken = waiting;
      waiting = [];
      return taken;
    },
  };
}
