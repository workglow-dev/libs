/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { PreTrainedTokenizer } from "@huggingface/transformers";
import type { ToolCall } from "@workglow/ai/provider-utils";
import { parseToolCalls } from "@workglow/ai/provider-utils";
import { getLogger } from "@workglow/util/worker";
import type { HftTemplateTool } from "./HFT_ToolCalling";

type HftResponseParser = ReturnType<PreTrainedTokenizer["get_response_parser"]>;
type HftResponseEvent = HftResponseParser["initial_events"][number];

/** Emits one routed piece of a generation. */
export type HftDeltaEmit = (event: {
  type: "text-delta";
  port: "text" | "reasoning";
  textDelta: string;
}) => void;

/** Routes decoded text to the ports it belongs on. */
export interface HftDeltaRouter {
  readonly feed: (delta: string) => void;
  readonly flush: () => void;
  /** The answer as generated, without the model's thinking. */
  readonly answerText: () => string;
}

export interface HftResponseRouter extends HftDeltaRouter {
  /**
   * The calls the model made, complete after `flush`. `undefined` when it wrote
   * nothing the template recognizes as a call, which leaves the answer text to
   * be searched for one written some other way.
   */
  readonly toolCalls: () => ReadonlyArray<ToolCall> | undefined;
}

const TOOL_CALLS = "tool_calls";
const REASONING = "reasoning_content";
const CONTENT = "content";

/**
 * Fed after the last piece of a generation. A delimiter written as a pattern
 * (`</tool_call>\s*`) is not matched while more text could extend it, so at the
 * very end it would be indistinguishable from one that never came. One more
 * character settles it, and a region still holding that character was cut off.
 */
const END_OF_TEXT = "\uFFFF";

/** Content parsers that read whatever is there, so half a body looks like a whole one. */
const LENIENT_PARSERS: ReadonlySet<string> = new Set(["xml-inline", "kv-lines"]);

/**
 * Tags the content router reads itself, for a template that does not describe
 * them. Some tokenizers mark them special, and they must reach it.
 */
const ROUTED_TAGS: ReadonlySet<string> = new Set([
  "<think>",
  "</think>",
  "<tool_call>",
  "</tool_call>",
]);

type TemplateField = Record<string, unknown>;

interface CompiledTemplate {
  /** Finds the regions and hands each one over as written, parsing none of them. */
  readonly regions: object;
  readonly describesThinking: boolean;
  /** The template that parses the body of one tool call, given what its delimiters captured. */
  readonly callTemplate: (captures: Record<string, unknown>) => object;
  readonly lenient: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Every `{name}` (or `{name.path}`) a transform reads, by its first segment. */
function placeholderRoots(transform: unknown, into: Set<string> = new Set()): Set<string> {
  if (typeof transform === "string") {
    const root = /^\{(\w+)(?:\.\w+)*\}$/.exec(transform)?.[1];
    if (root !== undefined) into.add(root);
  } else if (typeof transform === "object" && transform !== null) {
    for (const value of Object.values(transform)) placeholderRoots(value, into);
  }
  return into;
}

/** The names a field's delimiters capture and its transform reads. */
function capturedNames(field: TemplateField): string[] {
  const patterns = [field.open_pattern, field.close_pattern].filter(
    (pattern): pattern is string => typeof pattern === "string"
  );
  const captured = new Set(
    patterns.flatMap((pattern) => [...pattern.matchAll(/\(\?P?<(\w+)>/g)].map((m) => m[1]!))
  );
  return [...placeholderRoots(field.transform)].filter((name) => captured.has(name));
}

function substitute(transform: unknown, values: Record<string, unknown>): unknown {
  if (typeof transform === "string") {
    const name = /^\{(\w+)\}$/.exec(transform)?.[1];
    return name !== undefined && Object.hasOwn(values, name) ? values[name] : transform;
  }
  if (Array.isArray(transform)) return transform.map((value) => substitute(value, values));
  if (!isRecord(transform)) return transform;
  return Object.fromEntries(
    Object.entries(transform).map(([key, value]) => [key, substitute(value, values)])
  );
}

const compiledTemplates = new WeakMap<object, CompiledTemplate>();

/**
 * Splits a response template in two: one that only finds the regions, and one
 * that parses a tool call's body. Transformers.js parses a region as it closes
 * and throws when it cannot, which loses every event of that step and leaves the
 * parser stuck, so one malformed call would take the rest of the turn with it.
 */
function compileTemplate(template: object): CompiledTemplate | undefined {
  const cached = compiledTemplates.get(template);
  if (cached !== undefined) return cached;

  const { start_anchor, start_anchor_pattern, fields } = template as Record<string, unknown>;
  // Without a content field the answer has nowhere to go and would be dropped.
  if (!isRecord(fields) || !isRecord(fields[CONTENT])) return undefined;
  const anchor =
    start_anchor === undefined
      ? { start_anchor_pattern }
      : { start_anchor, ...(start_anchor_pattern === undefined ? {} : { start_anchor_pattern }) };

  const regions = {
    ...anchor,
    fields: Object.fromEntries(
      Object.entries(fields as Record<string, TemplateField>).map(([name, field]) => {
        const { open, open_pattern, close, close_pattern } = field;
        const delimiters = Object.fromEntries(
          Object.entries({ open, open_pattern, close, close_pattern }).filter(
            ([, value]) => value !== undefined
          )
        );
        return [
          name,
          {
            ...delimiters,
            content: "text",
            content_args: { strip: false },
            repeats: true,
            transform: {
              body: "{content}",
              captures: Object.fromEntries(capturedNames(field).map((key) => [key, `{${key}}`])),
            },
          },
        ];
      })
    ),
  };

  const call = (fields[TOOL_CALLS] ?? {}) as TemplateField;
  const { content, content_args, transform, transform_each } = call;
  const compiled: CompiledTemplate = {
    regions,
    describesThinking: isRecord(fields[REASONING]),
    lenient: LENIENT_PARSERS.has(String(content)),
    callTemplate: (captures) => ({
      ...anchor,
      fields: {
        [TOOL_CALLS]: {
          content,
          ...(content_args === undefined ? {} : { content_args }),
          ...(transform === undefined ? {} : { transform: substitute(transform, captures) }),
          ...(transform_each === undefined ? {} : { transform_each }),
        },
      },
    }),
  };
  compiledTemplates.set(template, compiled);
  return compiled;
}

const specialTokenPatterns = new WeakMap<object, RegExp>();

/**
 * Matches the special tokens a decode that skips them would have left out. The
 * template needs them kept (Gemma 4 opens a tool call with one), but any it does
 * not consume is no part of the answer.
 */
function specialTokenPattern(tokenizer: PreTrainedTokenizer): RegExp {
  let pattern = specialTokenPatterns.get(tokenizer);
  if (pattern === undefined) {
    const tokens = (tokenizer.all_special_tokens ?? [])
      .filter((token) => token.length > 0 && !ROUTED_TAGS.has(token))
      .sort((a, b) => b.length - a.length)
      .map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    pattern = new RegExp(tokens.length > 0 ? tokens.join("|") : "(?!)", "g");
    specialTokenPatterns.set(tokenizer, pattern);
  }
  return pattern;
}

/** `text` without the special token it ends with, if it ends with one. */
export function withoutFinalSpecialToken(tokenizer: PreTrainedTokenizer, text: string): string {
  const last = [...text.matchAll(specialTokenPattern(tokenizer))].at(-1);
  return last !== undefined && last.index + last[0].length === text.length
    ? text.slice(0, last.index)
    : text;
}

function callArguments(fn: Record<string, unknown>): Record<string, unknown> {
  const raw = fn.arguments ?? fn.parameters ?? {};
  const args: unknown = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!isRecord(args)) throw new Error("tool call arguments are not an object");
  return args;
}

function toToolCalls(value: unknown): ToolCall[] {
  return (Array.isArray(value) ? value : [value]).map((entry) => {
    const fn = isRecord(entry) && isRecord(entry.function) ? entry.function : undefined;
    if (fn === undefined) throw new Error("tool call has no function");
    return {
      id: null,
      name: typeof fn.name === "string" ? fn.name : "",
      arguments: callArguments(fn),
    };
  });
}

/**
 * The end of the prompt the parser is still holding, in case it opens a
 * delimiter (`\s*<tool_call>` can start at any trailing newline). It is released
 * with the first generated text, where nothing tells it from the model's own.
 * Ending a second parser there shows what that is.
 */
function heldPromptText(parser: HftResponseParser): string {
  return parser
    .finalize()[1]
    .map((event) => (event.type === "region_chunk" ? event.text : ""))
    .join("");
}

/**
 * Routes a generation by the `response_template` the model ships: its own
 * description of how it writes thinking, an answer and tool calls. Returns
 * `undefined` when the tokenizer has none that can be used.
 *
 * `feed` takes text decoded WITH special tokens. `createContentRouter` builds
 * the router the answer still goes through, told whether the generation starts
 * inside a `<think>` block the template says nothing about: a template that
 * describes only the answer does not stop the model from thinking.
 *
 * A call the template cannot read is offered to the parser for `family`, and
 * dropped if that fails too. So is one cut off before it was finished, when its
 * format would read the missing half as arguments never given.
 */
export function createHftResponseRouter(options: {
  readonly tokenizer: PreTrainedTokenizer;
  readonly prompt: string;
  readonly tools: ReadonlyArray<HftTemplateTool>;
  readonly family: string | null;
  readonly emit: HftDeltaEmit;
  readonly createContentRouter: (startInside: boolean) => HftDeltaRouter;
}): HftResponseRouter | undefined {
  const { tokenizer, prompt, family, emit } = options;
  const template: unknown = tokenizer.response_template;
  if (!isRecord(template)) return undefined;

  const tools = [...options.tools];
  let compiled: CompiledTemplate;
  let parser: HftResponseParser | undefined;
  let held: string;
  try {
    const result = compileTemplate(template);
    if (result === undefined) return undefined;
    compiled = result;
    const parserOptions = { prefix: prompt, response_template: compiled.regions };
    parser = tokenizer.get_response_parser(parserOptions);
    held = heldPromptText(tokenizer.get_response_parser(parserOptions));
  } catch (error) {
    getLogger().warn("HFT: response_template not usable; reading the response without it", {
      error: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }

  const special = specialTokenPattern(tokenizer);
  const visible = (text: string): string => text.replaceAll(END_OF_TEXT, "").replace(special, "");
  const content = options.createContentRouter(
    !compiled.describesThinking && prompt.trimEnd().endsWith("<think>")
  );
  const calls: ToolCall[] = [];
  let sawCall = false;
  let flushed = false;

  const readCall = (region: { body: string; captures: Record<string, unknown> }): void => {
    sawCall = true;
    const cutOff = region.body.endsWith(END_OF_TEXT);
    const written = cutOff ? region.body.slice(0, -END_OF_TEXT.length) : region.body;
    // A special token at the end means the model stopped of its own accord and
    // only left the closing tag out.
    const body = cutOff ? withoutFinalSpecialToken(tokenizer, written) : written;
    const truncated = cutOff && body === written;
    try {
      if (truncated && compiled.lenient) throw new Error("tool call was cut off");
      const message = tokenizer.parse_response(
        // An empty body never opens a region, and to a format where it means "no
        // arguments" a space means the same.
        body || " ",
        { prefix: "", tools, response_template: compiled.callTemplate(region.captures) }
      ) as Record<string, unknown>;
      calls.push(...toToolCalls(message[TOOL_CALLS]));
    } catch (error) {
      const recovered = truncated ? [] : parseToolCalls(body, { parser: family }).tool_calls;
      if (recovered.length > 0) {
        calls.push(...recovered);
        return;
      }
      getLogger().warn("HFT: dropped a tool call that could not be read", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const route = (events: ReadonlyArray<HftResponseEvent>): void => {
    for (const event of events) {
      if (event.type === "region_chunk") {
        if (event.field !== CONTENT && event.field !== REASONING) continue;
        const generated = event.text.startsWith(held) ? event.text.slice(held.length) : event.text;
        held = "";
        const text = visible(generated);
        if (text.length === 0) continue;
        if (event.field === CONTENT) content.feed(text);
        else emit({ type: "text-delta", port: "reasoning", textDelta: text });
      } else if (event.field === TOOL_CALLS) {
        // Whitespace held from the prompt went into the call's opening tag.
        held = "";
        if (event.type === "region_close") readCall(event.value);
      }
    }
  };

  // Text the prompt already holds is not output, so `initial_events` are not
  // routed; the parser keeps the region they left open.
  return {
    feed: (delta) => {
      if (parser === undefined) {
        content.feed(visible(delta));
        return;
      }
      let events: HftResponseEvent[];
      try {
        events = parser.feed(delta);
      } catch (error) {
        getLogger().warn("HFT: response_template failed; reading the rest without it", {
          error: error instanceof Error ? error.message : String(error),
        });
        parser = undefined;
        content.feed(visible(delta));
        return;
      }
      route(events);
    },
    flush: () => {
      if (flushed) return;
      flushed = true;
      try {
        if (parser !== undefined) {
          route(parser.feed(END_OF_TEXT));
          route(parser.finalize()[1]);
        }
      } catch (error) {
        getLogger().warn("HFT: response_template failed at the end of the response", {
          error: error instanceof Error ? error.message : String(error),
        });
      } finally {
        content.flush();
      }
    },
    answerText: content.answerText,
    toolCalls: () => (sawCall ? calls : undefined),
  };
}
