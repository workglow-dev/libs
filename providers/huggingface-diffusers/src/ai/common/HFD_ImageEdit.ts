/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { AiProviderRunFn, ImageEditTaskInput, ImageEditTaskOutput } from "@workglow/ai";
import { modelIdForError } from "@workglow/ai/provider-utils";
import { buildHfdCallOptions, validateHfdImageInput } from "./HFD_ImageArgs";
import { firstHfdImage, hfdImageToImageValue, imageValueToHfdImage } from "./HFD_ImageIO";
import type { HfDiffusersModelConfig } from "./HFD_ModelSchema";
import { resolveHfdProfile } from "./HFD_ModelProfiles";
import { hfdModelPath, withHfdPipeline } from "./HFD_Pipeline";
import { loadHfdSdk } from "./HFD_Sdk";

/**
 * Image to image. Qwen-Image takes the input and any `additionalImages` as condition
 * pictures, which the prompt refers to as "Picture 1", "Picture 2" and so on; Kandinsky
 * ImageSR enhances or upscales the one input and reads no prompt.
 */
export const HFD_ImageEdit: AiProviderRunFn<
  ImageEditTaskInput,
  ImageEditTaskOutput,
  HfDiffusersModelConfig
> = async (input, model, signal, emit) => {
  signal.throwIfAborted();
  const modelPath = hfdModelPath(model);
  const modelId = modelIdForError(model, modelPath);
  validateHfdImageInput("ImageEditTask", input, modelId, modelPath);
  const { profile } = resolveHfdProfile(modelPath);
  const sdk = await loadHfdSdk();

  const images = await Promise.all(
    [input.image, ...(input.additionalImages ?? [])].map((image) => imageValueToHfdImage(image))
  );
  signal.throwIfAborted();

  const raw = await withHfdPipeline(model, emit, signal, async (pipeline) => {
    const options = buildHfdCallOptions(input, profile, sdk, emit, signal);
    options["image"] = images.length === 1 ? images[0] : images;
    return firstHfdImage(await pipeline(options), modelId);
  });
  const image = await hfdImageToImageValue(raw);
  emit({ type: "snapshot", data: { image } });
  emit({ type: "finish", data: {} as ImageEditTaskOutput });
};
