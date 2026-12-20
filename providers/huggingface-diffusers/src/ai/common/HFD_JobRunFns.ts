/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { AiProviderRunFnRegistration } from "@workglow/ai";
import {
  HFD_IMAGE_EDITING,
  HFD_IMAGE_GENERATION,
  HFD_MODEL_DISPOSE,
  HFD_MODEL_DOWNLOAD,
  HFD_MODEL_DOWNLOAD_REMOVE,
  HFD_MODEL_INFO,
  HFD_MODEL_SEARCH,
} from "./HFD_CapabilitySets";
import { HFD_Download } from "./HFD_Download";
import { HFD_DownloadRemove } from "./HFD_DownloadRemove";
import { HFD_ImageEdit } from "./HFD_ImageEdit";
import { HFD_ImageGenerate } from "./HFD_ImageGenerate";
import { HFD_ModelDispose } from "./HFD_ModelDispose";
import { HFD_ModelInfo } from "./HFD_ModelInfo";
import type { HfDiffusersModelConfig } from "./HFD_ModelSchema";
import { HFD_ModelSearch } from "./HFD_ModelSearch";
import type { IHfdPipelineCacheOptions } from "./HFD_Pipeline";
import { configureHfdPipelineCache } from "./HFD_Pipeline";

export type IHfdProviderOptions = IHfdPipelineCacheOptions;

/**
 * The run-fns, in `HFD_CAPABILITY_SETS` order. Configures this thread's pipeline cache: the
 * cache lives wherever the run-fns run, so a worker registration configures the worker's.
 */
export function buildHfdRunFns(
  options: IHfdProviderOptions = {}
): readonly AiProviderRunFnRegistration<any, any, HfDiffusersModelConfig>[] {
  configureHfdPipelineCache(options);
  return [
    { serves: HFD_IMAGE_GENERATION, runFn: HFD_ImageGenerate },
    { serves: HFD_IMAGE_EDITING, runFn: HFD_ImageEdit },
    { serves: HFD_MODEL_DOWNLOAD, runFn: HFD_Download },
    { serves: HFD_MODEL_DOWNLOAD_REMOVE, runFn: HFD_DownloadRemove },
    { serves: HFD_MODEL_DISPOSE, runFn: HFD_ModelDispose },
    { serves: HFD_MODEL_INFO, runFn: HFD_ModelInfo },
    { serves: HFD_MODEL_SEARCH, runFn: HFD_ModelSearch },
  ];
}
