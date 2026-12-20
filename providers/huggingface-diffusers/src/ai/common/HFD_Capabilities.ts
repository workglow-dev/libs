/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Capability, ModelRecord } from "@workglow/ai/worker";
import { HFD_CAPABILITY_SETS } from "./HFD_CapabilitySets";
import { resolveHfdProfile } from "./HFD_ModelProfiles";

export const HFD_RUN_FN_SPECS = HFD_CAPABILITY_SETS.map((serves) => ({ serves }));

export function hfdWorkerRunFnSpecs(): readonly { readonly serves: readonly Capability[] }[] {
  return HFD_RUN_FN_SPECS;
}

/** Served for every checkpoint: loading, unloading, caching and describing it. */
const LIFECYCLE: readonly Capability[] = [
  "model.download",
  "model.download-remove",
  "model.dispose",
  "model.info",
  "model.search",
];

type CapabilityHints = Pick<ModelRecord, "model_id" | "provider_config" | "capabilities">;

/**
 * Reads the profile of the repo the record loads. A recognized image checkpoint generates, and
 * edits where its pipeline takes condition images; an upscaler only edits. An unrecognized repo
 * keeps what the record declared, since the SDK would refuse to load it anyway.
 */
export function inferHfdCapabilities(model: CapabilityHints): readonly Capability[] {
  const pc = model.provider_config as { model_path?: string } | undefined;
  const { profile, recognized } = resolveHfdProfile(pc?.model_path ?? model.model_id);
  if (!recognized) {
    const declared = (model.capabilities as readonly Capability[] | undefined) ?? [];
    return declared.length > 0 ? declared : ["model.info", "model.search"];
  }
  const tasks: Capability[] = [];
  if (profile.kind === "image") tasks.push("image.generation");
  if (profile.editing) tasks.push("image.editing");
  return [...tasks, ...LIFECYCLE];
}
