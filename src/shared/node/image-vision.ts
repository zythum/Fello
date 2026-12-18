import { resolve } from "path";
import { readFile, stat } from "fs/promises";
import type sharpFactory from "sharp";
import type { Metadata } from "sharp";
import { generateText, type FilePart, type LanguageModel, type TextPart } from "ai";
import { z } from "zod";

// Reading images for a vision model, shared by the API agents and the personal assistant:
// decoding and shrinking the files, the vision probe, and the tool input schema. Each side
// keeps its own tools, which differ in how they report to the UI.

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ImageInput = {
  name: string;
  path: string;
};

export type LoadedImage = {
  name: string;
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
  /** Source longest side over the sent longest side: multiply image coordinates by it. 1 when not resized. */
  scale: number;
  bytes: number;
  base64Bytes: number;
  resized: boolean;
};

export type LoadedImages = {
  content: Array<TextPart | FilePart>;
  loaded: LoadedImage[];
  failures: string[];
  usedBase64Bytes: number;
};

// ---------------------------------------------------------------------------
// Image preprocessing
// ---------------------------------------------------------------------------

/** Reject source files above this size before decoding. */
const MAX_SOURCE_IMAGE_BYTES = 20 * 1024 * 1024;
/** Per-image base64 budget (excluding the data: prefix). */
const MAX_IMAGE_BASE64_BYTES = 5 * 1024 * 1024;
/**
 * Total base64 budget for one tool call (and for all pending ImageRead images).
 * 20 MB base64 塞进一个请求体、还要在每个 step 重发，实际会先撞上服务端的请求体
 * 上限，所以在本地就收到 12 MB，超限的图直接报错而不是等 provider 回 413。
 */
export const MAX_TOTAL_BASE64_BYTES = 12 * 1024 * 1024;
/** Longest side after resizing, for a single image. */
const MAX_IMAGE_DIMENSION = 2000;
/** 一批多张时单张最长边的下限，避免张数一多就缩成看不清的小图。 */
const MIN_BATCH_DIMENSION = 640;
/** Guard against decompression bombs. */
const MAX_INPUT_PIXELS = 100_000_000;

const JPEG_QUALITIES = [88, 80, 72, 64] as const;
const SHRINK_FACTOR = 0.82;
const MAX_SHRINK_STEPS = 8;

type SharpModule = typeof sharpFactory;
let sharpPromise: Promise<SharpModule> | null = null;

/** Lazy-load sharp so the native module is only loaded when an image is read. */
function getSharp(): Promise<SharpModule> {
  if (!sharpPromise) {
    sharpPromise = import("sharp")
      .then((module) => module.default)
      .catch((error) => {
        sharpPromise = null;
        throw error;
      });
  }
  return sharpPromise;
}

export type PreparedImage = {
  buffer: Buffer;
  mediaType: "image/png" | "image/jpeg";
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
  resized: boolean;
  firstFrameOnly: boolean;
};

function base64Length(buffer: Buffer): number {
  return Math.ceil(buffer.length / 3) * 4;
}

export function formatMegabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The factor that turns a coordinate on the image the model sees into a coordinate on the
 * original. It comes from the longest side, which is the one the resize fits, so rounding the
 * other side to whole pixels does not leak into it.
 */
function coordinateScale(prepared: PreparedImage): number {
  const sent = Math.max(prepared.width, prepared.height);
  const source = Math.max(prepared.sourceWidth, prepared.sourceHeight);
  return Number((source / sent).toFixed(4));
}

/** How a loaded image is described to the model and in tool results: size, and the scale. */
export function describeLoadedImage(image: LoadedImage): string {
  const size = `${image.width}×${image.height} px, ${formatMegabytes(image.bytes)}`;
  if (!image.resized) return size;
  return `${size}, resized from ${image.sourceWidth}×${image.sourceHeight}, scale ×${image.scale}`;
}

function orientedDimensions(metadata: Metadata): { width: number; height: number } {
  const width = metadata.width ?? 0;
  const height = metadata.height ?? 0;
  // EXIF orientations 5-8 rotate the image by 90 degrees, so width/height swap.
  const swapped = metadata.orientation != null && metadata.orientation >= 5;
  return swapped ? { width: height, height: width } : { width, height };
}

function fitDimensions(
  width: number,
  height: number,
  max: number,
): { width: number; height: number } {
  const longest = Math.max(width, height, 1);
  const scale = Math.min(1, max / longest);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/**
 * 一批图片里单张的尺寸上限。
 * 图片 token 数基本与像素数成正比（实测 deepseek：2000×1500 ≈ 1000 tokens/张），
 * 所以张数越多、单张越要降采样：最长边按 √N 缩放，让一批的总像素大致恒定。
 * N=1→2000px，2→1414px，4→1000px，8→707px，10→632px（不低于 640px）。
 */
function batchMaxDimension(count: number): number {
  if (count <= 1) return MAX_IMAGE_DIMENSION;
  const scaled = Math.round(MAX_IMAGE_DIMENSION / Math.sqrt(count));
  return Math.max(MIN_BATCH_DIMENSION, Math.min(MAX_IMAGE_DIMENSION, scaled));
}

/**
 * Decode, auto-orient, resize and re-encode an image so it fits the per-image
 * base64 budget. Alpha images stay PNG; opaque images become JPEG, shrinking
 * quality and dimensions until they fit.
 */
export async function prepareImageForModel(
  absPath: string,
  maxBase64Bytes: number,
  maxDimension: number = MAX_IMAGE_DIMENSION,
): Promise<PreparedImage> {
  const fileStat = await stat(absPath);
  if (!fileStat.isFile()) {
    throw new Error("not a regular file");
  }
  if (fileStat.size > MAX_SOURCE_IMAGE_BYTES) {
    throw new Error(
      `file is ${formatMegabytes(fileStat.size)}, exceeding the ${formatMegabytes(MAX_SOURCE_IMAGE_BYTES)} source limit`,
    );
  }

  const input = await readFile(absPath);
  const sharp = await getSharp();

  let metadata: Metadata;
  try {
    metadata = await sharp(input, {
      failOn: "error",
      limitInputPixels: MAX_INPUT_PIXELS,
    }).metadata();
  } catch (error) {
    throw new Error(
      `could not decode image (unsupported or corrupt format): ${errorMessage(error)}`,
    );
  }

  if (!metadata.format) {
    throw new Error("file is not a recognized image");
  }

  const { width: sourceWidth, height: sourceHeight } = orientedDimensions(metadata);
  if (sourceWidth <= 0 || sourceHeight <= 0) {
    throw new Error("image has no usable dimensions");
  }

  const hasAlpha = metadata.hasAlpha === true;
  const mediaType = hasAlpha ? ("image/png" as const) : ("image/jpeg" as const);
  const firstFrameOnly = (metadata.pages ?? 1) > 1;

  let { width, height } = fitDimensions(sourceWidth, sourceHeight, maxDimension);

  for (let step = 0; step <= MAX_SHRINK_STEPS; step++) {
    // PNG has no quality knob; opaque JPEG candidates trade quality for bytes.
    const qualities: ReadonlyArray<number | null> = hasAlpha ? [null] : JPEG_QUALITIES;

    for (const quality of qualities) {
      const pipeline = sharp(input, {
        failOn: "error",
        limitInputPixels: MAX_INPUT_PIXELS,
      })
        .rotate()
        .resize({ width, height, fit: "inside", withoutEnlargement: true });

      const encoded =
        quality === null
          ? await pipeline
              .png({ compressionLevel: 9, adaptiveFiltering: true })
              .toBuffer({ resolveWithObject: true })
          : await pipeline.jpeg({ quality, mozjpeg: true }).toBuffer({ resolveWithObject: true });

      if (base64Length(encoded.data) <= maxBase64Bytes) {
        return {
          buffer: encoded.data,
          mediaType,
          width: encoded.info.width,
          height: encoded.info.height,
          sourceWidth,
          sourceHeight,
          resized: encoded.info.width !== sourceWidth || encoded.info.height !== sourceHeight,
          firstFrameOnly,
        };
      }
    }

    if (width <= 64 && height <= 64) break;
    width = Math.max(1, Math.round(width * SHRINK_FACTOR));
    height = Math.max(1, Math.round(height * SHRINK_FACTOR));
  }

  throw new Error(
    `could not fit image within ${formatMegabytes(maxBase64Bytes)} even after resizing`,
  );
}

/**
 * Read, normalize and encode a batch of images. One unreadable image must not
 * discard the others, so failures are collected separately and the batch shares
 * a single total byte budget. 尺寸上限按本批张数决定：一次读得越多，单张越小。
 */
export async function loadImagesForModel(
  images: ImageInput[],
  cwd: string,
  maxTotalBase64Bytes: number = MAX_TOTAL_BASE64_BYTES,
): Promise<LoadedImages> {
  const content: Array<TextPart | FilePart> = [];
  const loaded: LoadedImage[] = [];
  const failures: string[] = [];
  let usedBase64Bytes = 0;
  const maxDimension = batchMaxDimension(images.length);

  for (const image of images) {
    try {
      const remaining = maxTotalBase64Bytes - usedBase64Bytes;
      if (remaining <= 0) {
        failures.push(`${image.name} (${image.path}): skipped, image budget exhausted`);
        continue;
      }

      const absPath = resolve(cwd, image.path);
      const prepared = await prepareImageForModel(
        absPath,
        Math.min(MAX_IMAGE_BASE64_BYTES, remaining),
        maxDimension,
      );
      const encodedBytes = base64Length(prepared.buffer);
      usedBase64Bytes += encodedBytes;

      // 图片前插入一行 name 与尺寸标签，让模型能区分并引用具体图片。
      // 缩小过的图要给出换算系数：模型在缩小后的图上读坐标，换成原图坐标要乘它。
      const scale = coordinateScale(prepared);
      const sizeNote = `${prepared.width}×${prepared.height} px, ${formatMegabytes(prepared.buffer.length)}`;
      const resizeNote = prepared.resized
        ? ` (resized from ${prepared.sourceWidth}×${prepared.sourceHeight}; multiply x and y by ${scale} to get coordinates on the original)`
        : "";
      const frameNote = prepared.firstFrameOnly ? ", first frame only" : "";
      content.push({
        type: "text",
        text: `Image "${image.name}": ${sizeNote}${resizeNote}${frameNote}`,
      });
      content.push({
        type: "file",
        data: prepared.buffer,
        mediaType: prepared.mediaType,
      });
      loaded.push({
        name: image.name,
        width: prepared.width,
        height: prepared.height,
        sourceWidth: prepared.sourceWidth,
        sourceHeight: prepared.sourceHeight,
        scale,
        bytes: prepared.buffer.length,
        base64Bytes: encodedBytes,
        resized: prepared.resized,
      });
    } catch (error) {
      failures.push(`${image.name} (${image.path}): ${errorMessage(error)}`);
    }
  }

  return { content, loaded, failures, usedBase64Bytes };
}

// ---------------------------------------------------------------------------
// Vision capability probe
// ---------------------------------------------------------------------------

/**
 * 探测结果只缓存 3 小时：服务商随时可能给同名模型补上视觉能力（也可能下线），
 * 过期后重新探测，避免把一次判断永久钉死。
 */
const VISION_PROBE_TTL_MS = 3 * 60 * 60 * 1000;

/**
 * 探测图：2×2 纯色网格。四种颜色刻意不按「红绿蓝黄」的阅读顺序排列，
 * 这样只有真的看到图才能按「左上/右上/左下/右下」答对——按常识把四个常见颜色
 * 挨个猜一遍顺序必然对不上。用几何色块而不是文字，避免依赖运行环境里有没有字体。
 */
const PROBE_CELLS = [
  { hex: "#0044ff", words: ["blue", "蓝"] }, // 左上
  { hex: "#ffdd00", words: ["yellow", "黄"] }, // 右上
  { hex: "#ff0000", words: ["red", "红"] }, // 左下
  { hex: "#00b400", words: ["green", "绿"] }, // 右下
] as const;

const PROBE_PROMPT =
  "The attached image is a 2x2 grid of solid colors. Reply with only the color of each cell in this exact order: top-left, top-right, bottom-left, bottom-right. One word per cell, comma separated. If you cannot see an image at all, reply with exactly: NO IMAGE";

type ModelInstance = Exclude<LanguageModel, string>;

type VisionVerdict = { supportsVision: boolean; checkedAt: number };

/** 按 `provider:modelId` 缓存结论，跨会话 / 跨轮次共享。 */
const visionVerdictCache = new Map<string, VisionVerdict>();
/** 同一模型的探测并发去重，避免一轮里多次 ImageRead 触发多次探测。 */
const visionProbeInFlight = new Map<string, Promise<boolean | null>>();

let probeImagePromise: Promise<Buffer> | null = null;

function buildProbeImage(): Promise<Buffer> {
  if (!probeImagePromise) {
    probeImagePromise = (async () => {
      const sharp = await getSharp();
      const cell = 64;
      const rects = PROBE_CELLS.map((item, index) => {
        const x = (index % 2) * cell;
        const y = Math.floor(index / 2) * cell;
        return `<rect x="${x}" y="${y}" width="${cell}" height="${cell}" fill="${item.hex}"/>`;
      }).join("");
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${cell * 2}" height="${cell * 2}">${rects}</svg>`;
      return sharp(Buffer.from(svg)).png().toBuffer();
    })().catch((error) => {
      probeImagePromise = null;
      throw error;
    });
  }
  return probeImagePromise;
}

function wordIndex(haystack: string, word: string): number {
  // 英文加词边界，避免 "red" 命中 "hundred" 这类误判。
  if (/^[a-z]+$/.test(word)) {
    const match = new RegExp(`\\b${word}\\b`).exec(haystack);
    return match ? match.index : -1;
  }
  return haystack.indexOf(word);
}

/**
 * 回答是否按「左上/右上/左下/右下」的顺序说出了四种颜色。
 * 顺序也对上才算真看见，否则可能只是把四个常见颜色猜了一遍。
 */
function describesProbeImage(text: string): boolean {
  const lower = text.toLowerCase();
  if (lower.includes("no image")) return false;

  let lastIndex = -1;
  for (const cell of PROBE_CELLS) {
    let index = -1;
    for (const word of cell.words) {
      const found = wordIndex(lower, word);
      if (found !== -1 && (index === -1 || found < index)) index = found;
    }
    if (index === -1 || index <= lastIndex) return false;
    lastIndex = index;
  }
  return true;
}

/**
 * 探测失败（网络、鉴权、用户取消等）返回 null —— 此时无法判断能力，
 * 调用方按「支持」处理以保持原有行为，且不写缓存。
 */
async function probeVisionSupport(
  model: ModelInstance,
  signal?: AbortSignal,
): Promise<boolean | null> {
  try {
    const image = await buildProbeImage();
    const result = await generateText({
      model,
      maxRetries: 0,
      temperature: 0,
      // 不能用很小的上限：推理型模型会先把预算花在 reasoning token 上，
      // 32 token 会直接得到空文本，把能看图的模型误判成看不见。
      maxOutputTokens: 512,
      abortSignal: signal,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: PROBE_PROMPT },
            { type: "file", data: image, mediaType: "image/png" },
          ],
        },
      ],
      providerOptions: {
        openaiCompatible: {
          thinking: { type: "disabled" },
          enable_thinking: false,
        },
      },
    });
    // 空回答不算「看不见」的证据：可能是推理模型把预算烧在了 reasoning 上，
    // 或服务端返回了空 delta。这种情况按「无法判断」处理，不写缓存。
    if (!result.text.trim()) return null;

    return describesProbeImage(result.text);
  } catch {
    return null;
  }
}

/**
 * 当前模型是否真的能看图。命中 3 小时缓存直接返回，否则发一次极小的探测请求。
 * 探测失败时按「支持」处理（不写缓存），避免因为一次网络抖动就把工具锁死。
 */
export async function modelSupportsVision(
  model: ModelInstance,
  signal?: AbortSignal,
): Promise<boolean> {
  const key = `${model.provider}:${model.modelId}`;

  const cached = visionVerdictCache.get(key);
  if (cached && Date.now() - cached.checkedAt < VISION_PROBE_TTL_MS) {
    return cached.supportsVision;
  }

  const inFlight = visionProbeInFlight.get(key);
  if (inFlight) {
    const verdict = await inFlight;
    return verdict ?? true;
  }

  const probe = probeVisionSupport(model, signal)
    .then((verdict) => {
      if (verdict !== null) {
        visionVerdictCache.set(key, { supportsVision: verdict, checkedAt: Date.now() });
      }
      return verdict;
    })
    .finally(() => {
      visionProbeInFlight.delete(key);
    });

  visionProbeInFlight.set(key, probe);
  const verdict = await probe;
  return verdict ?? true;
}

/**
 * What a step says about images that MCP tools returned. They are attached to that one step
 * only, so the model is told how to get them back.
 */
export function mcpImagesNotice(imageReadTool: string): string {
  return `Images returned by MCP tools are attached below. They are visible for this step only; if a later step needs one again, call ${imageReadTool} with its saved path.`;
}

/**
 * Loads the images MCP tools returned (already saved as files) so they can be attached to the
 * next step: a model without vision gets nothing and keeps only the saved paths, and what the
 * budget or the per-call limit leaves out is left out silently, the saved path still being in
 * the tool result. Returns null when nothing can be attached.
 */
export async function loadMcpImagesForStep(
  images: ImageInput[],
  options: {
    cwd: string;
    model: ModelInstance;
    signal?: AbortSignal;
    maxTotalBase64Bytes: number;
  },
): Promise<LoadedImages | null> {
  if (images.length === 0 || options.maxTotalBase64Bytes <= 0) return null;
  if (!(await modelSupportsVision(options.model, options.signal))) return null;
  // The newest images matter most: a loop of screenshots wants the last one.
  const batch = images.slice(-MAX_IMAGES_PER_CALL);
  const result = await loadImagesForModel(batch, options.cwd, options.maxTotalBase64Bytes);
  return result.loaded.length > 0 ? result : null;
}

// ---------------------------------------------------------------------------
// Shared schema
// ---------------------------------------------------------------------------

/** Most images one call may carry. */
export const MAX_IMAGES_PER_CALL = 10;

export const imagesSchema = z
  .array(
    z.object({
      name: z
        .string()
        .describe(
          "Short label identifying this image (e.g. 'login page' or 'before'). It is sent to the model as the image's caption and also shown in the UI.",
        ),
      path: z.string().describe("Absolute or project-relative path to the image file."),
    }),
  )
  .min(1)
  .max(MAX_IMAGES_PER_CALL)
  .describe(`Images to read together, in order. Min 1, max ${MAX_IMAGES_PER_CALL}.`);

function wholeMegabytes(bytes: number): string {
  return `${bytes / (1024 * 1024)} MB`;
}

// Built from the limits above, so the text the model reads cannot drift from what the code does.
export const NORMALIZATION_NOTE = `Images are decoded and normalized before they are sent: the longest side is capped at ${MAX_IMAGE_DIMENSION} px for a single image and shrinks automatically when a call carries several images (each image is downscaled so a large batch does not blow up the context), each image is re-encoded to fit ${wholeMegabytes(MAX_IMAGE_BASE64_BYTES)} (${wholeMegabytes(MAX_TOTAL_BASE64_BYTES)} per call in total), EXIF metadata is stripped, and the first frame of an animated image is used. A downscaled image is captioned with its scale: positions you read on it (for example for clicks) must be multiplied by that factor to get positions on the original. Non-image files and images above the ${wholeMegabytes(MAX_SOURCE_IMAGE_BYTES)} source limit are rejected with an error naming the file.`;

export const BATCH_GUIDANCE = `Read 1–4 images per call when they answer the same question; add more only when the images genuinely need to be compared. Each extra image costs tokens, so prefer a few focused reads over dumping many files at once (${MAX_IMAGES_PER_CALL} per call is a hard limit).`;
