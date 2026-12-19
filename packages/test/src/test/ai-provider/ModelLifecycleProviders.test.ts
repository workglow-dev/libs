/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { AiProvider, ModelConfig } from "@workglow/ai";
import { _testOnly as anthropic } from "@workglow/anthropic/ai";
import { _testOnly as deepseek } from "@workglow/deepseek/ai";
import { _testOnly as gemini } from "@workglow/google-gemini/ai";
import { _testOnly as meta } from "@workglow/meta/ai";
import { _testOnly as ollama } from "@workglow/ollama/ai";
import { _testOnly as openai } from "@workglow/openai/ai";
import { _testOnly as xai } from "@workglow/xai/ai";
import { describe, expect, it } from "vitest";

const DAY = new Date("2026-12-18T12:00:00Z");

const model = (provider: string, model_name: string): ModelConfig =>
  ({ provider, provider_config: { model_name } }) as ModelConfig;

describe("provider modelLifecycle", () => {
  const cases: readonly (readonly [string, AiProvider<any>, string, string, unknown])[] = [
    [
      "Anthropic",
      new anthropic.AnthropicQueuedProvider(anthropic.ANTHROPIC_RUN_FNS),
      // A dated snapshot shares its alias's entry.
      "claude-sonnet-4-5-20250929",
      "retired",
      { since: "2026-11-30", replacement: "claude-sonnet-5-5" },
    ],
    [
      "OpenAI",
      new openai.OpenAiQueuedProvider(openai.OPENAI_RUN_FNS),
      "gpt-4o-2024-08-06",
      "deprecated",
      { ends: { kind: "retired", on: "2027-01-14" } },
    ],
    [
      "Gemini",
      new gemini.GoogleGeminiQueuedProvider(gemini.GEMINI_RUN_FNS),
      "models/gemini-4-argon",
      "routed",
      { since: "2026-12-15", servedBy: "gemini-4-carbon" },
    ],
    [
      "xAI",
      new xai.XaiQueuedProvider(xai.XAI_RUN_FNS),
      "grok-4",
      "routed",
      { servedBy: "grok-4.3" },
    ],
    [
      "Meta",
      new meta.MetaQueuedProvider(meta.META_RUN_FNS),
      "muse-spark-1.3-contributor",
      "retired",
      { since: "2026-12-16" },
    ],
    [
      "DeepSeek",
      new deepseek.DeepSeekQueuedProvider(deepseek.DEEPSEEK_RUN_FNS),
      "deepseek-v4-flash",
      "routed",
      { servedBy: "deepseek-flash" },
    ],
  ];

  it.each(cases)("%s reads its own table", (_name, provider, id, status, fields) => {
    expect(provider.modelLifecycle(model(provider.name, id), DAY)).toMatchObject({
      status,
      ...(fields as object),
    });
  });

  it.each(cases)("%s answers active for a current model", (_name, provider) => {
    expect(provider.modelLifecycle(model(provider.name, "a-model-no-table-names"), DAY)).toEqual({
      status: "active",
    });
  });

  it("answers active for a local runtime, which never withdraws a downloaded model", () => {
    const provider = new ollama.OllamaQueuedProvider(ollama.OLLAMA_RUN_FNS);
    expect(provider.modelLifecycle(model(provider.name, "llama3.2"), DAY)).toEqual({
      status: "active",
    });
  });
});
