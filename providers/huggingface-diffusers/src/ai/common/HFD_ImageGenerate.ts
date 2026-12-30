/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  AiProviderRunFn,
  ImageGenerateTaskInput,
  ImageGenerateTaskOutput,
} from "@workglow/ai";
import { modelIdForError } from "@workglow/ai/provider-utils";
import { buildHfdCallOptions, validateHfdImageInput } from "./HFD_ImageArgs";
import { firstHfdImage, hfdImageToImageValue } from "./HFD_ImageIO";
import type { HfDiffusersModelConfig } from "./HFD_ModelSchema";
import { resolveHfdProfile } from "./HFD_ModelProfiles";
import { hfdModelPath, withHfdPipeline } from "./HFD_Pipeline";
import { loadHfdSdk } from "./HFD_Sdk";

/**
 * Text to image. Loads the pipeline on first use and keeps it resident for the next call;
 * emits the image as one `snapshot`, then `finish`.
 */
export const HFD_ImageGenerate: AiProviderRunFn<
  ImageGenerateTaskInput,
  ImageGenerateTaskOutput,
  HfDiffusersModelConfig
> = async (input, model, signal, emit) => {
  signal.throwIfAborted();
  const modelPath = hfdModelPath(model);
  const modelId = modelIdForError(model, modelPath);
  validateHfdImageInput("ImageGenerateTask", input, modelId, modelPath);
  const { profile } = resolveHfdProfile(modelPath);
  const sdk = await loadHfdSdk();

  const raw = await withHfdPipeline(model, emit, signal, async (pipeline) => {
    const result = await pipeline(buildHfdCallOptions(input, profile, sdk, emit, signal));
    return firstHfdImage(result, modelId);
  });
  const image = await hfdImageToImageValue(raw);
  emit({ type: "snapshot", data: { image } });
  emit({ type: "finish", data: {} as ImageGenerateTaskOutput });
};
