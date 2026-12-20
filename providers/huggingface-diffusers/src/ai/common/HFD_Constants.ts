/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

export const HF_DIFFUSERS = "HF_DIFFUSERS";

export const HF_DIFFUSERS_DISPLAY_NAME = "Hugging Face Diffusers (WebGPU)";

/** Origin every checkpoint file is read from. */
export const HF_DIFFUSERS_HUB_ORIGIN = "https://huggingface.co";

/**
 * IndexedDB databases Diffusers.js keeps streamed weight ranges in: the one its pipelines name,
 * and the safetensors and GGUF readers' defaults. Not public API: download-remove reaches into
 * them because the SDK offers no eviction. Each holds a `chunks` store keyed `[url, start, end]`
 * and a `meta` store keyed by url, both out-of-line, at schema version 2.
 */
export const HF_DIFFUSERS_WEIGHT_CACHE_DBS = [
  "bonsai-image-v1",
  "safetensors-cache-v1",
  "gguf-cache-v1",
] as const;

export const HF_DIFFUSERS_WEIGHT_CACHE_VERSION = 2;

/** Pipelines kept resident at once. One diffusion pipeline is several GB of GPU memory. */
export const HF_DIFFUSERS_DEFAULT_MAX_PIPELINES = 1;
