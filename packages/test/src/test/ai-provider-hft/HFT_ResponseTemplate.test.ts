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
const LLAMA_PROMPT = "<|start_header_id|>assistant<|end_header_id|>\n\n";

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

/** Ways a streamer might split a response, down to one character at a time. */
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

  /** The template of `family` with its tool call field changed, as a tokenizer would hold it. */
  function withToolCalls(family: "qwen3" | "qwen35", changes: object): { tokenizer: object } {
    const { fields, ...template } = RESPONSE_TEMPLATES[family];
    const tool_calls = { ...fields.tool_calls, ...changes };
    const changed = { ...template, fields: { ...fields, tool_calls } };
    return { tokenizer: { response_template: JSON.parse(JSON.stringify(changed)) } };
  }

  describe("a format that marks no calls", () => {
    const llama = { prompt: LLAMA_PROMPT, path: "test-org/llama-3.2-fake" };

    it.each(SPLITS)("keeps an answer that opens like one, streamed %s", async (_, split) => {
      for (const answer of [
        'Here is the record: {"name": "Alice", "age": 3} Enjoy.',
        'Sure:\n```json\n[{"name": "Alice"}, {"name": "Bob"}]\n```\nThat is all.',
        '{"name": "get_weather", "description": "Look up the weather"} is a tool I have.',
        'Two: {"name": "Alice"}; {"name": "Bob"}',
      ]) {
        const turn = await decode("llama32", [...split(answer), "<|eot_id|>"], llama);
        expect(turn.text).toBe(answer);
        expect(turn.calls).toEqual([]);
      }
      const cut = 'Here: {"name": "Alice", "ag';
      expect((await decode("llama32", split(cut), llama)).text).toBe(cut);
    });

    it.each(SPLITS)("still reads its calls, streamed %s", async (_, split) => {
      const weather = '{"name": "get_weather", "parameters": {"city": "Paris", "days": "3"}}';
      const calls = `${weather}; {"name": "get_time", "parameters": {}}`;
      const turn = await decode("llama32", [...split(calls), "<|eot_id|>"], llama);
      expect(turn.calls).toEqual([
        ["get_weather", { city: "Paris", days: 3 }],
        ["get_time", {}],
      ]);
      expect(turn.text).toBe("");
    });

    it("drops one cut off, as it does where calls are marked", async () => {
      const turn = await decode("llama32", ['{"name": "get_weather", "parameters": {"ci'], llama);
      expect(turn.calls).toEqual([]);
      expect(turn.text).toBe("");
    });
  });

  describe("arguments a parameter also accepts as a string", () => {
    const properties = {
      code: { type: ["string", "integer"] },
      note: { anyOf: [{ type: "null" }, { type: "string" }] },
      tags: { type: ["string", "array"] },
      count: { type: "integer" },
    };
    const input = {
      tools: [{ name: "ship", description: "Ship", inputSchema: { type: "object", properties } }],
    } as never;

    it("arrive as the string the model wrote", async () => {
      const args = '{"code": "02139", "note": "null", "tags": "[1]", "count": "2"}';
      const call = `<tool_call>{"name": "ship", "arguments": ${args}}</tool_call>`;
      const turn = await decode("qwen3", [call], { input });
      expect(turn.calls).toEqual([
        ["ship", { code: "02139", note: "null", tags: "[1]", count: 2 }],
      ]);
    });

    it("are read as JSON only where the format has no other way to write it", async () => {
      const args = Object.entries({ code: "02139", note: "null", tags: '["a"]', count: "2" })
        .map(([name, value]) => `<parameter=${name}>${value}</parameter>`)
        .join("");
      const call = `<tool_call><function=ship>${args}</function></tool_call>`;
      const turn = await decode("qwen35", [call], { input });
      expect(turn.calls).toEqual([["ship", { code: "02139", note: null, tags: ["a"], count: 2 }]]);
    });
  });

  it.each(SPLITS)("reads a call that quotes its closing tag, streamed %s", async (_, split) => {
    const quoting =
      '<tool_call>{"name": "get_weather", "arguments": {"city": "a </tool_call> b"}}</tool_call>';
    const after = '<tool_call>{"name": "get_time", "arguments": {}}</tool_call>';
    const turn = await decode("qwen3", [...split(`${quoting}\n${after}`), "<|im_end|>"], {
      path: "test-org/qwen3-fake",
    });
    expect(turn.calls).toEqual([
      ["get_weather", { city: "a </tool_call> b" }],
      ["get_time", {}],
    ]);
  });

  it("unwraps arguments the model put in `params`", async () => {
    const xml =
      '<tool_call><function=get_weather><parameter=params>{"city": "Paris"}</parameter></function></tool_call>';
    const python = '<|tool_call_start|>[get_weather(params={"city": "Paris"})]<|tool_call_end|>';
    const expected = [["get_weather", { city: "Paris" }]];
    expect((await decode("lfm3", [xml])).calls).toEqual(expected);
    expect((await decode("lfm2vl", [python])).calls).toEqual(expected);

    const properties = { params: { type: "object" } };
    const input = {
      tools: [
        { name: "get_weather", description: "", inputSchema: { type: "object", properties } },
      ],
    } as never;
    expect((await decode("lfm2vl", [python], { input })).calls).toEqual([
      ["get_weather", { params: { city: "Paris" } }],
    ]);
  });

  it.each(["thinking", "reasoning"])("reads thinking a template calls `%s`", async (name) => {
    const { reasoning_content, ...fields } = RESPONSE_TEMPLATES.qwen3.fields;
    const template = {
      ...RESPONSE_TEMPLATES.qwen3,
      fields: { [name]: reasoning_content, ...fields },
    };
    const turn = await decode("qwen3", ["Need it.</think>Sunny.<|im_end|>"], {
      prompt: `${QWEN_PROMPT}<think>\n`,
      tokenizer: { response_template: template },
    });
    expect(turn.reasoning).toBe("Need it.");
    expect(turn.text).toBe("Sunny.");
  });

  it.each(SPLITS)("reads a call named by its closing tag, streamed %s", async (_, split) => {
    const options = withToolCalls("qwen3", {
      close: undefined,
      close_pattern: "</tool_call:(?P<name>\\w+)>",
      transform: { type: "function", function: { name: "{name}", arguments: "{content}" } },
    });
    const call = '<tool_call>{"city": "Paris"}</tool_call:get_weather>';
    const turn = await decode("qwen3", split(`On it.${call}Bye.`), options);
    expect(turn.calls).toEqual([["get_weather", { city: "Paris" }]]);
    expect(turn.text).toBe("On it.Bye.");

    const cut = await decode("qwen3", split('On it.<tool_call>{"city": "Paris"}'), options);
    expect(cut.calls).toEqual([]);
    expect(cut.text).toBe("On it.");
  });

  it("reads a call whose opening pattern refers back to a group", async () => {
    const options = withToolCalls("qwen3", { open_pattern: "<(fn)><\\1>", close: "</fn>" });
    const call = '<fn><fn>{"name": "get_time", "arguments": {}}</fn>';
    const turn = await decode("qwen3", [`On it.${call}`], options);
    expect(turn.calls).toEqual([["get_time", {}]]);
    expect(turn.text).toBe("On it.");
  });

  it("reads an argument as text when the template's value parser rejects it", async () => {
    const { content_args } = RESPONSE_TEMPLATES.qwen35.fields.tool_calls;
    const turn = await decode(
      "qwen35",
      [
        "<tool_call>\n<function=get_weather>\n<parameter=city>\nParis\n</parameter>\n</function>\n</tool_call>",
      ],
      withToolCalls("qwen35", { content_args: { ...content_args, value_parser: { name: "int" } } })
    );
    expect(turn.calls).toEqual([["get_weather", { city: "Paris" }]]);
    expect(turn.text).toBe("");
  });

  describe("an XML call is run whole or not at all", () => {
    const writeFile = {
      name: "write_file",
      description: "Write a file",
      inputSchema: {
        type: "object",
        properties: { path: { type: "string" }, content: { type: "string" } },
        required: ["path"],
      },
    };
    const input = { tools: [...tools, writeFile] } as never;
    const FAMILIES = ["qwen35", "lfm3"] as const;
    // The family parsers read a call too, by rules of their own.
    const PATHS = ["test-org/templated", "test-org/qwen35-fake", "test-org/lfm3-fake"];
    const parameter = (name: string, value: string): string =>
      `<parameter=${name}>\n${value}\n</parameter>\n`;
    const call = (name: string, body: string): string =>
      `<tool_call>\n<function=${name}>\n${body}</function>\n</tool_call>`;
    const write = (content: string): string =>
      call("write_file", parameter("path", "a.txt") + parameter("content", content));

    async function expectCalls(
      response: string,
      split: (text: string) => string[],
      expected: ReadonlyArray<readonly [string, unknown]>,
      families: ReadonlyArray<Family> = FAMILIES
    ): Promise<void> {
      for (const family of families) {
        for (const path of PATHS) {
          const turn = await decode(family, split(`${response}<|im_end|>`), { input, path });
          expect(turn.calls, `${family} as ${path}`).toEqual(expected);
        }
      }
    }

    describe.each(SPLITS)("streamed %s", (_, split) => {
      it("reads a value that holds the closing tag of a parameter", async () => {
        const plugin =
          '<plugin>\n  <parameter name="a">1</parameter>\n  <parameter name="b">2</parameter>\n</plugin>';
        await expectCalls(write(plugin), split, [
          ["write_file", { path: "a.txt", content: plugin }],
        ]);
      });

      it("reads a value that quotes the closing tags of a call", async () => {
        for (const content of [
          "Calls end with </tool_call> tags.",
          "Calls end with </function></tool_call> tags.",
        ]) {
          await expectCalls(`${write(content)}\n${call("get_time", "")}`, split, [
            ["write_file", { path: "a.txt", content }],
            ["get_time", {}],
          ]);
          await expectCalls(`${write(content)}\nDone.`, split, [
            ["write_file", { path: "a.txt", content }],
          ]);
        }
      });

      it("does not take a second call's arguments for a first one left open", async () => {
        const open = `<tool_call>\n<function=get_weather>\n${parameter("city", "Paris")}</tool_call>\n`;
        const weather = call("get_weather", parameter("city", "Tokyo"));
        await expectCalls(open + weather, split, [], ["qwen35"]);
        await expectCalls(open + call("write_file", parameter("path", "x")), split, [], ["qwen35"]);
        // The value itself is left open, and the next closing tag is the second call's.
        const openValue =
          "<tool_call>\n<function=get_weather>\n<parameter=city>\nParis\n</tool_call>\n";
        await expectCalls(openValue + weather, split, [], ["qwen35"]);
        // LFM3's calls end at `</tool_call>` alone, so there each is read by itself.
        const both = [
          ["get_weather", { city: "Paris" }],
          ["get_weather", { city: "Tokyo" }],
        ] as const;
        await expectCalls(open + weather, split, both, ["lfm3"]);
        await expectCalls(openValue + weather, split, [both[1]], ["lfm3"]);
      });

      it("drops a call with a value that never closes, and keeps the ones around it", async () => {
        const unclosed = "<parameter=content>\nhello\n";
        const time = call("get_time", "");
        const last = call("write_file", parameter("path", "a.txt") + unclosed);
        await expectCalls(`${time}\n${last}\n${last}\n${XML_CALL}`, split, [
          ["get_time", {}],
          EXPECTED,
        ]);
        const first = call("write_file", unclosed + parameter("path", "a.txt"));
        await expectCalls(first, split, []);
      });

      it("drops a call holding text that belongs to no parameter", async () => {
        const path = parameter("path", "a.txt");
        await expectCalls(call("write_file", `${path}and more\n`), split, []);
        await expectCalls(call("write_file", '{"path": "a.txt"}\n'), split, []);
      });

      it("never runs a call that quotes a parameter as what the quote says", async () => {
        const quoted = `Write:\n${parameter("path", "b.txt")}${parameter("content", "x")}`;
        await expectCalls(write(quoted), split, []);
      });

      it("reads multi-line, empty and typed values", async () => {
        const content = "def f():\n    return a < b\n\n</function>\n# <parameter> & </param>";
        const days = parameter("days", "3") + parameter("metric", "false");
        await expectCalls(
          [
            write(content),
            write(""),
            "<tool_call><function=write_file><parameter=path>b</parameter><parameter=content></parameter></function></tool_call>",
            call("get_weather", parameter("city", "02139") + days),
          ].join("\n"),
          split,
          [
            ["write_file", { path: "a.txt", content }],
            ["write_file", { path: "a.txt", content: "" }],
            ["write_file", { path: "b", content: "" }],
            ["get_weather", { city: "02139", days: 3, metric: false }],
          ]
        );
      });
    });

    it("reads a long value in time that grows with its length", async () => {
      const content = '<parameter name="a">1</parameter>\n'.repeat(30_000) + "end";
      await expectCalls(write(content), (text) => [text], [
        ["write_file", { path: "a.txt", content }],
      ]);
    });

    it("holds a tag pattern of another shape to the same rule", async () => {
      const options = {
        input,
        ...withToolCalls("qwen35", {
          content_args: {
            tag_pattern: "(?i)<(parameter)=(?P<key>\\w+)>\\s*(?P<value>[^<]*?)\\s*</\\1>",
          },
        }),
      };
      const whole = await decode("qwen35", [write("hello")], options);
      expect(whole.calls).toEqual([["write_file", { path: "a.txt", content: "hello" }]]);
      const partial = await decode("qwen35", [write("a < b")], options);
      expect(partial.calls).toEqual([]);
    });
  });

  it("drops a call of `key: value` lines holding a line that is not one", async () => {
    const options = withToolCalls("qwen35", { content: "kv-lines", content_args: undefined });
    const call = (body: string): string =>
      `<tool_call>\n<function=get_weather>\n${body}\n</function>\n</tool_call>`;
    const turn = await decode(
      "qwen35",
      [call("city: Paris\nFrance\ndays: 3"), call("city: Tokyo\n\ndays: 3")],
      options
    );
    expect(turn.calls).toEqual([["get_weather", { city: "Tokyo", days: 3 }]]);
  });

  // A body that parses is complete, so a limit reached just before the closing
  // tag took nothing from the call.
  it.each([
    ["qwen3", '<tool_call>\n{"name": "get_weather", "arguments": {"city": "Paris", "days": 3}}\n'],
    ["llama32", '{"name": "get_weather", "parameters": {"city": "Paris", "days": 3}}'],
    ["gemma4", '<|tool_call>call:get_weather{city:<|"|>Paris<|"|>,days:3}'],
    ["lfm2vl", '<|tool_call_start|>[get_weather(city="Paris", days=3)]'],
    [
      "qwen35",
      "<tool_call>\n<function=get_weather>\n<parameter=city>\nParis\n</parameter>\n<parameter=days>\n3\n</parameter>\n",
    ],
  ] as const)("runs a %s call cut off anywhere whole or not at all", async (family, call) => {
    const prompts: Partial<Record<Family, string>> = {
      gemma4: GEMMA_PROMPT,
      llama32: LLAMA_PROMPT,
    };
    let ran = false;
    for (let end = 1; end <= call.length; end++) {
      const { calls } = await decode(family, [call.slice(0, end)], { prompt: prompts[family] });
      ran = calls.length > 0;
      if (ran) {
        expect(calls, call.slice(0, end)).toEqual([["get_weather", { city: "Paris", days: 3 }]]);
      }
    }
    // XML reads half a body as readily as a whole one, so there none is run.
    expect(ran).toBe(family !== "qwen35");
  });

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
