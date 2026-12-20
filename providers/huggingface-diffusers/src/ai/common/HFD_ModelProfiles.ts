/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ModelProfileResolver } from "@workglow/ai/worker";
import { makeModelProfileResolver } from "@workglow/ai/worker";

/**
 * What a checkpoint produces. `upscale` takes an image and returns it enhanced (Kandinsky
 * ImageSR); `video` and `audio` load and cache like the rest but no task here drives them yet.
 */
export type HfdModelKind = "image" | "upscale" | "video" | "audio" | "unknown";

/**
 * Which factory loads it. FLUX.3 Klein and Kandinsky ImageSR exist only as modular pipelines;
 * every other family loads through `DiffusionPipeline`.
 */
export type HfdLoader = "diffusion" | "modular";

/** How a family takes classifier-free guidance, where it takes any. */
export type HfdGuidance = "guidance_scale" | "true_cfg_scale" | "none";

export interface HfdModelProfile {
  readonly kind: HfdModelKind;
  /** Pipeline class the SDK resolves the checkpoint to. */
  readonly pipeline: string;
  readonly loader: HfdLoader;
  /** The SDK's step count for the checkpoint; `undefined` leaves it to the pipeline. */
  readonly defaultSteps: number | undefined;
  /** Approximate download size in bytes; `undefined` where unpublished. */
  readonly sizeBytes: number | undefined;
  readonly license: string;
  readonly commercialUse: boolean;
  /** Needs a Hub token from an account that accepted the model's terms. */
  readonly gated: boolean;
  readonly negativePrompt: boolean;
  readonly guidance: HfdGuidance;
  /** Takes condition images to edit or compose from (`image` on the call). */
  readonly editing: boolean;
}

const BONSAI: HfdModelProfile = {
  kind: "image",
  pipeline: "Flux2KleinPipeline",
  loader: "diffusion",
  defaultSteps: 4,
  sizeBytes: 3_900_000_000,
  license: "apache-2.0",
  commercialUse: true,
  gated: false,
  negativePrompt: false,
  guidance: "none",
  editing: false,
};

const QWEN_TURBO: HfdModelProfile = {
  kind: "image",
  pipeline: "QwenImage21Pipeline",
  loader: "diffusion",
  defaultSteps: 8,
  sizeBytes: undefined,
  license: "qwen-research",
  commercialUse: false,
  gated: false,
  negativePrompt: true,
  guidance: "true_cfg_scale",
  editing: true,
};

const QWEN: HfdModelProfile = { ...QWEN_TURBO, defaultSteps: 40 };

const FLUX3: HfdModelProfile = {
  kind: "image",
  pipeline: "Flux3DistilledModularPipeline",
  loader: "modular",
  defaultSteps: 16,
  sizeBytes: undefined,
  license: "flux-kommunity",
  commercialUse: false,
  gated: false,
  negativePrompt: false,
  guidance: "none",
  editing: false,
};

const KANDINSKY_SR: HfdModelProfile = {
  kind: "upscale",
  pipeline: "KandinskyImageSRModularPipeline",
  loader: "modular",
  defaultSteps: undefined,
  sizeBytes: 4_400_000_000,
  license: "mit",
  commercialUse: true,
  gated: false,
  negativePrompt: false,
  guidance: "none",
  editing: true,
};

const DREAMLITE: HfdModelProfile = {
  kind: "image",
  pipeline: "DreamLiteMobilePipeline",
  loader: "diffusion",
  defaultSteps: 4,
  sizeBytes: 3_600_000_000,
  license: "cc-by-nc-4.0",
  commercialUse: false,
  gated: false,
  negativePrompt: false,
  guidance: "none",
  editing: false,
};

const IDEOGRAM: HfdModelProfile = {
  kind: "image",
  pipeline: "Ideogram46Pipeline",
  loader: "diffusion",
  defaultSteps: 12,
  sizeBytes: 9_700_000_000,
  license: "non-commercial",
  commercialUse: false,
  gated: true,
  negativePrompt: true,
  guidance: "guidance_scale",
  editing: false,
};

const WAN: HfdModelProfile = {
  kind: "video",
  pipeline: "WanPipeline",
  loader: "diffusion",
  defaultSteps: 50,
  sizeBytes: 6_700_000_000,
  license: "apache-2.0",
  commercialUse: true,
  gated: false,
  negativePrompt: true,
  guidance: "guidance_scale",
  editing: false,
};

const ACE_STEP: HfdModelProfile = {
  kind: "audio",
  pipeline: "AceStepPipeline",
  loader: "diffusion",
  defaultSteps: 8,
  sizeBytes: 10_800_000_000,
  license: "mit",
  commercialUse: true,
  gated: false,
  negativePrompt: false,
  guidance: "none",
  editing: false,
};

const UNKNOWN: HfdModelProfile = {
  kind: "unknown",
  pipeline: "",
  loader: "diffusion",
  defaultSteps: undefined,
  sizeBytes: undefined,
  license: "",
  commercialUse: false,
  gated: false,
  negativePrompt: false,
  guidance: "none",
  editing: false,
};

/** One row per pipeline checkpoint in the SDK's `SUPPORTED_MODELS`, keyed by lower-cased repo id. */
export const HFD_MODEL_PROFILES: Readonly<Record<string, HfdModelProfile>> = {
  "prism-ml/bonsai-image-binary-4b-mlx-1bit": BONSAI,
  "prism-ml/bonsai-image-ternary-4b-mlx-2bit": BONSAI,
  "qwen/qwen-image-2.1-turbo": QWEN_TURBO,
  "qwen/qwen-image-2.1": QWEN,
  "unsloth/qwen-image-2.1-turbo-gguf": { ...QWEN_TURBO, sizeBytes: 9_300_000_000 },
  "unsloth/qwen-image-2.1-gguf": QWEN,
  "unsloth/flux-3-image-klein-gguf": { ...FLUX3, sizeBytes: 13_100_000_000 },
  "unsloth/flux-3-image-klein": FLUX3,
  "black-forest-labs/flux-3-image-klein": { ...FLUX3, gated: true },
  "kandinskylab/kandinsky-imagesr-2.0-diffusers": KANDINSKY_SR,
  "kandinskylab/kandinsky-imagesr-2.0-gguf": KANDINSKY_SR,
  "carlofkl/dreamlite-mobile": DREAMLITE,
  "ideogram-ai/ideogram-4.6-dev-nf4": IDEOGRAM,
  "wan-ai/wan2.1-t2v-1.3b-diffusers": WAN,
  "ace-music/acestep-v15-xl-turbo-diffusers": ACE_STEP,
};

/** Reduces a Hub URL or repo id to the lower-cased `owner/name` rows are keyed by. */
export function normalizeHfdModelId(id: string): string {
  let out = id.trim();
  const hub = /^https?:\/\/(?:www\.)?huggingface\.co\//i.exec(out);
  if (hub) out = out.slice(hub[0].length);
  const parts = out.split("/").filter((p) => p.length > 0);
  return parts.slice(0, 2).join("/").toLowerCase();
}

export const resolveHfdProfile: ModelProfileResolver<HfdModelProfile> =
  makeModelProfileResolver<HfdModelProfile>({
    models: HFD_MODEL_PROFILES,
    families: [
      { when: /bonsai-image/, profile: BONSAI },
      { when: /qwen-image-2\.1-turbo/, profile: QWEN_TURBO },
      { when: /qwen-image-2\.1/, profile: QWEN },
      { when: /flux-3-image-klein/, profile: FLUX3 },
      { when: /kandinsky-imagesr/, profile: KANDINSKY_SR },
      { when: /dreamlite/, profile: DREAMLITE },
      { when: /ideogram-4\.6/, profile: IDEOGRAM },
      { when: /wan2\.1-t2v/, profile: WAN },
      { when: /acestep/, profile: ACE_STEP },
    ],
    normalize: normalizeHfdModelId,
    fallback: UNKNOWN,
  });
