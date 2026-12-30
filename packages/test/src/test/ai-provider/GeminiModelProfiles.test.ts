/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  GEMINI_FALLBACK_MODELS,
  GEMINI_MODEL_LIFECYCLE,
  Gemini_ModelSearch_Stream,
  GEMINI_PRICING,
  geminiEffortPolicy,
  getGeminiModelLifecycle,
  getGeminiModelPricing,
  _testOnly as gemini,
} from "@workglow/google-gemini/ai";
import { describe, expect, it } from "vitest";
import { describeModelProfileContract } from "./modelProfileContract";

const {
  GEMINI_MODEL_PROFILES,
  GEMINI_UNPRICED_PROFILE_IDS,
  normalizeGeminiModelId,
  resolveGeminiProfile,
  geminiProfileCapabilities,
  inferGeminiCapabilities,
  geminiReturnsThoughts,
  geminiSupportsMultimodalFunctionResponses,
  resolveThinkingConfig,
} = gemini;

const model = (model_name: string, extra: Record<string, unknown> = {}) =>
  ({ provider: "GOOGLE_GEMINI", provider_config: { model_name }, ...extra }) as never;

describeModelProfileContract({
  provider: "Gemini",
  resolve: resolveGeminiProfile,
  rows: GEMINI_MODEL_PROFILES,
  normalize: normalizeGeminiModelId,
  pricing: {
    table: GEMINI_PRICING,
    unpriced: GEMINI_UNPRICED_PROFILE_IDS,
    price: getGeminiModelPricing,
  },
  spellings: (id) => [
    `models/${id}`,
    `google/${id}`,
    `google-gemini/${id}`,
    `  ${id.toUpperCase()} `,
  ],
  normalizes: [
    ["models/gemini-2.5-flash", "gemini-2.5-flash"],
    ["google/gemini-3-pro-image", "gemini-3-pro-image"],
    ["google-gemini/Gemini-3.8-Flash", "gemini-3.8-flash"],
    [" text-embedding-004 ", "text-embedding-004"],
  ],
  unlisted: [
    ["gemini-embedding-exp-03-07", "family", true],
    ["text-embedding-005", "family", true],
    ["embedding-001", "family", true],
    ["imagen-3.0-generate-002", "family", true],
    ["gemini-2.5-flash-image-preview", "family", true],
    ["models/gemini-2.5-flash-image", "family", true],
    ["gemini-1.0-pro", "family", true],
    ["gemini-1.0-pro-001", "family", true],
    ["gemini-1.5-pro", "family", true],
    ["gemini-2.0-flash", "family", true],
    ["gemini-2.5-flash-preview-05-20", "family", true],
    ["gemini-3.2-flash-preview", "family", true],
    ["gemini-3.5-pro", "family", true],
    ["gemini-4-pro", "family", true],
    ["gemini-4-krypton", "family", true],
    ["gemini-nano-banana-4", "family", true],
    ["gemini-4-live", "family", true],
    ["gemini-4-live-translate", "family", true],
    ["gemini-live-1", "family", true],
    ["gemini-live-duplex-1", "family", true],
    ["gemini-2.5-flash-native-audio-preview-12-2025", "family", true],
    ["gemini-transcribe-1", "family", true],
    ["gemini-decision-2", "family", true],
    ["gemini-10-pro", "family", true],
    ["gemini-flash-latest", "family", true],
    ["gemini-1.0-pro-vision", "default", false],
    ["gemini-ultra", "default", false],
    ["palm-2", "default", false],
  ],
  lifecycle: {
    table: GEMINI_MODEL_LIFECYCLE,
    resolve: getGeminiModelLifecycle,
    fallback: GEMINI_FALLBACK_MODELS.map((m) => m.value),
  },
  agrees: (name, profile, recognized) => {
    const chat = profile.kind === "chat" ? profile : undefined;
    const thinks = chat?.thinks === true;

    expect(geminiEffortPolicy(model(name)).supported.length > 0).toBe(thinks);
    expect(geminiReturnsThoughts(name)).toBe(thinks);
    expect(geminiSupportsMultimodalFunctionResponses(name)).toBe(
      chat?.multimodalFunctionResponses === true
    );
    expect(
      resolveThinkingConfig(model(name), 100, undefined, { includeThoughts: true }).thinkingConfig
    ).toEqual(thinks ? { includeThoughts: true } : undefined);
    // Gemini 3 and later take a level, earlier thinking models a token budget.
    // Every level list includes `high`, so no clamping applies to it.
    const takesLevel = (chat?.thinkingLevels.length ?? 0) > 0;
    expect(takesLevel).toBe(
      thinks && /^gemini-(?:[3-9]|\d{2,}|helium$)/.test(normalizeGeminiModelId(name))
    );
    expect(resolveThinkingConfig(model(name, { effort: "high" }), 100).thinkingConfig).toEqual(
      !thinks ? undefined : takesLevel ? { thinkingLevel: "high" } : { thinkingBudget: 2048 }
    );

    // A Live, transcription or decision model bills by modality or minute: no
    // token card prices it.
    if (profile.kind === "other") expect(getGeminiModelPricing(name)).toBeUndefined();

    // An image model bills per image: only a card the table names outright prices it.
    if (profile.kind === "image") {
      expect(getGeminiModelPricing(name) !== undefined).toBe(
        Object.hasOwn(GEMINI_PRICING, normalizeGeminiModelId(name))
      );
    }

    const caps = inferGeminiCapabilities({ model_id: name } as never);
    if (recognized) {
      expect(caps).toEqual(geminiProfileCapabilities(profile));
      expect(caps.includes("text.embedding")).toBe(profile.kind === "embedding");
      expect(caps.includes("image.generation")).toBe(profile.kind === "image");
      expect(caps.includes("image.editing")).toBe(profile.kind === "image" && profile.editing);
      expect(caps.includes("vision-input")).toBe(chat?.vision === true);
      expect(caps.includes("cache.checkpoint")).toBe(
        chat?.cachedContent === true && chat.explicitCaching
      );
      expect(caps.includes("model.count-tokens")).toBe(chat?.cachedContent === true);
    } else {
      expect(caps).toEqual(["model.search", "model.info"]);
    }
  },
});

describe("Gemini profile invariants", () => {
  it("does not hand a model from before Gemini 2.5 the thinking dial", () => {
    for (const id of ["gemini-pro", "gemini-1.0-pro", "gemini-1.5-flash", "gemini-2.0-flash"]) {
      expect([id, geminiEffortPolicy(model(id)).supported]).toEqual([id, []]);
    }
  });

  it("keeps an unpriced image model unpriced in every spelling", () => {
    for (const id of [
      "gemini-2.5-flash-image-preview",
      "models/gemini-2.5-flash-image-preview",
      "google/gemini-2.5-flash-image-preview",
    ]) {
      expect([id, getGeminiModelPricing(id)]).toEqual([id, undefined]);
    }
  });

  it.each([
    "gemini-3.8-flash",
    "gemini-3.7-flash",
    "gemini-3.6-flash",
    "gemini-3.5-flash",
    "gemini-2.5-pro",
  ])("prices %s at the Flash list rates", (id) => {
    expect(getGeminiModelPricing(id)).toEqual({
      currency: "USD",
      input: 1.5,
      output: 7.5,
      cached: 0.15,
      cacheStoragePerHour: 1.0,
    });
  });

  it("prices a routed model with its own card at its target's rates", () => {
    const at = new Date("2026-12-20T00:00:00Z");
    const routed = Object.keys(GEMINI_PRICING).flatMap((id) => {
      const lifecycle = getGeminiModelLifecycle(id, at);
      return lifecycle.status === "routed" ? [{ id, target: lifecycle.servedBy }] : [];
    });
    expect(routed).not.toEqual([]);
    for (const { id, target } of routed) {
      const rates = getGeminiModelPricing(target);
      expect([target, rates]).not.toEqual([target, undefined]);
      expect([id, getGeminiModelPricing(id)]).toEqual([id, rates]);
    }
  });

  it("stamps each fallback model's capabilities from its profile", async () => {
    let results: readonly { id: string; record: { capabilities: readonly string[] } }[] = [];
    await Gemini_ModelSearch_Stream({ query: "" } as never, undefined, undefined as never, (ev) => {
      if (ev.type === "finish") results = (ev.data as { results: typeof results }).results;
    });
    expect(results.map((r) => r.id)).toEqual(GEMINI_FALLBACK_MODELS.map((m) => m.value));
    for (const result of results) {
      expect(result.record.capabilities).toEqual(
        geminiProfileCapabilities(resolveGeminiProfile(result.id).profile)
      );
    }
  });
});

describe("Gemini non-chat models", () => {
  it.each(["gemini-4-live", "gemini-3.8-live", "gemini-live-1", "gemini-transcribe-1"])(
    "does not take %s, which no generateContent chat request reaches, for a chat model",
    (name) => {
      expect(inferGeminiCapabilities({ model_id: name } as never)).toEqual([
        "model.info",
        "model.search",
      ]);
      expect(geminiEffortPolicy(model(name)).supported).toEqual([]);
    }
  );
});

describe("Gemini 4 caching", () => {
  it.each([
    "gemini-helium",
    "gemini-4-neon",
    "gemini-4-carbon",
    "gemini-4-argon",
    "gemini-4-hydrogen",
    "gemini-4-pro",
  ])(
    "advertises no cache checkpoint on %s, which caches implicitly only, but still counts tokens",
    (name) => {
      const caps = inferGeminiCapabilities({ model_id: name } as never);
      expect(caps).not.toContain("cache.checkpoint");
      expect(caps).not.toContain("session.dispose");
      expect(caps).toContain("model.count-tokens");
    }
  );

  it("still advertises cache checkpoints on Gemini 3", () => {
    expect(inferGeminiCapabilities({ model_id: "gemini-3.8-flash" } as never)).toContain(
      "cache.checkpoint"
    );
  });
});
