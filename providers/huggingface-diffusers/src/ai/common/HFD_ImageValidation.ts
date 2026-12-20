/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ModelConfig } from "@workglow/ai";
import { AiImageOutputTask } from "@workglow/ai";
import { HF_DIFFUSERS } from "./HFD_Constants";
import type { IHfdImageInput } from "./HFD_ImageArgs";
import { validateHfdImageInput } from "./HFD_ImageArgs";

/** Refuses an unservable image option on the main thread, before a job reaches the GPU queue. */
export function registerHfdImageValidator(): void {
  AiImageOutputTask.registerProviderImageValidator(
    HF_DIFFUSERS,
    (taskType, input, model: ModelConfig) => {
      const modelPath =
        (model.provider_config as { model_path?: string } | undefined)?.model_path ??
        model.model_id ??
        "";
      validateHfdImageInput(
        taskType,
        input as IHfdImageInput,
        model.model_id ?? modelPath,
        modelPath
      );
    }
  );
}
