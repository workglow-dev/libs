/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { AiEmit } from "@workglow/ai";
import { ProviderUnsupportedFeatureError } from "@workglow/ai";
import type { HfdModelProfile } from "./HFD_ModelProfiles";
import { resolveHfdProfile } from "./HFD_ModelProfiles";
import type { HfdCallProgress, IHfdSdk } from "./HFD_Sdk";

export type HfdAspectRatio = "1:1" | "16:9" | "9:16" | "4:3" | "3:4";

/** About a megapixel at each ratio, in multiples of 64: every family's size rule accepts these. */
const DIMS: Readonly<Record<HfdAspectRatio, { readonly width: number; readonly height: number }>> =
  {
    "1:1": { width: 1024, height: 1024 },
    "16:9": { width: 1344, height: 768 },
    "9:16": { width: 768, height: 1344 },
    "4:3": { width: 1152, height: 896 },
    "3:4": { width: 896, height: 1152 },
  };

/** Keys the run-fn sets itself, which `providerOptions` may not override. */
const RESERVED = new Set([
  "prompt",
  "image",
  "generator",
  "signal",
  "progress_callback",
  "callback_on_step_end",
  "callback_on_step_end_tensor_inputs",
  "latents",
  "output_type",
  "output",
]);

export interface IHfdImageInput {
  readonly prompt?: string | undefined;
  readonly aspectRatio?: HfdAspectRatio | undefined;
  readonly seed?: number | undefined;
  readonly negativePrompt?: string | undefined;
  readonly providerOptions?: Readonly<Record<string, unknown>> | undefined;
  readonly mask?: unknown;
  readonly additionalImages?: readonly unknown[] | undefined;
}

/**
 * Refuses what the checkpoint's pipeline cannot honor, before a load or after: the provider
 * validator runs it on the main thread and the run-fn again, for hosts that skip validation.
 */
export function validateHfdImageInput(
  taskType: string,
  input: IHfdImageInput,
  modelId: string,
  modelPath: string
): void {
  const { profile } = resolveHfdProfile(modelPath);
  const editing = taskType === "ImageEditTask";
  if (input.negativePrompt && !profile.negativePrompt) {
    throw new ProviderUnsupportedFeatureError(
      "negativePrompt",
      modelId,
      `${profile.pipeline || "this pipeline"} has no negative prompt`
    );
  }
  if (input.seed !== undefined && !(Number.isSafeInteger(input.seed) && input.seed >= 0)) {
    throw new ProviderUnsupportedFeatureError("seed", modelId, "must be a non-negative integer");
  }
  if (editing && input.mask !== undefined && input.mask !== null) {
    throw new ProviderUnsupportedFeatureError(
      "mask",
      modelId,
      "Diffusers.js pipelines take no inpainting mask"
    );
  }
  if (profile.kind === "upscale") {
    if (input.aspectRatio) {
      throw new ProviderUnsupportedFeatureError(
        "aspectRatio",
        modelId,
        "an upscaler's output size follows its input; set providerOptions.upscale_factor instead"
      );
    }
    if (editing && (input.additionalImages?.length ?? 0) > 0) {
      throw new ProviderUnsupportedFeatureError(
        "additionalImages",
        modelId,
        "an upscaler enhances one image per call"
      );
    }
  }
}

/** Translates the SDK's stage callback into phase events: one per stage, then per step. */
export function hfdCallProgress(emit: AiEmit<any>): HfdCallProgress {
  return (stage, step, total) => {
    if (stage === "denoise" && typeof step === "number" && typeof total === "number" && total > 0) {
      emit({
        type: "phase",
        message: `Denoising step ${step} of ${total}`,
        progress: Math.round((step / total) * 100),
      });
      return;
    }
    emit({ type: "phase", message: stageLabel(stage), progress: undefined });
  };
}

function stageLabel(stage: string): string {
  switch (stage) {
    case "text_encoder":
    case "condition_encoder":
      return "Encoding prompt";
    case "vae_encoder":
    case "vision_encoder":
      return "Encoding image";
    case "vae":
      return "Decoding image";
    default:
      return "Denoising";
  }
}

/** The call options every image call shares; the run-fn adds `image` for an edit. */
export function buildHfdCallOptions(
  input: IHfdImageInput,
  profile: HfdModelProfile,
  sdk: IHfdSdk,
  emit: AiEmit<any>,
  signal: AbortSignal
): Record<string, unknown> {
  const options: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input.providerOptions ?? {})) {
    if (!RESERVED.has(key)) options[key] = value;
  }
  if (profile.kind !== "upscale") options["prompt"] = input.prompt ?? "";
  if (input.negativePrompt && profile.negativePrompt) {
    options["negative_prompt"] = input.negativePrompt;
  }
  if (input.aspectRatio && profile.kind !== "upscale") {
    const { width, height } = DIMS[input.aspectRatio];
    options["width"] = width;
    options["height"] = height;
  }
  if (input.seed !== undefined) {
    options["generator"] = new sdk.Generator().manual_seed(input.seed);
  }
  if (profile.loader === "modular") options["output"] = "images";
  options["progress_callback"] = hfdCallProgress(emit);
  options["signal"] = signal;
  return options;
}
