/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { loadTransformersSDK } from "../../../../../providers/huggingface-transformers/src/ai/common/HFT_Pipeline";

type TransformersSDK = Awaited<ReturnType<typeof loadTransformersSDK>>;

const FUNCTION_CALL = {
  type: "function",
  function: { name: "{name}", arguments: "{content}" },
};

/** The `response_template` each of these model families ships in its `tokenizer_config.json`. */
export const RESPONSE_TEMPLATES = {
  qwen3: {
    defaults: { role: "assistant" },
    start_anchor: "<|im_start|>assistant\n",
    fields: {
      reasoning_content: { open: "<think>", close: "</think>", content: "text" },
      tool_calls: {
        open_pattern: "\\s*<tool_call>",
        close: "</tool_call>",
        repeats: true,
        content: "json",
        transform: { type: "function", function: "{content}" },
      },
      content: {
        close_pattern: "\\s*(?:<\\|im_end\\|>|<\\|endoftext\\|>|<\\|eot_id\\|>)",
        content: "text",
      },
    },
  },
  qwen35: {
    defaults: { role: "assistant" },
    start_anchor: "<|im_start|>assistant\n",
    fields: {
      reasoning_content: { open: "<think>", close: "</think>", content: "text" },
      tool_calls: {
        open_pattern: "\\s*<tool_call>\\s*<function=(?P<name>[^>\\n]+)>",
        close_pattern: "</function>\\s*</tool_call>",
        repeats: true,
        content: "xml-inline",
        content_args: {
          tag_pattern: "<parameter=(?P<key>[^>\\n]+)>\\s*(?P<value>.*?)\\s*</parameter>",
        },
        transform: FUNCTION_CALL,
      },
      content: { close_pattern: "\\s*(?:<\\|im_end\\|>|<\\|endoftext\\|>)", content: "text" },
    },
  },
  lfm3: {
    defaults: { role: "assistant" },
    start_anchor_pattern: "<\\|im_start\\|>assistant\\n",
    fields: {
      reasoning_content: {
        open_pattern: "<think>\\n?",
        close_pattern: "</think>\\s*",
        content: "text",
      },
      tool_calls: {
        open_pattern: "<tool_call>\\s*<function=(?P<name>[^\\n>]+)>",
        close_pattern: "</tool_call>\\s*",
        repeats: true,
        content: "xml-inline",
        content_args: {
          tag_pattern:
            "<parameter=(?P<key>[^>\\n]+)>\\n?(?P<value>.*?)\\n?</parameter>(?=\\s*(?:<parameter=|</function>\\s*\\Z|\\Z))",
          value_parser: { name: "text", args: { strip: false } },
        },
        transform: FUNCTION_CALL,
      },
      content: { close_pattern: "<\\|im_end\\|>\\s*", content: "text" },
    },
  },
  gemma4: {
    defaults: { role: "assistant" },
    start_anchor: ["<|turn>model\n", "<tool_response|>"],
    fields: {
      reasoning_content: { open: "<|channel>thought\n", close: "<channel|>", content: "text" },
      tool_calls: {
        open_pattern: "<\\|tool_call>call:(?P<name>\\w+)",
        close: "<tool_call|>",
        repeats: true,
        content: "json",
        content_args: { unquoted_keys: true, string_delims: [['<|"|>', '<|"|>']] },
        transform: FUNCTION_CALL,
      },
      content: { close: ["<turn|>", "<|tool_response>", "<eos>"], content: "text" },
    },
  },
  /** Describes no thinking, as Qwen2.5's and Granite's do not. */
  qwen25: {
    defaults: { role: "assistant" },
    start_anchor: "<|im_start|>assistant\n",
    fields: {
      tool_calls: {
        open_pattern: "\\s*<tool_call>",
        close: "</tool_call>",
        repeats: true,
        content: "json",
        transform: { type: "function", function: "{content}" },
      },
      content: { close_pattern: "\\s*(?:<\\|im_end\\|>|<\\|endoftext\\|>)", content: "text" },
    },
  },
  /** One region holds every call of the turn. */
  lfm2vl: {
    defaults: { role: "assistant" },
    start_anchor: "<|im_start|>assistant\n",
    fields: {
      tool_calls: {
        open: "<|tool_call_start|>",
        close: "<|tool_call_end|>",
        content: "python-call-list",
        transform_each: true,
        transform: {
          type: "function",
          function: { name: "{name}", arguments: "{arguments}" },
        },
      },
      content: { close: "<|im_end|>", content: "text" },
    },
  },
  /** Marks no call: whatever opens like a call's JSON is one. */
  llama32: {
    defaults: { role: "assistant" },
    start_anchor: "<|start_header_id|>assistant<|end_header_id|>\n\n",
    fields: {
      content: { close: ["<|eot_id|>", "<|eom_id|>"], content: "text" },
      tool_calls: {
        open_pattern: '(?:<\\|python_tag\\|>)?\\s*(?=\\{\\s*"name"\\s*:)',
        close_pattern: '\\s*;\\s*(?=\\{\\s*"name"\\s*:)|(?=<\\|eom_id\\|>|<\\|eot_id\\|>)',
        repeats: true,
        content: "json",
        transform: {
          type: "function",
          function: { name: "{content.name}", arguments: "{content.parameters}" },
        },
      },
    },
  },
} as const;

export const SPECIAL_TOKENS = [
  "<|im_start|>",
  "<|im_end|>",
  "<|endoftext|>",
  "<|channel>",
  "<channel|>",
  "<|tool_call>",
  "<tool_call|>",
  "<|tool_response>",
  '<|"|>',
  "<turn|>",
  "<eos>",
  "<|eot_id|>",
  "<|eom_id|>",
  "<|python_tag|>",
] as const;

/**
 * What a tokenizer that ships `template` has beside the encoding: the template,
 * its special tokens, and the Transformers.js parser itself, so a test reads a
 * response through the code a real model's goes through.
 */
export function responseTemplateFields(sdk: TransformersSDK, template: object): object {
  const { get_response_parser, parse_response, _decode_sequences } = sdk.PreTrainedTokenizer
    .prototype as unknown as Record<string, unknown>;
  return {
    response_template: template,
    all_special_tokens: [...SPECIAL_TOKENS],
    get_response_parser,
    parse_response,
    _decode_sequences,
  };
}
