/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ScriptedReply, WireTurn } from "@workglow/test-contract/ai-provider";
import { runToolTurnConformance } from "@workglow/test-contract/ai-provider";
import {
  clearPipelineCache,
  getPipelineCacheKey,
  loadTransformersSDK,
  pipelines,
} from "../../../../../providers/huggingface-transformers/src/ai/common/HFT_Pipeline";
import { HFT_ToolCalling } from "../../../../../providers/huggingface-transformers/src/ai/common/HFT_ToolCalling";
import type { FakeRawImage } from "./fakeVisionModel";
import { fakeVisionModel, spyOnRawImageDecode } from "./fakeVisionModel";
import { RESPONSE_TEMPLATES, responseTemplateFields } from "./responseTemplates";

// "qwen" in the path selects the Hermes-style `<tool_call>` parser family.
const model = {
  model_id: "hft-conformance-qwen",
  provider: "HF_TRANSFORMERS_ONNX",
  provider_config: { model_path: "test-org/qwen-fake", pipeline: "text-generation" },
} as never;

/** The reply as a Qwen-style model decodes it: `<think>`, the answer, then `<tool_call>` markup. */
function decodedPieces(reply: ScriptedReply): string[] {
  const pieces: string[] = [];
  if (reply.reasoning !== undefined) pieces.push(`<think>${reply.reasoning}</think>`);
  if (reply.text !== undefined) pieces.push(reply.text);
  for (const call of reply.toolCalls ?? []) {
    pieces.push(
      `<tool_call>${JSON.stringify({ name: call.name, arguments: call.input })}</tool_call>`
    );
  }
  return pieces;
}

/** The reply as a Gemma 4 model decodes it, its regions marked with special tokens. */
function gemmaPieces(reply: ScriptedReply): string[] {
  const pieces: string[] = [];
  if (reply.reasoning !== undefined) {
    pieces.push("<|channel>", "thought\n", reply.reasoning, "<channel|>");
  }
  if (reply.text !== undefined) pieces.push(reply.text);
  for (const call of reply.toolCalls ?? []) {
    const args = JSON.stringify(call.input).replaceAll('"', '<|"|>');
    pieces.push("<|tool_call>", `call:${call.name}`, args, "<tool_call|>");
  }
  return [...pieces, reply.toolCalls?.length ? "<|tool_response>" : "<turn|>"];
}

/**
 * A pipeline that renders nothing and decodes the scripted reply. What the
 * provider hands `apply_chat_template` is the request: everything the model
 * would read is rendered from it.
 */
function scriptedPipeline(
  sent: unknown[],
  replies: ScriptedReply[],
  decoded: (reply: ScriptedReply) => string[] = decodedPieces,
  tokenizerFields: object = {}
): unknown {
  const tokenizer = Object.assign((text: string) => ({ input_ids: { dims: [1, text.length] } }), {
    all_special_ids: [] as number[],
    apply_chat_template: (messages: unknown) => {
      sent.push(JSON.parse(JSON.stringify(messages)));
      return "<user>question</user>\n<assistant>";
    },
    decode: () => "",
    ...tokenizerFields,
  });
  const hfModel = {
    generate: async (args: Record<string, any>) => {
      for (const piece of decoded(replies.shift() ?? {})) {
        args.streamer?.callback_function?.(piece);
      }
      return { dims: [1, args.input_ids.dims[1]] };
    },
  };
  const pipeline: any = async (prompt: string, opts: Record<string, unknown>) => {
    await hfModel.generate({ ...tokenizer(prompt), ...opts });
    return [{ generated_text: "" }];
  };
  pipeline.tokenizer = tokenizer;
  pipeline.model = hfModel;
  return pipeline;
}

function turns(request: unknown): WireTurn[] {
  return (request as Array<{ role: WireTurn["role"] }>).map((message) => ({
    role: message.role,
    body: message,
  }));
}

runToolTurnConformance({
  name: "HF Transformers",
  createHarness: async () => {
    await loadTransformersSDK();
    await clearPipelineCache();
    const sent: unknown[] = [];
    const replies: ScriptedReply[] = [];
    pipelines.set(getPipelineCacheKey(model), scriptedPipeline(sent, replies) as never);
    return {
      respond: (reply) => void replies.push(reply),
      run: (request, emit) =>
        HFT_ToolCalling(
          { model, toolChoice: "auto", ...request } as never,
          model,
          new AbortController().signal,
          emit as never
        ),
      sent: () => sent,
      dispose: () => clearPipelineCache(),
    };
  },
  turns,
  reasoningStream: "reasoning-port",
  reasoningReplay: { kind: "text" },
  toolResultImages: {
    kind: "text-only",
    reason:
      "the ONNX text-generation pipeline renders a chat template, which takes no images, so the result names the image in its place",
  },
});

// A model that ships a `response_template`, which is what its reply is read by:
// nothing in its path names a parser family.
const templatedModel = {
  model_id: "hft-conformance-templated",
  provider: "HF_TRANSFORMERS_ONNX",
  provider_config: { model_path: "test-org/templated-fake", pipeline: "text-generation" },
} as never;

runToolTurnConformance({
  name: "HF Transformers (response template)",
  createHarness: async () => {
    const sdk = await loadTransformersSDK();
    await clearPipelineCache();
    const sent: unknown[] = [];
    const replies: ScriptedReply[] = [];
    pipelines.set(
      getPipelineCacheKey(templatedModel),
      scriptedPipeline(
        sent,
        replies,
        gemmaPieces,
        responseTemplateFields(sdk, RESPONSE_TEMPLATES.gemma4)
      ) as never
    );
    return {
      respond: (reply) => void replies.push(reply),
      run: (request, emit) =>
        HFT_ToolCalling(
          { model: templatedModel, toolChoice: "auto", ...request } as never,
          templatedModel,
          new AbortController().signal,
          emit as never
        ),
      sent: () => sent,
      dispose: () => clearPipelineCache(),
    };
  },
  turns,
  reasoningStream: "reasoning-port",
  reasoningReplay: { kind: "text" },
  toolResultImages: {
    kind: "text-only",
    reason:
      "the ONNX text-generation pipeline renders a chat template, which takes no images, so the result names the image in its place",
  },
});

// A vision-language model of the same family, loaded as processor + model.
const vlmModel = {
  model_id: "hft-conformance-qwen-vl",
  provider: "HF_TRANSFORMERS_ONNX",
  provider_config: { model_path: "test-org/qwen-vl-fake", pipeline: "image-text-to-text" },
} as never;

/**
 * One request to a vision-language model is two things the run-fn hands over
 * separately: the messages it renders, with an `{ type: "image" }` placeholder
 * where each image goes, and the images it passes the processor beside the
 * rendered prompt. The processor expands each placeholder's image token, in
 * order, into the next image's features, so the request is read the same way:
 * each placeholder is given the image the processor received at that position.
 */
interface VisionRequest {
  readonly messages: ReadonlyArray<{ role: WireTurn["role"]; content: unknown }>;
  readonly images: ReadonlyArray<FakeRawImage>;
}

function visionTurns(request: unknown): WireTurn[] {
  const { messages, images } = request as VisionRequest;
  let next = 0;
  return messages.map((message) => ({
    role: message.role,
    body: {
      ...message,
      content: Array.isArray(message.content)
        ? (message.content as Array<{ type: string }>).map((part) =>
            part.type === "image" ? { type: "image", data: images[next++]?.base64 } : part
          )
        : message.content,
    },
  }));
}

runToolTurnConformance({
  name: "HF Transformers (vision-language)",
  createHarness: async () => {
    const sdk = await loadTransformersSDK();
    await clearPipelineCache();
    const restoreDecode = spyOnRawImageDecode(sdk);
    const fake = fakeVisionModel();
    pipelines.set(getPipelineCacheKey(vlmModel), fake.vlm as never);
    return {
      respond: (reply) => fake.reply(decodedPieces(reply)),
      run: (request, emit) =>
        HFT_ToolCalling(
          { model: vlmModel, toolChoice: "auto", ...request } as never,
          vlmModel,
          new AbortController().signal,
          emit as never
        ),
      sent: (): VisionRequest[] =>
        fake.rendered.map((render, i) => ({
          messages: render.messages as VisionRequest["messages"],
          images: fake.processorCalls.find((call) => call.render === i)?.images ?? [],
        })),
      dispose: async () => {
        restoreDecode();
        await clearPipelineCache();
      },
    };
  },
  turns: visionTurns,
  reasoningStream: "reasoning-port",
  reasoningReplay: { kind: "text" },
  toolResultImages: { kind: "user-turn-after" },
});
