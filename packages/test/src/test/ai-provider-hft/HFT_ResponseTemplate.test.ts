/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ToolCallingTaskInput, ToolCallingTaskOutput } from "@workglow/ai";
import { accumulatingEmit } from "@workglow/ai";
import type { StreamEvent } from "@workglow/task-graph";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  clearPipelineCache,
  getHftSession,
  getPipelineCacheKey,
  loadTransformersSDK,
  pipelines,
} from "../../../../../providers/huggingface-transformers/src/ai/common/HFT_Pipeline";
import { HFT_ToolCalling } from "../../../../../providers/huggingface-transformers/src/ai/common/HFT_ToolCalling";
import { fakeVisionModel } from "./fakeVisionModel";
import { RESPONSE_TEMPLATES, responseTemplateFields } from "./responseTemplates";

type Family = keyof typeof RESPONSE_TEMPLATES;

const QWEN_PROMPT = "<|im_start|>user\nWeather?<|im_end|>\n<|im_start|>assistant\n";
const GEMMA_PROMPT = "<|turn>user\nWeather?<turn|>\n<|turn>model\n";

let sdk: Awaited<ReturnType<typeof loadTransformersSDK>>;

const tools = [
  {
    name: "get_weather",
    description: "Look up the weather",
    inputSchema: {
      type: "object",
      properties: {
        city: { type: "string" },
        days: { type: "integer" },
        metric: { type: "boolean" },
      },
      required: ["city"],
    },
  },
  { name: "get_time", description: "The time", inputSchema: { type: "object", properties: {} } },
];

interface Turn {
  readonly output: ToolCallingTaskOutput;
  readonly text: string;
  readonly reasoning: string;
  readonly calls: ReadonlyArray<readonly [string, unknown]>;
  readonly streamerOptions: Record<string, any>;
  readonly encodedText: string | undefined;
}

/** Decodes `pieces` as a model of `family` would, and returns what reached each port. */
async function decode(
  family: Family | undefined,
  pieces: ReadonlyArray<string>,
  options: {
    readonly prompt?: string;
    readonly path?: string;
    readonly tokenizer?: object;
    readonly input?: Partial<ToolCallingTaskInput>;
  } = {}
): Promise<Turn> {
  const model = {
    model_id: "hft-response-template",
    provider: "HF_TRANSFORMERS_ONNX",
    provider_config: {
      model_path: options.path ?? "test-org/templated",
      pipeline: "text-generation",
    },
  } as never;
  let streamerOptions: Record<string, any> = {};
  const tokenizer = Object.assign(
    (text: string) => ({ input_ids: { dims: [1, text.length] } }),
    {
      all_special_ids: [] as number[],
      apply_chat_template: () => options.prompt ?? QWEN_PROMPT,
      decode: () => "",
    },
    family ? responseTemplateFields(sdk, RESPONSE_TEMPLATES[family]) : {},
    options.tokenizer ?? {}
  );
  const pipeline: any = async (_prompt: string, args: Record<string, any>) => {
    streamerOptions = args.streamer.decode_kwargs;
    for (const piece of pieces) args.streamer.callback_function(piece);
    return [{ generated_text: "" }];
  };
  pipeline.tokenizer = tokenizer;
  pipeline.model = {};
  pipelines.set(getPipelineCacheKey(model), pipeline);

  const events: StreamEvent<never>[] = [];
  const accumulator = accumulatingEmit<ToolCallingTaskOutput>();
  await HFT_ToolCalling(
    { model, prompt: "Weather?", tools, toolChoice: "auto", ...options.input } as never,
    model,
    new AbortController().signal,
    (event) => {
      events.push(event as StreamEvent<never>);
      accumulator.emit(event);
    },
    undefined,
    { emitCheckpointId: "turn" } as never
  );
  return turnOf(events, accumulator.result(), streamerOptions);
}

function turnOf(
  events: ReadonlyArray<StreamEvent<never>>,
  output: ToolCallingTaskOutput,
  streamerOptions: Record<string, any>
): Turn {
  const port = (name: string): string =>
    events.map((e) => (e.type === "text-delta" && e.port === name ? e.textDelta : "")).join("");
  return {
    output,
    text: port("text"),
    reasoning: port("reasoning"),
    calls: output.toolCalls.map((call) => [call.name, call.input] as const),
    streamerOptions,
    encodedText: (getHftSession("turn") as { encodedText?: string } | undefined)?.encodedText,
  };
}

/** Every split of a response a streamer might make, down to one character at a time. */
const SPLITS: ReadonlyArray<readonly [string, (text: string) => string[]]> = [
  ["whole", (text) => [text]],
  ["by character", (text) => text.split("")],
  ["in threes", (text) => text.match(/[\s\S]{1,3}/g) ?? []],
];

const EXPECTED = ["get_weather", { city: "New York", days: 3, metric: true }] as const;

const XML_CALL =
  "<tool_call>\n<function=get_weather>\n<parameter=city>\nNew York\n</parameter>\n" +
  "<parameter=days>\n3\n</parameter>\n<parameter=metric>\ntrue\n</parameter>\n" +
  "</function>\n</tool_call>";

beforeAll(async () => {
  sdk = await loadTransformersSDK();
});
beforeEach(() => clearPipelineCache());
afterEach(() => clearPipelineCache());

describe("HFT tool calling with a response_template", () => {
  const responses: ReadonlyArray<readonly [Family, string, string]> = [
    [
      "qwen3",
      QWEN_PROMPT,
      '<think>Need it.</think>On it.\n<tool_call>\n{"name": "get_weather", "arguments": {"city": "New York", "days": 3, "metric": true}}\n</tool_call><|im_end|>',
    ],
    ["qwen35", QWEN_PROMPT, `<think>Need it.</think>On it.\n${XML_CALL}<|im_end|>`],
    ["lfm3", `${QWEN_PROMPT}<think>\n`, `Need it.</think>\nOn it.${XML_CALL}<|im_end|>`],
    [
      "gemma4",
      GEMMA_PROMPT,
      '<|channel>thought\nNeed it.<channel|>On it.<|tool_call>call:get_weather{city:<|"|>New York<|"|>,days:3,metric:true}<tool_call|><|tool_response>',
    ],
    [
      "lfm2vl",
      QWEN_PROMPT,
      "<think>Need it.</think>On it.<|tool_call_start|>[get_weather(city='New York', days=3, metric=True)]<|tool_call_end|><|im_end|>",
    ],
  ];

  describe.each(responses)("%s", (family, prompt, response) => {
    it.each(SPLITS)("reads thinking, answer and call, streamed %s", async (_, split) => {
      const turn = await decode(family, split(response), { prompt });
      expect(turn.reasoning).toBe("Need it.");
      expect(turn.text).toBe("On it.");
      expect(turn.calls).toEqual([EXPECTED]);
      expect(turn.streamerOptions.skip_special_tokens).toBe(false);
    });
  });

  it("types each argument by the tool's schema, and leaves a string one alone", async () => {
    const turn = await decode("qwen35", [
      "<tool_call><function=get_weather><parameter=city>90210</parameter><parameter=days>3</parameter></function></tool_call>",
    ]);
    expect(turn.calls).toEqual([["get_weather", { city: "90210", days: 3 }]]);
  });

  it("reads several calls, each with its own id, and one without arguments", async () => {
    const turn = await decode("qwen35", [
      XML_CALL,
      "\n<tool_call>\n<function=get_time></function>\n</tool_call><|im_end|>",
    ]);
    expect(turn.calls).toEqual([EXPECTED, ["get_time", {}]]);
    expect(new Set(turn.output.toolCalls.map((call) => call.id)).size).toBe(2);
  });

  it("does not report the thinking a prompt already closed", async () => {
    const turn = await decode("qwen35", ["Sunny.<|im_end|>"], {
      prompt: `${QWEN_PROMPT}<think>\n\n</think>\n\n`,
    });
    expect(turn.reasoning).toBe("");
    expect(turn.text).toBe("Sunny.");
  });

  it("ignores a call quoted inside the thinking", async () => {
    const turn = await decode("qwen35", [`<think>Maybe ${XML_CALL}?</think>No need.<|im_end|>`]);
    expect(turn.calls).toEqual([]);
    expect(turn.text).toBe("No need.");
  });

  it("leaves special tokens the template does not consume out of the answer", async () => {
    const turn = await decode("qwen3", ["Sunny", "<|endoftext|>", "<|im_start|>", "<|im_end|>"]);
    expect(turn.text).toBe("Sunny");
  });

  it("drops a call to a tool the turn does not offer", async () => {
    const turn = await decode("qwen35", [
      "<tool_call><function=rm_rf><parameter=path>/</parameter></function></tool_call>",
    ]);
    expect(turn.calls).toEqual([]);
  });

  describe("a call that was not finished", () => {
    it.each(SPLITS)("is dropped rather than run without its arguments, %s", async (_, split) => {
      const cut = "On it.\n" + XML_CALL.slice(0, XML_CALL.indexOf("<parameter=days>") + 18);
      for (const family of ["qwen35", "lfm3"] as const) {
        const turn = await decode(family, split(cut));
        expect(turn.calls).toEqual([]);
        expect(turn.text.trimEnd()).toBe("On it.");
      }
    });

    it("is not shown as text when it is cut inside its opening tag", async () => {
      const turn = await decode("qwen35", ["On it.\n<tool_call>\n<function=get_w"]);
      expect(turn.calls).toEqual([]);
      expect(turn.text.trimEnd()).toBe("On it.");
    });

    it("is kept when the model ended the turn and only the closing tag is missing", async () => {
      const turn = await decode("qwen35", [XML_CALL.replace("\n</tool_call>", ""), "<|im_end|>"]);
      expect(turn.calls).toEqual([EXPECTED]);
    });

    it("is kept when generation stops right after the closing tag", async () => {
      for (const family of ["qwen35", "lfm3"] as const) {
        expect((await decode(family, [XML_CALL])).calls).toEqual([EXPECTED]);
      }
    });
  });

  it("loses only the malformed call, not the text and calls around it", async () => {
    const good = '<tool_call>{"name": "get_time", "arguments": {}}</tool_call>';
    const turn = await decode("qwen3", [
      `Before.<tool_call>{"name": get_weather</tool_call>After.${good}<|im_end|>`,
    ]);
    expect(turn.text).toBe("Before.After.");
    expect(turn.calls).toEqual([["get_time", {}]]);
  });

  it("offers a call the template cannot parse to the family parser", async () => {
    const turn = await decode(
      "qwen3",
      ['<tool_call>{"name": "get_weather", "arguments": {"city": "Paris"}}}</tool_call><|im_end|>'],
      { path: "test-org/qwen3-fake" }
    );
    expect(turn.calls).toEqual([["get_weather", { city: "Paris" }]]);
  });

  it("offers it with its tags, which some family parsers look for", async () => {
    const { qwen3 } = RESPONSE_TEMPLATES;
    const template = {
      ...qwen3,
      fields: {
        ...qwen3.fields,
        tool_calls: {
          ...qwen3.fields.tool_calls,
          // Rejects a call that names no arguments, having none to give.
          transform: {
            type: "function",
            function: { name: "{content.name}", arguments: "{content.arguments}" },
          },
        },
      },
    };
    const turn = await decode("qwen3", ['<tool_call>{"name": "get_time"}</tool_call><|im_end|>'], {
      path: "test-org/hermes-fake",
      tokenizer: { response_template: template },
    });
    expect(turn.calls).toEqual([["get_time", {}]]);
    expect(turn.text).toBe("");
  });

  it("falls back to the family parser for a call written outside the template's format", async () => {
    const turn = await decode(
      "qwen3",
      ['{"name": "get_weather", "arguments": {"city": "Paris"}}<|im_end|>'],
      { path: "test-org/qwen3-fake" }
    );
    expect(turn.calls).toEqual([["get_weather", { city: "Paris" }]]);
  });

  it("separates thinking a template does not describe", async () => {
    const turn = await decode("qwen25", ["Need it.</think>Sunny.<|im_end|>"], {
      prompt: `${QWEN_PROMPT}<think>\n`,
    });
    expect(turn.reasoning).toBe("Need it.");
    expect(turn.text).toBe("Sunny.");
  });

  it("drops prototype keys from the arguments", async () => {
    const turn = await decode("qwen3", [
      '<tool_call>{"name": "get_weather", "arguments": {"city": "Paris", "__proto__": {"x": 1}}}</tool_call>',
    ]);
    expect(Object.keys(turn.calls[0]![1] as object)).toEqual(["city"]);
  });

  it("anchors the checkpoint on what the cache holds: markup kept, end token left out", async () => {
    const call = "<|tool_call>call:get_time{}<tool_call|>";
    const turn = await decode("gemma4", [call, "<|tool_response>"], { prompt: GEMMA_PROMPT });
    expect(turn.encodedText).toBe(`${GEMMA_PROMPT}${call}`);
  });

  it("reads the response without a template it cannot use", async () => {
    const broken = { ...RESPONSE_TEMPLATES.qwen3, start_anchor: undefined };
    const turn = await decode(
      "qwen3",
      ['<think>Hm.</think><tool_call>{"name": "get_time", "arguments": {}}</tool_call>'],
      { path: "test-org/qwen3-fake", tokenizer: { response_template: broken } }
    );
    expect(turn.reasoning).toBe("Hm.");
    expect(turn.calls).toEqual([["get_time", {}]]);
    expect(turn.streamerOptions.skip_special_tokens).toBe(true);
  });

  it.each(SPLITS)(
    "loses only a call whose opening tag leaves the name out, %s",
    async (_, split) => {
      const { qwen35 } = RESPONSE_TEMPLATES;
      const template = {
        ...qwen35,
        fields: {
          ...qwen35.fields,
          tool_calls: {
            ...qwen35.fields.tool_calls,
            open_pattern: "<tool_call>\\s*(?:<function=(?P<name>[^>\\n]+)>)?",
            close_pattern: undefined,
            close: "</tool_call>",
          },
        },
      };
      const nameless = "<tool_call>\n<parameter=city>\nParis\n</parameter>\n</tool_call>";
      const turn = await decode("qwen35", split(`On it.${nameless}${XML_CALL}Bye.`), {
        tokenizer: { response_template: JSON.parse(JSON.stringify(template)) },
      });
      expect(turn.text).toBe("On it.Bye.");
      expect(turn.calls).toEqual([EXPECTED]);
    }
  );

  it("skips special tokens for a model that ships no template", async () => {
    const turn = await decode(undefined, ["Sunny."]);
    expect(turn.text).toBe("Sunny.");
    expect(turn.streamerOptions.skip_special_tokens).toBe(true);
  });
});

describe("HFT vision-language tool calling with a response_template", () => {
  it("reads the response by the template", async () => {
    const model = {
      model_id: "hft-response-template-vl",
      provider: "HF_TRANSFORMERS_ONNX",
      provider_config: { model_path: "test-org/templated-vl", pipeline: "image-text-to-text" },
    } as never;
    const fake = fakeVisionModel();
    Object.assign(
      (fake.vlm as { tokenizer: object }).tokenizer,
      responseTemplateFields(sdk, RESPONSE_TEMPLATES.gemma4)
    );
    pipelines.set(getPipelineCacheKey(model), fake.vlm as never);
    fake.reply([
      "<|channel>thought\nNeed it.<channel|>",
      '<|tool_call>call:get_weather{city:<|"|>Paris<|"|>}<tool_call|>',
    ]);

    const events: StreamEvent<never>[] = [];
    const accumulator = accumulatingEmit<ToolCallingTaskOutput>();
    await HFT_ToolCalling(
      { model, prompt: "Weather?", tools, toolChoice: "auto" } as never,
      model,
      new AbortController().signal,
      (event) => {
        events.push(event as StreamEvent<never>);
        accumulator.emit(event);
      }
    );
    const streamer = fake.generated[0]!.streamer as { decode_kwargs: Record<string, unknown> };
    const turn = turnOf(events, accumulator.result(), streamer.decode_kwargs);
    expect(turn.reasoning).toBe("Need it.");
    expect(turn.text).toBe("");
    expect(turn.calls).toEqual([["get_weather", { city: "Paris" }]]);
    expect(turn.streamerOptions.skip_special_tokens).toBe(false);
  });
});
