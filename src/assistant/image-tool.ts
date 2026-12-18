import {
  generateText,
  tool,
  type FilePart,
  type LanguageModel,
  type ModelMessage,
  type TextPart,
} from "ai";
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
import { resolveUserPath } from "../shared/node/path-utils";
import { runWithToolUpdates, type ToolUpdateSender } from "./tool-updates";

export type ImageToolsDeps = {
  workspace: string;
  sendUpdate: ToolUpdateSender;
  /** The model of the current turn. It is probed for vision, and image_analysis asks it. */
  getModel: () => Exclude<LanguageModel, string>;
  signal?: AbortSignal;
  /** Images MCP tools returned; they are attached to the next step like image_read images. */
  inbox?: McpImageInbox;
};

/**
 * image_read / image_analysis: how the assistant looks at an image file, for example a
 * screenshot that an MCP tool saved to the workspace. The tool result and the history carry
 * only text; the pixels reach the model for the one step that asks for them.
 */
export function createImageTools(deps: ImageToolsDeps) {
  // Images requested by image_read, waiting for the next model step.
  const pending: Array<TextPart | FilePart> = [];
  let pendingBase64Bytes = 0;
  // A turn that was cancelled can leave images behind; they belong to that turn, not this one.
  deps.inbox?.drain();

  /**
   * A model that does not accept images must fail here with a reason. Some servers drop the
   * image and answer 200, and the model then describes something it never saw.
   */
  async function assertVisionSupport(): Promise<void> {
    const model = deps.getModel();
    if (await modelSupportsVision(model, deps.signal)) return;
    throw new Error(
      `the current model (${model.modelId}) does not accept image input: a probe image of four solid colors was not recognized. Switch to a vision-capable model to work with images.`,
    );
  }

  function resolveImages(images: Array<{ name: string; path: string }>) {
    return images.map((image) => ({
      name: image.name,
      path: resolveUserPath(image.path, deps.workspace),
    }));
  }

  /**
   * The files the call looks at, as absolute paths for the chat's file links. A path that cannot
   * be resolved (for example an empty one) is left out: the call itself reports it as a failure.
   */
  function locationsOf(images: Array<{ name: string; path: string }>) {
    return images.flatMap((image) => {
      try {
        return [{ path: resolveUserPath(image.path, deps.workspace) }];
      } catch {
        return [];
      }
    });
  }

  const imageRead = tool({
    description: `Load local image files into the conversation so you can see them directly.

Use this when you need to inspect the actual pixels yourself: UI screenshots, design mockups, diagrams, charts, photos. The images are attached to your next step, so you can reason about layout, color, alignment and other visual details. The attachment lasts for that single step only: if a later step still needs the image, call image_read again. If you only need a written answer and do not need to see the image yourself, use image_analysis instead. This tool requires a vision-capable model: the first call checks whether the current model can actually see images and fails with an explanation if it cannot.

${BATCH_GUIDANCE}

${NORMALIZATION_NOTE}`,
    inputSchema: z.object({ images: imagesSchema }),
    execute: async ({ images }, { toolCallId }) =>
      runWithToolUpdates(
        deps.sendUpdate,
        {
          toolCallId,
          title: `image_read ${images.map((image) => image.name).join(", ")}`,
          kind: "read",
          rawInput: { images },
          locations: locationsOf(images),
        },
        async () => {
          await assertVisionSupport();
          const remaining = MAX_TOTAL_BASE64_BYTES - pendingBase64Bytes;
          if (remaining <= 0) throw new Error("image budget exhausted for this turn");

          const { content, loaded, failures, usedBase64Bytes } = await loadImagesForModel(
            resolveImages(images),
            deps.workspace,
            remaining,
          );
          if (loaded.length === 0) {
            throw new Error(`Failed to read any image: ${failures.join("; ")}`);
          }
          pendingBase64Bytes += usedBase64Bytes;
          pending.push(...content);

          const summary = loaded
            .map((image) => `${image.name} (${describeLoadedImage(image)})`)
            .join(", ");
          return [
            `Loaded ${loaded.length} image(s) for viewing: ${summary}.`,
            failures.length > 0 ? `[failed to read: ${failures.join("; ")}]` : "",
          ]
            .filter(Boolean)
            .join("\n");
        },
      ),
  });

  const imageAnalysis = tool({
    description: `Analyze one or more image files by reading them and using vision capabilities to understand their content.

Use this when you need a written answer about image content (for example describe what is in the image, extract text from a screenshot, analyze a diagram, identify UI elements, read charts). Every image in one call is analyzed in one go: each image carries a name that labels it in the request, so you can refer to that name in the query and attribute the findings in the answer.

${BATCH_GUIDANCE}

If you need to inspect the actual pixels yourself rather than receive a text description, use image_read instead.

This tool needs a vision-capable model: the first call checks whether the current model can actually see images and fails with an explanation if it cannot.

${NORMALIZATION_NOTE}

Provide a specific query describing what you want to know about the images. The more specific the query, the better the analysis.`,
    inputSchema: z.object({
      images: imagesSchema,
      query: z
        .string()
        .min(1)
        .describe(
          "What you want to know about the images. Be specific (for example 'Extract all text from this screenshot', 'Describe the UI layout', 'Which of these charts has the highest value?').",
        ),
    }),
    execute: async ({ images, query }, { toolCallId }) =>
      runWithToolUpdates(
        deps.sendUpdate,
        {
          toolCallId,
          title: `image_analysis ${images.map((image) => image.name).join(", ")}`,
          kind: "read",
          rawInput: { images, query },
          locations: locationsOf(images),
        },
        async () => {
          await assertVisionSupport();
          const { content, failures } = await loadImagesForModel(
            resolveImages(images),
            deps.workspace,
          );
          if (content.length === 0) {
            throw new Error(`Failed to read any image: ${failures.join("; ")}`);
          }
          const result = await generateText({
            model: deps.getModel(),
            messages: [{ role: "user", content: [...content, { type: "text", text: query }] }],
            abortSignal: deps.signal,
            providerOptions: {
              openaiCompatible: { thinking: { type: "disabled" }, enable_thinking: false },
            },
          });
          const analysis = result.text || "(no analysis returned)";
          return failures.length > 0
            ? `${analysis}\n\n[failed to read: ${failures.join("; ")}]`
            : analysis;
        },
      ),
  });

  return {
    tools: { image_read: imageRead, image_analysis: imageAnalysis },
    /**
     * Adds the images that image_read loaded, and the images MCP tools returned, to the messages
     * of the next step, as user content. Returns undefined when nothing is waiting.
     */
    injectPendingImages: async (messages: ModelMessage[]): Promise<ModelMessage[] | undefined> => {
      // The budget is what image_read has not used in this step.
      const fromMcp = await loadMcpImagesForStep(deps.inbox?.drain() ?? [], {
        cwd: deps.workspace,
        model: deps.getModel(),
        signal: deps.signal,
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
          "The images requested with image_read are attached below. Use them to answer the user's request.",
        );
      }
      if (fromMcp) notices.push(mcpImagesNotice("image_read"));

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
