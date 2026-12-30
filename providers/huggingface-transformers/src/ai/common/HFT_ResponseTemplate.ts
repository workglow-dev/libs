/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { PreTrainedTokenizer } from "@huggingface/transformers";
import type { ToolCall } from "@workglow/ai/provider-utils";
import { parseToolCalls, tryParseJson } from "@workglow/ai/provider-utils";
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
const CONTENT = "content";

/** The names Transformers.js takes for a message's thinking. */
const REASONING_FIELDS: ReadonlySet<string> = new Set([
  "reasoning_content",
  "thinking",
  "reasoning",
]);

/**
 * Fed after the last piece of a generation. A delimiter written as a pattern
 * (`</tool_call>\s*`) is not matched while more text could extend it, so at the
 * very end it would be indistinguishable from one that never came. One more
 * character settles it, and a region still holding that character was cut off.
 */
const END_OF_TEXT = "\uFFFF";

/**
 * Content parsers that take what they recognize and pass over the rest, so half a
 * body looks like a whole one. A call one of them reads is held to its whole body.
 */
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
  /** Parses the text of one tool call, from its opening delimiter to the end of its body. */
  readonly call: object;
  /** A call's delimiters, where the template gives them as literal text. */
  readonly callOpening: string;
  readonly callClosing: string;
  /** Whether a call takes something from its closing delimiter, which `call` then needs too. */
  readonly readsClosing: boolean;
  readonly lenient: LenientFormat | undefined;
}

interface LenientFormat {
  /** `call` with every argument left as text, for one its value parser rejects. */
  readonly textCall: object;
  /** Whether the content parser would pass over some of `body`, where it does not throw itself. */
  readonly passesOver: (body: string) => boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `pattern` with everything it matches captured as `name`. */
function capturing(name: string, pattern: string): string {
  // Inline flags are only allowed at the start of a pattern.
  const flags = /^(?:\(\?[a-zA-Z]+\))*/.exec(pattern)![0];
  // The added group comes first, so a reference by number moves up one. Every
  // escape is matched, so that the digit after an escaped backslash is not one.
  const shifted = pattern
    .slice(flags.length)
    .replace(/\\(?:([1-9]\d?)|[\s\S])/g, (escape, group?: string) =>
      group === undefined ? escape : `\\${Number(group) + 1}`
    );
  return `${flags}(?P<${name}>${shifted})`;
}

/** A tag pattern of the usual shape: literal text, the key, the value, then the closing tag. */
const TAG_PATTERN =
  /^(?:\\s\*)?([^()|]+)(\(\?P?<key>[^()]+\)[^()|]*)\(\?P?<value>(\.|\[\\s\\S\])([*+]\??)\)([\s\S]+)$/;

/**
 * `pattern` for a body that has to be tags and nothing else. Transformers.js
 * throws on a match without a key, which is what a character outside every tag is.
 *
 * A value may hold a closing tag, so it ends only at one that another parameter or
 * the end of the body follows. It may not hold an opening one: that is as likely
 * the next parameter, or the next call's, as text of its own.
 */
function wholeBodyPattern(pattern: string): string {
  const parts = TAG_PATTERN.exec(pattern);
  if (parts === null) return `${pattern}|\\S`;
  const [, open, key, any, quantifier, close] = parts;
  const value = `(?P<value>(?:(?!${open})${any})${quantifier})`;
  return `${open}${key}${value}(?:${close})(?=\\s*(?:${open}|\\Z))|\\S`;
}

/** `call`, whose content parser is a lenient one, made to reject a body it does not read whole. */
function compileLenient(call: TemplateField): { call: TemplateField; lenient: LenientFormat } {
  const args = isRecord(call.content_args) ? { ...call.content_args } : {};
  if (typeof args.tag_pattern === "string") args.tag_pattern = wholeBodyPattern(args.tag_pattern);
  const { value_parser: _valueParser, ...textArgs } = args;
  const lineSeparator = typeof args.line_sep === "string" ? args.line_sep : "\n";
  const keySeparator = typeof args.kv_sep === "string" ? args.kv_sep : ":";
  return {
    call: { ...call, content_args: args },
    lenient: {
      textCall: { ...call, content_args: textArgs },
      passesOver: (body) =>
        call.content === "kv-lines" &&
        body
          .split(lineSeparator)
          .some((line) => line.trim().length > 0 && !line.includes(keySeparator)),
    },
  };
}

/** `body` without the `</function>` that some templates leave to it. */
function withoutFunctionEnd(body: string): string {
  const trimmed = body.trimEnd();
  return trimmed.endsWith("</function>") ? trimmed.slice(0, -"</function>".length) : body;
}

const NAMED_GROUP = /\(\?P?<(?![=!])/;

const compiledTemplates = new WeakMap<object, CompiledTemplate>();

/**
 * Splits a response template in two: one that only finds the regions, and one
 * that parses a tool call's body. Transformers.js parses a region as it closes
 * and throws when it cannot, which loses every event of that step and leaves the
 * parser stuck, so one malformed call would take the rest of the turn with it.
 *
 * The first part reads nothing a call can leave out. A capture that did not take
 * part in the match throws just as a bad body does, so a call is handed over with
 * its opening delimiter and the second part reads the captures from that.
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
        const captures = name === TOOL_CALLS && typeof open_pattern === "string";
        const closes = name === TOOL_CALLS && typeof close_pattern === "string";
        const delimiters = Object.fromEntries(
          Object.entries({
            open,
            open_pattern: captures ? capturing("opening", open_pattern) : open_pattern,
            close,
            // Every region ends in a match, so the capture is always filled in.
            close_pattern: closes
              ? capturing("closing", `(?:${close_pattern})|${END_OF_TEXT}`)
              : close_pattern,
          }).filter(([, value]) => value !== undefined)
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
              ...(captures ? { opening: "{opening}" } : {}),
              ...(closes ? { closing: "{closing}" } : {}),
            },
          },
        ];
      })
    ),
  };

  const {
    close,
    close_pattern: closePattern,
    repeats: _repeats,
    ...field
  } = (fields[TOOL_CALLS] ?? {}) as TemplateField;
  const readsClosing = typeof closePattern === "string" && NAMED_GROUP.test(closePattern);
  if (readsClosing) field.close_pattern = closePattern;
  const { call, lenient } = LENIENT_PARSERS.has(String(field.content))
    ? compileLenient(field)
    : { call: field, lenient: undefined };
  const literal = (delimiter: unknown): string => {
    const text: unknown = Array.isArray(delimiter) ? delimiter[0] : delimiter;
    return typeof text === "string" ? text : "";
  };
  const callTemplate = (toolCalls: object): object => ({
    ...anchor,
    fields: { [TOOL_CALLS]: toolCalls },
  });
  const compiled: CompiledTemplate = {
    regions,
    describesThinking: Object.keys(fields).some((name) => REASONING_FIELDS.has(name)),
    lenient: lenient && { ...lenient, textCall: callTemplate(lenient.textCall) },
    call: callTemplate(call),
    callOpening: literal(field.open),
    callClosing: literal(close),
    readsClosing,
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

function parameterSchemas(tool: HftTemplateTool): Record<string, unknown> {
  const { properties } = tool.function.parameters as { readonly properties?: unknown };
  return isRecord(properties) ? properties : {};
}

/** The types a parameter's schema names, read as Transformers.js reads them to cast an argument. */
function schemaTypes(schema: unknown): ReadonlyArray<unknown> {
  if (!isRecord(schema)) return [];
  const unions = [schema.anyOf, schema.oneOf].filter(Array.isArray).flat();
  return [schema.type, ...unions.map(schemaTypes), schema.nullable ? "null" : []].flat();
}

/** The types a plain-text format writes as JSON, there being no other way to write them. */
const WRITTEN_AS_JSON: ReadonlySet<unknown> = new Set(["null", "object", "array"]);

/**
 * The tools by which a call's arguments are cast to their types. A parameter that
 * accepts a string takes the one the model wrote as it stands: casting `"02139"`
 * for a string or an integer makes it 2139. A format of plain text (`untyped`)
 * has no quotes to tell a string by, so there it is still read as null, an object
 * or an array where it is one.
 */
function castingTools(tools: ReadonlyArray<HftTemplateTool>, untyped: boolean): HftTemplateTool[] {
  return tools.map((tool) => {
    const properties = Object.fromEntries(
      Object.entries(parameterSchemas(tool)).flatMap(([name, schema]) => {
        const types = schemaTypes(schema);
        if (!types.includes("string")) return [[name, schema]];
        const type = untyped ? types.filter((candidate) => WRITTEN_AS_JSON.has(candidate)) : [];
        return type.length > 0 ? [[name, { type }]] : [];
      })
    );
    const parameters = { type: "object", properties } as HftTemplateTool["function"]["parameters"];
    return { ...tool, function: { ...tool.function, parameters } };
  });
}

/**
 * `call` without the `params` some models (LFM2 and LFM3 among them) put all of
 * a call's arguments in, unless the tool does take a parameter of that name.
 */
function withoutParamsWrapper(call: ToolCall, tools: ReadonlyArray<HftTemplateTool>): ToolCall {
  const { params, ...others } = call.arguments;
  if (params === undefined || Object.keys(others).length > 0) return call;
  const tool = tools.find((candidate) => candidate.function.name === call.name);
  if (tool === undefined || Object.hasOwn(parameterSchemas(tool), "params")) return call;
  const args = typeof params === "string" ? tryParseJson(params) : params;
  return isRecord(args) ? { ...call, arguments: args } : call;
}

/** The tags `body` was closed by, which a region leaves out: those `opening` opened. */
function closingTags(opening: string, body: string): string {
  const closesFunction = opening.includes("<function=") && !body.trimEnd().endsWith("</function>");
  return `${closesFunction ? "</function>" : ""}${
    opening.includes("<tool_call>") ? "</tool_call>" : ""
  }`;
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
 * A call the template cannot read is offered to the parser for `family`, first by
 * itself and then with what follows it, and dropped if that fails too. One in a
 * format read by a lenient parser is not: the family parsers are as lenient, and
 * would run it with the arguments they made out. It is read again with what
 * follows it by the template alone, and dropped if it was cut off before it was
 * finished, when the missing half would pass for arguments never given.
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

  const { tools } = options;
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
  const castBy = castingTools(tools, compiled.lenient !== undefined);
  const calls: ToolCall[] = [];
  /** A finished call nothing could read, with the text after it, and the tag that ended it. */
  let unread: { readonly opening: string; body: string; readonly end: string } | undefined;
  let sawCall = false;
  let flushed = false;

  const readByTemplate = (template: object, markup: string): ToolCall[] => {
    const message = tokenizer.parse_response(markup, {
      prefix: "",
      tools: castBy,
      response_template: template,
    }) as Record<string, unknown>;
    return toToolCalls(message[TOOL_CALLS]).map((call) => withoutParamsWrapper(call, tools));
  };

  /** Reads the whole of `body`, or throws. */
  const readBody = (opening: string, body: string, closing: string): ToolCall[] => {
    const { lenient } = compiled;
    const end = compiled.readsClosing ? closing : "";
    if (lenient === undefined) return readByTemplate(compiled.call, `${opening}${body}${end}`);
    const inner = withoutFunctionEnd(body);
    if (lenient.passesOver(inner)) throw new Error("tool call holds text that is no argument");
    const markup = `${opening}${inner}${end}`;
    try {
      return readByTemplate(compiled.call, markup);
    } catch {
      return readByTemplate(lenient.textCall, markup);
    }
  };

  const recoverUnread = (call: NonNullable<typeof unread>): ReadonlyArray<ToolCall> => {
    if (compiled.lenient === undefined) {
      return parseToolCalls(`${call.opening}${call.body}`, { parser: family }).tool_calls;
    }
    const end = call.end.length > 0 ? call.body.lastIndexOf(call.end) : -1;
    if (end < 0) return [];
    try {
      return readBody(call.opening, call.body.slice(0, end), call.body.slice(end).trimEnd());
    } catch {
      return [];
    }
  };

  /**
   * A call ends at the first closing tag, which may be one its own arguments
   * quote. The rest of it then comes as text, so it is looked for again with that.
   */
  const settleUnread = (): void => {
    if (unread === undefined) return;
    const recovered = recoverUnread(unread);
    unread = undefined;
    if (recovered.length > 0) calls.push(...recovered);
    else getLogger().warn("HFT: dropped a tool call that could not be read");
  };

  const readCall = (region: { body: string; opening?: string; closing?: string }): void => {
    const generated = `${region.body}${region.closing ?? ""}`;
    const cutOff = generated.endsWith(END_OF_TEXT);
    const written = region.body.replace(END_OF_TEXT, "");
    // A special token at the end means the model stopped of its own accord and
    // only left the closing tag out.
    const body = cutOff ? withoutFinalSpecialToken(tokenizer, written) : written;
    const truncated = cutOff && body === written;
    const opening = region.opening ?? compiled.callOpening;
    const markup = `${opening}${body}`;
    // Nothing marks a call in some formats (Llama 3.2's), so an answer that holds
    // JSON opens the same region as one, and only the tool it names tells.
    const unmarked = opening.trim().length === 0;
    const asText = `${opening}${generated}`;
    if (unmarked && !tools.some((tool) => markup.includes(JSON.stringify(tool.function.name)))) {
      content.feed(visible(asText));
      return;
    }
    let read: ToolCall[];
    try {
      if (truncated && compiled.lenient) throw new Error("tool call was cut off");
      read = readBody(opening, body, region.closing ?? "");
    } catch (error) {
      if (truncated) {
        getLogger().warn("HFT: dropped a tool call that was cut off", {
          error: error instanceof Error ? error.message : String(error),
        });
        sawCall = true;
        return;
      }
      if (compiled.lenient) {
        sawCall = true;
        settleUnread();
        const closing = region.closing ?? compiled.callClosing;
        // A call can close with several tags, and the text between them vary.
        const end = closing.slice(Math.max(closing.lastIndexOf("<"), 0)).trim();
        unread = { opening, body: `${body}${closing}`, end };
        return;
      }
      // Some family parsers read a call only between its tags.
      const tagged = `${markup}${closingTags(opening, body)}`;
      read = [...parseToolCalls(tagged, { parser: family }).tool_calls];
      if (read.length === 0) {
        if (unmarked) {
          content.feed(visible(asText));
          return;
        }
        sawCall = true;
        unread ??= { opening: "", body: "", end: "" };
        unread.body += tagged;
        return;
      }
    }
    sawCall = true;
    settleUnread();
    calls.push(...read);
  };

  const route = (events: ReadonlyArray<HftResponseEvent>): void => {
    for (const event of events) {
      if (event.type === "region_chunk") {
        if (event.field !== CONTENT && !REASONING_FIELDS.has(event.field)) continue;
        const generated = event.text.startsWith(held) ? event.text.slice(held.length) : event.text;
        held = "";
        const text = visible(generated);
        if (text.length === 0) continue;
        if (event.field !== CONTENT) {
          emit({ type: "text-delta", port: "reasoning", textDelta: text });
          continue;
        }
        if (unread !== undefined) unread.body += text;
        content.feed(text);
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
        settleUnread();
        content.flush();
      }
    },
    answerText: content.answerText,
    toolCalls: () => (sawCall ? calls : undefined),
  };
}
