/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { AiProviderRunFn, ModelInfoTaskInput, ModelInfoTaskOutput } from "@workglow/ai";
import {
  _testOnly,
  clearPipelineCache,
  loadTransformersSDK,
} from "@workglow/huggingface-transformers/ai-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const modelInfo = _testOnly.HFT_RUN_FNS.find(({ serves }) =>
  (serves as readonly string[]).includes("model.info")
)!.runFn as AiProviderRunFn;

const model = {
  model_id: "hft-test-model",
  provider: "HF_TRANSFORMERS_ONNX",
  provider_config: { model_path: "test-org/fake-model", pipeline: "text-generation" },
} as never;

async function isCached(files: ReadonlyArray<{ file: string; cached: boolean }>): Promise<unknown> {
  const { ModelRegistry } = await loadTransformersSDK();
  vi.spyOn(ModelRegistry, "is_pipeline_cached_files").mockResolvedValue({
    allCached: files.every((f) => f.cached),
    files: [...files],
  });
  let data: ModelInfoTaskOutput | undefined;
  const input = { model, detail: "cached_status" } as unknown as ModelInfoTaskInput;
  await modelInfo(input, model, undefined as never, (event) => {
    if (event.type === "finish") data = event.data as ModelInfoTaskOutput;
  });
  return data?.is_cached;
}

describe("HFT_ModelInfo is_cached", () => {
  beforeEach(async () => {
    await clearPipelineCache();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("counts a model as cached when only its tokenizer config is due a refresh", async () => {
    expect(
      await isCached([
        { file: "config.json", cached: true },
        { file: "onnx/model.onnx", cached: true },
        { file: "tokenizer.json", cached: true },
        { file: "tokenizer_config.json", cached: false },
      ])
    ).toBe(true);
  });

  it("does not count a model as cached when any other file is missing", async () => {
    expect(
      await isCached([
        { file: "config.json", cached: true },
        { file: "onnx/model.onnx", cached: false },
        { file: "tokenizer_config.json", cached: true },
      ])
    ).toBe(false);
  });

  it("does not count a model as cached when nothing is", async () => {
    expect(await isCached([{ file: "tokenizer_config.json", cached: false }])).toBe(false);
  });
});
