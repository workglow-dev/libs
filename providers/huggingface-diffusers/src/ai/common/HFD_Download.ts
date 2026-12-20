/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  AiProviderRunFn,
  ModelDownloadTaskRunInput,
  ModelDownloadTaskRunOutput,
} from "@workglow/ai";
import type { HfDiffusersModelConfig } from "./HFD_ModelSchema";
import { loadHfdPipeline } from "./HFD_Pipeline";

/**
 * Loads the pipeline, which streams its weights into the SDK's cache, and leaves it resident:
 * the SDK has no download that stops short of the GPU, so a warm model is the useful outcome.
 */
export const HFD_Download: AiProviderRunFn<
  ModelDownloadTaskRunInput,
  ModelDownloadTaskRunOutput,
  HfDiffusersModelConfig
> = async (input, model, signal, emit) => {
  await loadHfdPipeline(model, emit, signal);
  emit({ type: "finish", data: { model: input.model } });
};
