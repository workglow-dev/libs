/**
 * @license
 * Copyright 2025 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  getGlobalModelRepository,
  InMemoryModelRepository,
  setGlobalModelRepository,
} from "@workglow/ai";
import { HF_INFERENCE } from "@workglow/huggingface-inference/ai";
import { registerHfInferenceInline } from "@workglow/huggingface-inference/ai-runtime";
import { setTaskQueueRegistry } from "@workglow/task-graph";
import { setLogger } from "@workglow/util";

import { getTestingLogger } from "@workglow/util/test";
import { runAiProviderConformance } from "@workglow/test-contract/ai-provider";

const RUN = !!process.env.HF_TOKEN;
// Under the default "auto" policy a model can route to backends that reject
// `tools`/`tool_choice`, so the provider is pinned below. The model has to call
// tools reliably and answer in plain text within a small output budget: Llama
// 3.1 8B named a tool by its description on Groq, and a reasoning model (Qwen3.5)
// spent the budget thinking and answered nothing. If this suite starts failing
// on routing, re-check the router listing (`router.huggingface.co/v1/models`,
// `supports_tools`) for a live provider with tool support.
const MODEL_ID = "hf-inference:meta-llama/Llama-3.3-70B-Instruct";
const EMBED_MODEL_ID = "hf-inference:sentence-transformers/all-MiniLM-L6-v2";

runAiProviderConformance({
  name: "HuggingFace Inference",
  skip: !RUN,
  timeout: 60_000,
  factory: async () => ({
    register: async () => {
      const logger = getTestingLogger();
      setLogger(logger);
      await setTaskQueueRegistry(null);
      setGlobalModelRepository(new InMemoryModelRepository());
      await registerHfInferenceInline();
      await getGlobalModelRepository().addModel({
        model_id: MODEL_ID,
        title: "Llama 3.3 70B Instruct (HF Inference)",
        description: "Llama 3.3 70B Instruct via HuggingFace Inference API",
        capabilities: ["text.generation", "text.rewriter", "text.summary", "tool-use"],
        provider: HF_INFERENCE as typeof HF_INFERENCE,
        // Pin a router provider that supports tool calling for this model.
        provider_config: { model_name: "meta-llama/Llama-3.3-70B-Instruct", provider: "deepinfra" },
        metadata: {},
      });
      await getGlobalModelRepository().addModel({
        model_id: EMBED_MODEL_ID,
        title: "All-MiniLM-L6-v2 (HF Inference)",
        description: "sentence-transformers/all-MiniLM-L6-v2 via HF Inference",
        capabilities: ["text.embedding"],
        provider: HF_INFERENCE as typeof HF_INFERENCE,
        provider_config: { model_name: "sentence-transformers/all-MiniLM-L6-v2" },
        metadata: {},
      });
    },
    dispose: async () => {
      await setTaskQueueRegistry(null);
    },
    inspect: () => ({}),
  }),
  capabilities: {
    streaming: true,
    tools: true,
    structured: false,
    embeddings: true,
    sessions: false,
    abortMidStream: true,
  },
  models: {
    textGeneration: MODEL_ID,
    toolCalling: MODEL_ID,
    embeddings: EMBED_MODEL_ID,
  },
});
