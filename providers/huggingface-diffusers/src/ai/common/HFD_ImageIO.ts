/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { ImageGenerationProviderError } from "@workglow/ai";
import type { ImageValue } from "@workglow/util/media";
import {
  decodeBufferToRaw,
  imageValueFromBitmap,
  imageValueFromBuffer,
  isBrowserImageValue,
  isNodeImageValue,
  normalizeToImageValue,
} from "@workglow/util/media";
import type { IHfdImageLike, IHfdRawImage } from "./HFD_Sdk";

async function bitmapToImageLike(
  bitmap: ImageBitmap,
  width: number,
  height: number
): Promise<IHfdImageLike> {
  if (typeof OffscreenCanvas === "undefined") {
    throw new Error("Hugging Face Diffusers: reading an ImageBitmap needs OffscreenCanvas");
  }
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Hugging Face Diffusers: no 2D context to read the image with");
  ctx.drawImage(bitmap, 0, 0, width, height);
  const { data } = ctx.getImageData(0, 0, width, height);
  return { data, width, height, channels: 4 };
}

/** The RGBA pixels of an input image, in the shape the SDK takes as `image`. */
export async function imageValueToHfdImage(image: unknown): Promise<IHfdImageLike> {
  const value = await normalizeToImageValue(image);
  if (value && isBrowserImageValue(value)) {
    return bitmapToImageLike(value.bitmap, value.width, value.height);
  }
  if (value && isNodeImageValue(value)) {
    if (value.format === "raw-rgba") {
      const { buffer } = value;
      const data = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
      return { data, width: value.width, height: value.height, channels: 4 };
    }
    const raw = await decodeBufferToRaw(value.buffer, { ensureAlpha: true });
    const data = new Uint8Array(raw.data.buffer, raw.data.byteOffset, raw.data.byteLength);
    return { data, width: raw.width, height: raw.height, channels: 4 };
  }
  throw new Error("Hugging Face Diffusers: unsupported input image");
}

/**
 * The first image of a pipeline's result. Standard pipelines answer `{ images }`, modular ones
 * asked for `output: "images"` answer the array itself.
 */
export function firstHfdImage(result: unknown, modelId: string): IHfdRawImage {
  const images = Array.isArray(result)
    ? result
    : (result as { images?: unknown } | null | undefined)?.images;
  const first = Array.isArray(images) ? (images[0] as IHfdRawImage | undefined) : undefined;
  if (!first || typeof first.width !== "number" || !first.data) {
    throw new ImageGenerationProviderError(modelId, "the pipeline returned no image");
  }
  return first;
}

/**
 * Wraps the SDK's pixels as an {@link ImageValue}: a bitmap where the platform can make one,
 * raw RGBA bytes on Node and Bun. The pixels are copied, since the SDK may reuse its buffer.
 */
export async function hfdImageToImageValue(raw: IHfdRawImage): Promise<ImageValue> {
  const rgba = raw.channels === 4 ? raw : raw.rgba();
  const { width, height } = rgba;
  if (typeof createImageBitmap === "function" && typeof ImageData === "function") {
    const pixels = new ImageData(new Uint8ClampedArray(rgba.data), width, height);
    const bitmap = await createImageBitmap(pixels);
    return imageValueFromBitmap(bitmap, width, height);
  }
  return imageValueFromBuffer(Buffer.from(rgba.data), "raw-rgba", width, height);
}
