/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { AiProviderRunFn, ModelInfoTaskInput, ModelInfoTaskOutput } from "@workglow/ai";
import { getHfdDiskCache } from "./HFD_DiskCache";
import type { HfDiffusersModelConfig } from "./HFD_ModelSchema";
import {
  hfdDiskKey,
  hfdLoadSpec,
  hfdModelPath,
  isHfdPipelineLoaded,
  isHfdPipelineLoading,
} from "./HFD_Pipeline";
import { loadHfdSdk } from "./HFD_Sdk";
import { hfdCachedFiles, hfdModelRepos } from "./HFD_WeightCache";

/**
 * Reports residency from the pipeline cache and cache state from where the weights are kept,
 * without touching the network or the GPU. On disk a model is cached once a load of it has
 * finished and its files are still there. The SDK's own store keeps no such record: there a file
 * counts once the store holds its header and some of its weights, so a partial download shows as
 * cached and simply resumes on the next load.
 */
export const HFD_ModelInfo: AiProviderRunFn<
  ModelInfoTaskInput,
  ModelInfoTaskOutput,
  HfDiffusersModelConfig
> = async (input, model, signal, emit) => {
  signal.throwIfAborted();
  const modelPath = hfdModelPath(model);
  const sdk = await loadHfdSdk().catch(() => undefined);
  const repos = hfdModelRepos(sdk, modelPath);
  const disk = await getHfdDiskCache();
  const files = await (disk ? disk.files(repos) : hfdCachedFiles(repos)).catch(() => []);
  const weighted = files.filter((f) => f.size !== undefined);
  const is_cached = disk
    ? await disk.isComplete(hfdDiskKey(hfdLoadSpec(model))).catch(() => false)
    : weighted.length > 0 && weighted.every((f) => f.cachedBytes > 0);

  const file_sizes: Record<string, number> = {};
  for (const file of weighted) file_sizes[file.url] = file.size!;

  const gguf = sdk?.SUPPORTED_MODELS[modelPath]?.gguf;
  const quantizations = Array.isArray(gguf)
    ? gguf.filter((f): f is string => typeof f === "string")
    : undefined;

  emit({
    type: "finish",
    data: {
      model: input.model,
      is_local: true,
      is_remote: false,
      supports_browser: true,
      supports_node: true,
      is_cached,
      is_loaded: isHfdPipelineLoaded(model),
      is_downloading: isHfdPipelineLoading(model),
      file_sizes: weighted.length > 0 ? file_sizes : null,
      ...(quantizations && quantizations.length > 0 ? { quantizations } : {}),
    },
  });
};
