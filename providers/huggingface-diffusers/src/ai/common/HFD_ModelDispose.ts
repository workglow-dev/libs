/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { AiProviderRunFn } from "@workglow/ai";
import type { TaskInput, TaskOutput } from "@workglow/task-graph";
import type { HfDiffusersModelConfig } from "./HFD_ModelSchema";
import { hfdModelPath, unloadHfdPipelines } from "./HFD_Pipeline";

export interface IHfdModelDisposeInput extends TaskInput {
  readonly model: HfDiffusersModelConfig;
}

export interface IHfdModelDisposeOutput extends TaskOutput {
  readonly model: string;
}

/**
 * Releases the repo's resident pipelines and their GPU memory, keeping the cached weights.
 * The run's resource scope calls it when its dispose strategy says the model is done with, so
 * a host choosing an inactivity strategy keeps a pipeline warm across runs.
 */
export const HFD_ModelDispose: AiProviderRunFn<
  IHfdModelDisposeInput,
  IHfdModelDisposeOutput,
  HfDiffusersModelConfig
> = async (input, model, _signal, emit) => {
  const config = (model ?? input.model) as HfDiffusersModelConfig | undefined;
  const modelPath = hfdModelPath(config);
  await unloadHfdPipelines(modelPath);
  emit({ type: "finish", data: { model: config?.model_id ?? modelPath } });
};
