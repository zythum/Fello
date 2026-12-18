import {
  tool,
  generateText,
  type FilePart,
  type ModelMessage,
  type TextPart,
  type ToolSet,
} from "ai";
import { resolve } from "path";
import { z } from "zod";
import {
  BATCH_GUIDANCE,
  MAX_TOTAL_BASE64_BYTES,
  NORMALIZATION_NOTE,
  describeLoadedImage,
  errorMessage,
  imagesSchema,
  loadImagesForModel,
  loadMcpImagesForStep,
  mcpImagesNotice,
  modelSupportsVision,
} from "../shared/node/image-vision";
import type { McpImageInbox } from "../shared/node/mcp-image-inbox";
import type { AgentClientProxy } from "./agent-client-proxy";
import type { ApiLanguageModel } from "./api-language-model";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ImageToolsParams = {
  /** Session ID (for tool_call UI updates) */
  sessionId: string;
  /** Working directory for resolving relative paths */
  cwd: string;
  /** Get the current ACP connection */
  getConnection: () => AgentClientProxy | null;
  /** Get the AI model instance (same model as the current session) */
  getModel: () => ApiLanguageModel;
  /** AbortSignal from the parent session */
  parentSignal?: AbortSignal;
  /** Images MCP tools returned; they are attached to the next step like ImageRead images. */
  inbox?: McpImageInbox;
};

export type ImageToolBundle = {
  tools: ToolSet;
  /**
   * Attach images loaded by ImageRead, and images MCP tools returned, to the next model step as
   * user content. Returns undefined when nothing is pending.
   */
  injectPendingImages: (messages: ModelMessage[]) => Promise<ModelMessage[] | undefined>;
};

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

export function createImageTools(params: ImageToolsParams): ImageToolBundle {
  // Images requested by ImageRead, waiting for the next model step.
  const pending: Array<TextPart | FilePart> = [];
  let pendingBase64Bytes = 0;
  // A turn that was cancelled can leave images behind; they belong to that turn, not this one.
  params.inbox?.drain();

  /**
   * 图片类工具的前置检查：模型不接受图片时立刻失败并说明原因。
   * 否则图片会被服务商静默丢弃（实测部分 openai-compatible 服务端就是 200 + 丢图），
   * 模型会照着上下文编造内容；严格校验的服务端则会 400 掉整个 turn。
   */
  async function assertVisionSupport(): Promise<void> {
    const model = params.getModel();
    if (await modelSupportsVision(model, params.parentSignal)) return;
    throw new Error(
      `the current model (${model.modelId}) does not accept image input — a probe image of four solid colors was not recognized. Switch to a vision-capable model to work with images.`,
    );
  }

  const imageAnalysis = tool({
    description: `Analyze one or more image files by reading them and using vision capabilities to understand their content.

Use this when you need a written answer about image content (e.g., describe what's in the image, extract text from a screenshot, analyze a diagram, identify UI elements, read charts). Every image in one call is analyzed in one go: each image carries a name that labels it in the request, so you can refer to that name in the query and attribute the findings in the answer.

${BATCH_GUIDANCE}

If you need to inspect the actual pixels yourself rather than receive a text description, use ImageRead instead.

This tool needs a vision-capable model: the first call checks whether the current model can actually see images (the verdict is cached for 3 hours) and fails with an explanation if it cannot.

For simple metadata queries (dimensions, format), use image_metadata instead.

${NORMALIZATION_NOTE}

Provide a specific query describing what you want to know about the images — the more specific the query, the better the analysis.`,
    inputSchema: z.object({
      images: imagesSchema,
      query: z
        .string()
        .min(1)
        .describe(
          "What you want to know about the images. Be specific (e.g., 'Extract all text from this screenshot', 'Describe the UI layout', 'Which of these charts has the highest value?').",
        ),
    }),
    execute: async ({ images, query }, { toolCallId }) => {
      const connection = params.getConnection();
      const imageLabel = images.map((image) => image.name).join(", ");

      // Broadcast tool_call start
      if (connection) {
        await connection.sessionUpdate({
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "tool_call",
            toolCallId,
            title: `image_analysis ${imageLabel}`,
            kind: "read" as const,
            status: "in_progress",
            rawInput: { images, query },
            locations: images.map((image) => ({ path: resolve(params.cwd, image.path) })),
          },
        });
      }

      try {
        await assertVisionSupport();

        const { content, failures } = await loadImagesForModel(images, params.cwd);

        if (content.length === 0) {
          throw new Error(`Failed to read any image — ${failures.join("; ")}`);
        }

        content.push({ type: "text", text: query });

        // Run internal inference with the images as user message content blocks
        const result = await generateText({
          model: params.getModel(),
          messages: [
            {
              role: "user",
              content,
            },
          ],
          abortSignal: params.parentSignal,
          providerOptions: {
            openaiCompatible: {
              thinking: { type: "disabled" },
              enable_thinking: false,
            },
          },
        });

        const analysisText = result.text || "(no analysis returned)";
        const outputText =
          failures.length > 0
            ? `${analysisText}\n\n[failed to read: ${failures.join("; ")}]`
            : analysisText;

        // Broadcast tool_call completion
        if (connection) {
          await connection.sessionUpdate({
            sessionId: params.sessionId,
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId,
              status: "completed",
              content: [
                {
                  type: "content" as const,
                  content: { type: "text" as const, text: outputText },
                },
              ],
            },
          });
        }

        return outputText;
      } catch (error) {
        const errorText = errorMessage(error);

        // Broadcast tool_call failure
        if (connection) {
          await connection.sessionUpdate({
            sessionId: params.sessionId,
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId,
              status: "failed",
              content: [
                {
                  type: "content" as const,
                  content: {
                    type: "text" as const,
                    text: `Error analyzing images: ${errorText}`,
                  },
                },
              ],
            },
          });
        }

        return `Error analyzing images: ${errorText}`;
      }
    },
  });

  const imageRead = tool({
    description: `Load local image files into the conversation so you can see them directly.

Use this when you need to inspect the actual pixels yourself: UI screenshots, design mockups, diagrams, charts, photos. The images are attached to your next step as user content, so you can reason about layout, color, alignment and other visual details. The attachment lasts for that single step only: if a later step still needs the image, call ImageRead again. If you only need a written description and do not need to see the image yourself, use ImageAnalysis instead. This tool requires a vision-capable model: the first call checks whether the current model can actually see images (the verdict is cached for 3 hours) and fails with an explanation if it cannot.

${BATCH_GUIDANCE}

${NORMALIZATION_NOTE}`,
    inputSchema: z.object({
      images: imagesSchema,
    }),
    execute: async ({ images }, { toolCallId }) => {
      const connection = params.getConnection();
      const imageLabel = images.map((image) => image.name).join(", ");

      // Broadcast tool_call start
      if (connection) {
        await connection.sessionUpdate({
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "tool_call",
            toolCallId,
            title: `image_read ${imageLabel}`,
            kind: "read" as const,
            status: "in_progress",
            rawInput: { images },
            locations: images.map((image) => ({ path: resolve(params.cwd, image.path) })),
          },
        });
      }

      try {
        await assertVisionSupport();

        const remaining = MAX_TOTAL_BASE64_BYTES - pendingBase64Bytes;
        if (remaining <= 0) {
          throw new Error("image budget exhausted for this turn");
        }

        const { content, loaded, failures, usedBase64Bytes } = await loadImagesForModel(
          images,
          params.cwd,
          remaining,
        );

        if (loaded.length === 0) {
          throw new Error(`Failed to read any image — ${failures.join("; ")}`);
        }

        pendingBase64Bytes += usedBase64Bytes;
        pending.push(...content);

        const summary = loaded
          .map((image) => `${image.name} (${describeLoadedImage(image)})`)
          .join(", ");
        const outputText = [
          `Loaded ${loaded.length} image(s) for viewing: ${summary}.`,
          failures.length > 0 ? `[failed to read: ${failures.join("; ")}]` : "",
        ]
          .filter(Boolean)
          .join("\n");

        // Broadcast tool_call completion
        if (connection) {
          await connection.sessionUpdate({
            sessionId: params.sessionId,
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId,
              status: "completed",
              content: [
                {
                  type: "content" as const,
                  content: { type: "text" as const, text: outputText },
                },
              ],
            },
          });
        }

        return outputText;
      } catch (error) {
        const errorText = errorMessage(error);

        // Broadcast tool_call failure
        if (connection) {
          await connection.sessionUpdate({
            sessionId: params.sessionId,
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId,
              status: "failed",
              content: [
                {
                  type: "content" as const,
                  content: {
                    type: "text" as const,
                    text: `Error reading images: ${errorText}`,
                  },
                },
              ],
            },
          });
        }

        return `Error reading images: ${errorText}`;
      }
    },
  });

  return {
    tools: { ImageAnalysis: imageAnalysis, ImageRead: imageRead },
    injectPendingImages: async (messages) => {
      // Images MCP tools returned. The budget is what ImageRead has not used in this step.
      const fromMcp = await loadMcpImagesForStep(params.inbox?.drain() ?? [], {
        cwd: params.cwd,
        model: params.getModel(),
        signal: params.parentSignal,
        maxTotalBase64Bytes: MAX_TOTAL_BASE64_BYTES - pendingBase64Bytes,
      }).catch((error) => {
        console.warn("[image] Could not attach MCP images:", errorMessage(error));
        return null;
      });

      if (pending.length === 0 && !fromMcp) return undefined;

      const requested = pending.splice(0, pending.length);
      pendingBase64Bytes = 0;

      const notices: string[] = [];
      if (requested.length > 0) {
        notices.push(
          "The images requested with ImageRead are attached below. Use them to answer the user's request.",
        );
      }
      if (fromMcp) notices.push(mcpImagesNotice("ImageRead"));

      return [
        ...messages,
        {
          role: "user",
          content: [
            { type: "text", text: notices.join("\n") },
            ...requested,
            ...(fromMcp?.content ?? []),
          ],
        },
      ];
    },
  };
}
