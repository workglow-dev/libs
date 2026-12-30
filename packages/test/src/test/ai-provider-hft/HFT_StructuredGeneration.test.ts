/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { AiProviderRunFn, StructuredGenerationTaskInput } from "@workglow/ai";
import {
  _testOnly,
  clearPipelineCache,
  getPipelineCacheKey,
  loadTransformersSDK,
  pipelines,
} from "@workglow/huggingface-transformers/ai-runtime";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { RESPONSE_TEMPLATES } from "./responseTemplates";

const { HFT_RUN_FNS } = _testOnly;

function findStructuredGenerationRunFn(): AiProviderRunFn {
  const registration = HFT_RUN_FNS.find(({ serves }) =>
    (serves as readonly string[]).includes("json-mode")
  );
  expect(registration).toBeDefined();
  return registration!.runFn as AiProviderRunFn;
}

const model = {
  model_id: "hft-test-model",
  provider: "HF_TRANSFORMERS_ONNX",
  provider_config: { model_path: "test-org/fake-model", pipeline: "text-generation" },
} as never;
const cacheKey = getPipelineCacheKey(model);

const outputSchema = {
  type: "object",
  properties: {
    sentiment: { enum: ["positive", "negative", "neutral"] },
    topic: { enum: ["price", "quality", "delivery", "other"] },
  },
  required: ["sentiment", "topic"],
  additionalProperties: false,
};

const STREAMED_JSON = '{"sentiment":"negative","topic":"price"}';

interface GenerateCall {
  readonly stopping_criteria: unknown;
  readonly logits_processor: unknown;
  readonly do_sample: unknown;
  readonly max_new_tokens: unknown;
  readonly temperature: unknown;
}

interface ChatMessage {
  readonly role: string;
  readonly content: string;
}

function makeFakePipeline(
  pieces: readonly string[] = [STREAMED_JSON],
  rendered: string = "<user>classify</user>\n<assistant>"
): {
  pipeline: any;
  generateCalls: GenerateCall[];
  chatTemplateCalls: ChatMessage[][];
} {
  const generateCalls: GenerateCall[] = [];
  const chatTemplateCalls: ChatMessage[][] = [];
  const tokenizer = {
    all_special_ids: [] as number[],
    // Direct vocab form accepted by StructuredOutputProcessor: one byte per id.
    tokens: Array.from({ length: 256 }, (_, id) => Uint8Array.of(id)),
    eos_token_id: 0,
    // Records what the run-fn asked to be templated; the rendered string it
    // returns is irrelevant to every assertion below.
    apply_chat_template: (messages: ChatMessage[]) => {
      chatTemplateCalls.push(messages);
      return rendered;
    },
  };
  const pipeline: any = async (_prompt: unknown, opts: Record<string, unknown>) => {
    generateCalls.push({
      stopping_criteria: opts.stopping_criteria,
      logits_processor: opts.logits_processor,
      do_sample: opts.do_sample,
      max_new_tokens: opts.max_new_tokens,
      temperature: opts.temperature,
    });
    const streamer = opts.streamer as { callback_function?: (text: string) => void } | undefined;
    for (const piece of pieces) streamer?.callback_function?.(piece);
    return [{ generated_text: pieces.join("") }];
  };
  pipeline.tokenizer = tokenizer;
  pipeline.model = {};
  return { pipeline, generateCalls, chatTemplateCalls };
}

const emitNoop = (): undefined => undefined;

let fake: ReturnType<typeof makeFakePipeline>;
let runFn: AiProviderRunFn;

beforeAll(async () => {
  await loadTransformersSDK();
  runFn = findStructuredGenerationRunFn();
});

beforeEach(async () => {
  await clearPipelineCache();
  fake = makeFakePipeline();
  pipelines.set(cacheKey, fake.pipeline);
});

afterEach(async () => {
  await clearPipelineCache();
});

function asProcessorList(value: unknown): unknown[] {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

describe("HFT_StructuredGeneration constrained decoding", () => {
  it("constrains generation with StructuredOutputProcessor from the output schema", async () => {
    const input: StructuredGenerationTaskInput = {
      model,
      prompt: "Classify this feedback: The product is way too expensive.",
      outputSchema,
      maxTokens: 512,
    };

    await runFn(input, model, undefined as never, emitNoop);

    expect(fake.generateCalls).toHaveLength(1);
    const call = fake.generateCalls[0]!;
    expect(call.do_sample).toBe(false);
    expect(call.max_new_tokens).toBe(512);

    const processors = asProcessorList(call.logits_processor);
    expect(processors).toHaveLength(1);
    expect(processors[0]!.constructor.name).toBe("StructuredOutputProcessor");
  });

  // The logits processor constrains decode to a schema-VALID SHAPE, so a model
  // that never saw the field names still returns an object that validates and
  // the task's retry loop never fires. The schema has to reach the prompt too.
  it("sends the output schema and a json instruction in the prompt", async () => {
    const input: StructuredGenerationTaskInput = {
      model,
      prompt: "Classify this feedback: The product is way too expensive.",
      outputSchema,
    };

    await runFn(input, model, undefined as never, emitNoop);

    expect(fake.chatTemplateCalls).toHaveLength(1);
    const messages = fake.chatTemplateCalls[0]!;
    expect(messages).toHaveLength(1);
    expect(messages[0]!.role).toBe("user");

    const content = messages[0]!.content;
    expect(content).toContain("Classify this feedback: The product is way too expensive.");
    expect(content).toContain("json");
    expect(content).toContain(JSON.stringify(outputSchema));
    // Field names and their allowed values are what a bare prompt loses.
    expect(content).toContain("sentiment");
    expect(content).toContain("delivery");
  });

  // `temperature` only reaches transformers.js' logits warpers under
  // `do_sample`, so forwarding one without the other silently drops it.
  it("decodes greedily when no temperature is given", async () => {
    const input: StructuredGenerationTaskInput = {
      model,
      prompt: "Classify this feedback: The product is way too expensive.",
      outputSchema,
    };

    await runFn(input, model, undefined as never, emitNoop);

    expect(fake.generateCalls[0]!.do_sample).toBe(false);
  });

  it("samples when the caller sets a non-zero temperature", async () => {
    const input: StructuredGenerationTaskInput = {
      model,
      prompt: "Classify this feedback: The product is way too expensive.",
      outputSchema,
      temperature: 0.9,
    };

    await runFn(input, model, undefined as never, emitNoop);

    const call = fake.generateCalls[0]!;
    expect(call.do_sample).toBe(true);
    expect(call.temperature).toBe(0.9);
  });

  it("stays greedy when the caller sets temperature 0", async () => {
    const input: StructuredGenerationTaskInput = {
      model,
      prompt: "Classify this feedback: The product is way too expensive.",
      outputSchema,
      temperature: 0,
    };

    await runFn(input, model, undefined as never, emitNoop);

    expect(fake.generateCalls[0]!.do_sample).toBe(false);
  });

  it("still emits finish.data.object from the streamed JSON", async () => {
    const events: Array<{ type: string; data?: { object?: unknown } }> = [];
    const input: StructuredGenerationTaskInput = {
      model,
      prompt: "Classify this feedback: The product is way too expensive.",
      outputSchema,
    };

    await runFn(input, model, undefined as never, (event) => {
      events.push(event as { type: string; data?: { object?: unknown } });
    });

    const finish = events.find((event) => event.type === "finish");
    expect(finish?.data?.object).toEqual({ sentiment: "negative", topic: "price" });
  });

  // An object the model starts and gives up on: the parser keeps one that
  // already holds data, so letting it through loses the real answer.
  const ABANDONED_DRAFT = 'maybe {"draft": 1, or rather';

  async function finishedObject(pieces: readonly string[], rendered?: string): Promise<unknown> {
    pipelines.set(cacheKey, makeFakePipeline(pieces, rendered).pipeline);
    const events: Array<{ type: string; port?: string; objectDelta?: unknown; data?: any }> = [];
    const input: StructuredGenerationTaskInput = { model, prompt: "Classify this.", outputSchema };
    await runFn(input, model, undefined as never, (event) => {
      events.push(event as (typeof events)[number]);
    });
    // Nothing drafted while thinking may surface as the object, even in passing.
    for (const event of events) {
      if (event.type === "object-delta") expect(event.objectDelta).not.toHaveProperty("draft");
    }
    return events.find((event) => event.type === "finish")?.data.object;
  }

  it("drops thinking whose tags arrive split across deltas", async () => {
    expect(
      await finishedObject(["<th", "ink>", ABANDONED_DRAFT, "</", "think>", STREAMED_JSON])
    ).toEqual({ sentiment: "negative", topic: "price" });
  });

  // The processor throws on a step after the tokenizer's end token, and a model's
  // generation config can name another one (Qwen3.5-0.8B's does).
  it("stops at the end token the constraint writes", async () => {
    fake.pipeline.tokenizer.eos_token_id = 7;
    const input: StructuredGenerationTaskInput = { model, prompt: "Classify this.", outputSchema };
    await runFn(input, model, undefined as never, emitNoop);

    const criteria = fake.generateCalls[0]!.stopping_criteria as any[];
    const stops = (last: bigint): boolean => criteria.some((c) => c([[1n, last]], [])[0]);
    expect(stops(7n)).toBe(true);
    expect(stops(8n)).toBe(false);
  });

  // Thinking spends the same token limit as the answer, so a prompt that opens a
  // `<think>` block must not hold the constraint back until the model closes it.
  it.each([
    ["no response template", null],
    ["one that describes thinking", RESPONSE_TEMPLATES.qwen3],
  ])("writes the object at once in a thinking block, given %s", async (_, response_template) => {
    const prompt = "<|im_start|>assistant\n<think>\n";
    const thinking = makeFakePipeline([STREAMED_JSON], prompt);
    thinking.pipeline.tokenizer.response_template = response_template;
    pipelines.set(cacheKey, thinking.pipeline);

    let object: unknown;
    const input: StructuredGenerationTaskInput = { model, prompt: "Classify this.", outputSchema };
    await runFn(input, model, undefined as never, (event) => {
      if (event.type === "finish") object = (event as { data?: any }).data.object;
    });
    expect(object).toEqual({ sentiment: "negative", topic: "price" });

    const [processor] = asProcessorList(thinking.generateCalls[0]!.logits_processor) as any[];
    const { Tensor } = await loadTransformersSDK();
    const logits = new Tensor("float32", new Float32Array(256), [1, 256]);
    processor([Array.from(new TextEncoder().encode(prompt), BigInt)], logits);
    const allowed = Array.from(logits.data as Float32Array).flatMap((score, id) =>
      score === 0 ? [String.fromCharCode(id)] : []
    );
    expect(allowed.filter((char) => char.trim() !== "")).toEqual(["{"]);
  });
});
