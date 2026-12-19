/**
 * @license
 * Copyright 2025 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  AiProviderRunFn,
  ModelSearchResultItem,
  ModelSearchTaskInput,
  ModelSearchTaskOutput,
} from "@workglow/ai";
import {
  applyModelLifecycleToSearchResults,
  filterLabeledModelsByQuery,
} from "@workglow/ai/provider-utils";
import { stampEffortOptions } from "@workglow/ai/worker";
import { getClient } from "./OpenAI_Client";
import { OPENAI } from "./OpenAI_Constants";
import { openaiEffortPolicy } from "./OpenAI_EffortPolicy";
import { getOpenAiModelLifecycle } from "./OpenAI_ModelLifecycle";
import { openAiProfileCapabilities, resolveOpenAiProfile } from "./OpenAI_ModelProfiles";

interface OpenAiModelListItem {
  readonly label: string;
  readonly value: string;
  readonly description?: string;
}

/**
 * Offered when no credential is available to list models live. Only models the
 * lifecycle table reads as active: a deprecated or shut-down one is not offered.
 */
export const OPENAI_FALLBACK: ReadonlyArray<{ readonly label: string; readonly value: string }> = [
  { label: "gpt-6.2-astra", value: "gpt-6.2-astra" },
  { label: "gpt-6.2-sol", value: "gpt-6.2-sol" },
  { label: "gpt-6-astra", value: "gpt-6-astra" },
  { label: "gpt-6.1-sol", value: "gpt-6.1-sol" },
  { label: "gpt-6.1-terra", value: "gpt-6.1-terra" },
  { label: "gpt-6-sol", value: "gpt-6-sol" },
  { label: "gpt-6-luna", value: "gpt-6-luna" },
  { label: "gpt-image-2.6-sunburst", value: "gpt-image-2.6-sunburst" },
  { label: "gpt-image-2.6-flare", value: "gpt-image-2.6-flare" },
  { label: "gpt-image-2.5-sunburst", value: "gpt-image-2.5-sunburst" },
  { label: "gpt-image-2.5-flare", value: "gpt-image-2.5-flare" },
  { label: "gpt-5.6", value: "gpt-5.6" },
  { label: "gpt-5.6-sol", value: "gpt-5.6-sol" },
  { label: "gpt-5.6-terra", value: "gpt-5.6-terra" },
  { label: "gpt-5.6-luna", value: "gpt-5.6-luna" },
  { label: "gpt-5.5", value: "gpt-5.5" },
  { label: "gpt-5.4-mini", value: "gpt-5.4-mini" },
];

/** Chat models sort first: they are what a model picker is usually opened for. */
function isChatModel(modelName: string): boolean {
  const { profile, recognized } = resolveOpenAiProfile(modelName);
  return recognized && profile.kind === "chat";
}

async function listOpenAiModels(credentialKey: string): Promise<OpenAiModelListItem[]> {
  const client = await getClient({
    provider: OPENAI,
    provider_config: { model_name: "", credential_key: credentialKey },
  });
  const models: OpenAiModelListItem[] = [];
  for await (const m of client.models.list()) {
    models.push({ label: m.id, value: m.id, description: m.owned_by });
  }
  models.sort((a, b) => {
    const aChat = isChatModel(a.value) ? 0 : 1;
    const bChat = isChatModel(b.value) ? 0 : 1;
    if (aChat !== bChat) return aChat - bChat;
    return a.value.localeCompare(b.value);
  });
  return models;
}

function mapModelList(models: OpenAiModelListItem[]): ModelSearchResultItem[] {
  return models.map((m) => {
    const { profile, recognized } = resolveOpenAiProfile(m.value);
    const imageCapabilities =
      recognized && profile.kind === "image"
        ? openAiProfileCapabilities(profile).filter((c) => c.startsWith("image."))
        : [];
    return {
      id: m.value,
      label: m.label,
      description: m.description ?? "",
      record: stampEffortOptions(
        {
          model_id: m.value,
          provider: OPENAI,
          title: m.value,
          description: "",
          capabilities: imageCapabilities,
          provider_config: { model_name: m.value },
          metadata: {},
        },
        openaiEffortPolicy({ provider: OPENAI, provider_config: { model_name: m.value } })
      ),
      raw: m,
    };
  });
}

/**
 * One-shot run-fn for `["model.search"]`. Emits a
 * single `finish` event with the search results. When no credential key is
 * provided, falls back to a curated static list of well-known OpenAI models.
 */
export const OpenAI_ModelSearch_Stream: AiProviderRunFn<
  ModelSearchTaskInput,
  ModelSearchTaskOutput
> = async (input, _model, _signal, emit) => {
  let models: OpenAiModelListItem[];
  if (!input.credential_key) {
    models = [...OPENAI_FALLBACK];
  } else {
    models = await listOpenAiModels(input.credential_key);
  }
  models = filterLabeledModelsByQuery(models, input.query);
  const results = applyModelLifecycleToSearchResults(mapModelList(models), getOpenAiModelLifecycle);
  emit({ type: "finish", data: { results } });
};
