/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  AiProviderRunFn,
  ModelSearchResultItem,
  ModelSearchTaskInput,
  ModelSearchTaskOutput,
} from "@workglow/ai";
import { filterModelSearchResultsByQuery } from "@workglow/ai/provider-utils";
import { inferHfdCapabilities } from "./HFD_Capabilities";
import { HF_DIFFUSERS } from "./HFD_Constants";
import type { HfdModelProfile } from "./HFD_ModelProfiles";
import { resolveHfdProfile } from "./HFD_ModelProfiles";
import type { HfDiffusersModelConfig } from "./HFD_ModelSchema";
import { loadHfdSdk } from "./HFD_Sdk";

/** Kinds a task here can drive. Video and audio checkpoints stay out of search until one can. */
const SEARCHABLE = new Set<HfdModelProfile["kind"]>(["image", "upscale"]);

function describe(repo: string, profile: HfdModelProfile): string {
  const parts = [profile.kind === "upscale" ? "Image upscaler" : "Text-to-image"];
  if (profile.editing && profile.kind === "image") parts.push("with editing");
  if (profile.sizeBytes) parts.push(`~${(profile.sizeBytes / 1e9).toFixed(1)} GB`);
  if (profile.defaultSteps) parts.push(`${profile.defaultSteps} steps`);
  parts.push(profile.license + (profile.commercialUse ? "" : " (non-commercial)"));
  if (profile.gated) parts.push("gated: needs a Hub token");
  return `${parts.join(", ")} — ${repo}`;
}

/**
 * Lists the checkpoints the installed SDK can load, from its own `SUPPORTED_MODELS`, with no
 * network call: a repo outside that list is refused at load whatever the Hub says about it.
 */
export const HFD_ModelSearch: AiProviderRunFn<
  ModelSearchTaskInput,
  ModelSearchTaskOutput,
  HfDiffusersModelConfig
> = async (input, _model, signal, emit) => {
  signal.throwIfAborted();
  const sdk = await loadHfdSdk().catch(() => undefined);
  const results: ModelSearchResultItem[] = [];
  for (const [repo, entry] of Object.entries(sdk?.SUPPORTED_MODELS ?? {})) {
    if (entry.kind !== undefined && entry.kind !== "pipeline") continue;
    const { profile, recognized } = resolveHfdProfile(repo);
    if (!recognized || !SEARCHABLE.has(profile.kind)) continue;
    const title = repo.split("/")[1] ?? repo;
    const provider_config = { model_path: repo };
    const capabilities = [
      ...inferHfdCapabilities({ model_id: repo, provider_config, capabilities: [] }),
    ];
    const record = {
      model_id: `diffusers:${repo}`,
      provider: HF_DIFFUSERS,
      title,
      description: describe(repo, profile),
      capabilities,
      provider_config,
      metadata: {},
    };
    results.push({ id: repo, label: title, description: record.description, record, raw: entry });
  }
  emit({
    type: "finish",
    data: { results: filterModelSearchResultsByQuery(results, input.query) },
  });
};
