/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Capability, ModelConfig, ModelPricing, ModelRecord } from "@workglow/ai";
import { FREE_LOCAL_PRICING, QueuedAiProvider } from "@workglow/ai";
import { hfdWorkerRunFnSpecs, inferHfdCapabilities } from "./common/HFD_Capabilities";
import { HF_DIFFUSERS, HF_DIFFUSERS_DISPLAY_NAME } from "./common/HFD_Constants";
import type { HfDiffusersModelConfig } from "./common/HFD_ModelSchema";

/**
 * Main-thread provider (inline or worker-backed). Every job goes through one GPU queue,
 * one at a time by default: a diffusion call saturates the GPU, and two pipelines resident
 * at once rarely fit in its memory.
 */
export class HuggingFaceDiffusersQueuedProvider extends QueuedAiProvider<HfDiffusersModelConfig> {
  readonly name = HF_DIFFUSERS;
  readonly displayName = HF_DIFFUSERS_DISPLAY_NAME;
  readonly isLocal = true;
  readonly supportsBrowser = true;
  readonly supportsServer = true;

  override inferCapabilities(model: ModelRecord): readonly Capability[] {
    return inferHfdCapabilities(model);
  }

  override modelPricing(model?: ModelConfig): ModelPricing | undefined {
    if (model && model.provider !== this.name) return undefined;
    return FREE_LOCAL_PRICING;
  }

  protected override workerRunFnSpecs(): readonly { serves: readonly Capability[] }[] {
    return hfdWorkerRunFnSpecs();
  }
}
