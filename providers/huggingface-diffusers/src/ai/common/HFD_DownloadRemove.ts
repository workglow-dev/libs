/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  AiProviderRunFn,
  ModelDownloadRemoveTaskRunInput,
  ModelDownloadRemoveTaskRunOutput,
} from "@workglow/ai";
import { getHfdDiskCache } from "./HFD_DiskCache";
import type { HfDiffusersModelConfig } from "./HFD_ModelSchema";
import { hfdModelPath, unloadHfdPipelines } from "./HFD_Pipeline";
import { loadHfdSdk } from "./HFD_Sdk";
import { hfdModelRepos, removeHfdWeights } from "./HFD_WeightCache";

/**
 * Unloads the repo's pipelines, then deletes the cached weights of every repo loading it reads.
 * A GGUF repo shares its base repo's text encoder and VAE, so removing one evicts those for
 * the base checkpoint too; they are fetched again by whichever loads next.
 */
export const HFD_DownloadRemove: AiProviderRunFn<
  ModelDownloadRemoveTaskRunInput,
  ModelDownloadRemoveTaskRunOutput,
  HfDiffusersModelConfig
> = async (input, model, signal, emit) => {
  signal.throwIfAborted();
  const modelPath = hfdModelPath(model);
  emit({ type: "phase", message: "Unloading model", progress: undefined });
  await unloadHfdPipelines(modelPath);
  const sdk = await loadHfdSdk().catch(() => undefined);
  emit({ type: "phase", message: "Removing cached weights", progress: undefined });
  const repos = hfdModelRepos(sdk, modelPath);
  await removeHfdWeights(repos);
  await (await getHfdDiskCache())?.remove(repos);
  emit({ type: "finish", data: { model: input.model } });
};
