/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { createCloudProviderClass } from "@workglow/ai/provider-utils";
import type { Capability, ModelRecord } from "@workglow/ai/worker";
import { AiProvider } from "@workglow/ai/worker";
import { hfdWorkerRunFnSpecs, inferHfdCapabilities } from "./common/HFD_Capabilities";
import { HF_DIFFUSERS, HF_DIFFUSERS_DISPLAY_NAME } from "./common/HFD_Constants";
import type { HfDiffusersModelConfig } from "./common/HFD_ModelSchema";

/** Worker-side provider: holds the run-fns and the pipelines they load. */
export class HuggingFaceDiffusersProvider extends createCloudProviderClass<HfDiffusersModelConfig>(
  AiProvider,
  {
    name: HF_DIFFUSERS,
    displayName: HF_DIFFUSERS_DISPLAY_NAME,
    isLocal: true,
    supportsBrowser: true,
    supportsServer: true,
  }
) {
  override inferCapabilities(model: ModelRecord): readonly Capability[] {
    return inferHfdCapabilities(model);
  }

  protected override workerRunFnSpecs(): readonly { serves: readonly Capability[] }[] {
    return hfdWorkerRunFnSpecs();
  }
}
