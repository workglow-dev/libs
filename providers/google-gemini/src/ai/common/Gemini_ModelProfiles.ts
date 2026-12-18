/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Capability, ModelProfileFamily, ResolvedModelProfile } from "@workglow/ai/worker";
import { makeModelProfileResolver } from "@workglow/ai/worker";

export interface GeminiChatProfile {
  readonly kind: "chat";
  /** Takes image input. */
  readonly vision: boolean;
  /**
   * Takes `thinkingConfig` — the effort dial and `includeThoughts`. Models before
   * Gemini 2.5 answer the config with a 400, so a wrong `true` fails the request
   * where a wrong `false` only drops the dial.
   */
  readonly thinks: boolean;
  /**
   * Accepts images inside `functionResponse.parts`. Only Gemini 3 and later do;
   * older ids answer such a request with a 400, so they take the portable shape.
   */
  readonly multimodalFunctionResponses: boolean;
  /** Serves `cachedContents` and `countTokens`, which the legacy 1.0 ids predate. */
  readonly cachedContent: boolean;
  /**
   * Takes an explicit `cachedContents` cache, which is what a cache checkpoint
   * is built on. Gemini 4 caches implicitly only and refuses an explicit
   * cache, so it serves `countTokens` but no checkpoint.
   */
  readonly explicitCaching: boolean;
  /**
   * The `thinkingLevel` values the model accepts, lowest first. Gemini 3 and
   * later take a level rather than a token budget, but not every model takes
   * every level — Gemini 3.8 Flash and Gemini 4 Carbon have no `minimal` or
   * `xhigh`, and a level a model does not list is an error — so an effort is
   * clamped into this list, which must be a contiguous run of
   * {@link GEMINI_THINKING_LEVELS}. Empty for a model that takes a budget
   * instead, or does not think.
   */
  readonly thinkingLevels: readonly GeminiThinkingLevel[];
}

/** Every `thinkingLevel` the API defines, lowest first. */
export const GEMINI_THINKING_LEVELS = ["minimal", "low", "medium", "high", "xhigh"] as const;

export type GeminiThinkingLevel = (typeof GEMINI_THINKING_LEVELS)[number];

export interface GeminiEmbeddingProfile {
  readonly kind: "embedding";
}

export interface GeminiImageProfile {
  readonly kind: "image";
  /** Edits an input image. Imagen only generates. */
  readonly editing: boolean;
}

/**
 * A model on the same API that no run-fn here serves: the Live API's realtime
 * audio and video models, speech transcription, and the decision models, which
 * answer calibrated questions with no output tokens. None takes a
 * `generateContent` chat request, so it advertises only the meta-ops.
 */
export interface GeminiOtherProfile {
  readonly kind: "other";
}

/**
 * What differs per Gemini model. Capability inference, the effort policy, the
 * thinking and tool-result request shapes, model search and the pricing guard
 * all read this one shape, so a model cannot think where a request is built and
 * not where it is listed.
 */
export type GeminiModelProfile =
  | GeminiChatProfile
  | GeminiEmbeddingProfile
  | GeminiImageProfile
  | GeminiOtherProfile;

const chat = (overrides: Partial<Omit<GeminiChatProfile, "kind">> = {}): GeminiChatProfile => ({
  kind: "chat",
  vision: true,
  thinks: true,
  multimodalFunctionResponses: false,
  cachedContent: true,
  explicitCaching: true,
  thinkingLevels: [],
  ...overrides,
});

/**
 * Gemini 3 and later: thinking levels, and images inside a tool result. No
 * Gemini 3 model takes `xhigh`, and 3.8 Flash and 3.1 Pro answer `minimal`
 * with an error, so these three are the levels every Gemini 3 text model
 * accepts; an unlisted Gemini 3 id, or one Google's table does not list
 * (3.5 and 3.7 Flash), gets them.
 */
const GENERATION_3 = chat({
  multimodalFunctionResponses: true,
  thinkingLevels: ["low", "medium", "high"],
});
/** The Gemini 3 models that also take `minimal`: 3.6 Flash and the Flash-Lites. */
const GENERATION_3_MINIMAL = chat({
  multimodalFunctionResponses: true,
  thinkingLevels: ["minimal", "low", "medium", "high"],
});
/**
 * Gemini 4 Argon and Carbon take neither `minimal` nor `xhigh`. An unlisted
 * Gemini 4 id gets this too: these three levels are the ones every Gemini 4
 * model accepts.
 */
const GENERATION_4 = chat({
  multimodalFunctionResponses: true,
  explicitCaching: false,
  thinkingLevels: ["low", "medium", "high"],
});
/** Gemini 4 Hydrogen and Neon add `xhigh`, and still have no `minimal`. */
const GENERATION_4_HYDROGEN = chat({
  multimodalFunctionResponses: true,
  explicitCaching: false,
  thinkingLevels: ["low", "medium", "high", "xhigh"],
});
/**
 * Gemini Helium, Hydrogen's successor, is the one model that takes every
 * level. It caches implicitly only, as Gemini 4 does.
 */
const HELIUM = chat({
  multimodalFunctionResponses: true,
  explicitCaching: false,
  thinkingLevels: GEMINI_THINKING_LEVELS,
});
/** Gemini 2.5 and the `-latest` aliases: thinking, images beside a tool result. */
const THINKING = chat();
/** Gemini 1.5 and 2.0: the modern API surface, no thinking. */
const PRE_THINKING = chat({ thinks: false });
/** The 1.0 text models: no image input, no thinking, no cached content or token counting. */
const LEGACY = chat({ vision: false, thinks: false, cachedContent: false, explicitCaching: false });
const EMBEDDING: GeminiEmbeddingProfile = { kind: "embedding" };
const GEMINI_IMAGE: GeminiImageProfile = { kind: "image", editing: true };
const IMAGEN: GeminiImageProfile = { kind: "image", editing: false };
const OTHER: GeminiOtherProfile = { kind: "other" };

/**
 * One row per canonical id (see {@link normalizeGeminiModelId}): adding a model
 * is a row here plus its price in `GEMINI_PRICING`, and the contract test fails
 * until both exist. An id with no row is answered by {@link GEMINI_MODEL_FAMILIES}.
 */
export const GEMINI_MODEL_PROFILES: Readonly<Record<string, GeminiModelProfile>> = {
  "gemini-helium": HELIUM,
  "gemini-4-neon": GENERATION_4_HYDROGEN,
  "gemini-4-carbon": GENERATION_4,
  // Since 2026-12-15 existing projects' requests are served by Carbon, and new
  // projects cannot call it.
  "gemini-4-argon": GENERATION_4,
  "gemini-4-hydrogen": GENERATION_4_HYDROGEN,
  "gemini-3.8-flash": GENERATION_3,
  "gemini-3.7-flash": GENERATION_3,
  "gemini-3.6-flash": GENERATION_3_MINIMAL,
  "gemini-3.5-flash-lite": GENERATION_3_MINIMAL,
  "gemini-3.5-flash": GENERATION_3,
  "gemini-3.1-flash-lite": GENERATION_3_MINIMAL,
  "gemini-3.1-pro-preview": GENERATION_3,
  "gemini-3-flash-preview": GENERATION_3_MINIMAL,
  "gemini-2.5-flash-lite": THINKING,
  "gemini-2.5-flash": THINKING,
  "gemini-2.5-pro": THINKING,
  "gemini-embedding-2": EMBEDDING,
  "gemini-embedding-001": EMBEDDING,
  "text-embedding-004": EMBEDDING,
  "gemini-nano-banana-3": GEMINI_IMAGE,
  "gemini-nano-banana-2.1": GEMINI_IMAGE,
  "gemini-3.1-flash-lite-image": GEMINI_IMAGE,
  "gemini-3.1-flash-image": GEMINI_IMAGE,
  "gemini-3-pro-image": GEMINI_IMAGE,
  "imagen-4.0-generate-001": IMAGEN,
  // The legacy ids carry no version, so no family can place them.
  "gemini-pro": LEGACY,
  "gemini-pro-vision": chat({ thinks: false, cachedContent: false, explicitCaching: false }),
};

/** Rows for models `GEMINI_PRICING` has no card for; the contract test allows exactly these. */
export const GEMINI_UNPRICED_PROFILE_IDS: ReadonlySet<string> = new Set([
  "gemini-pro",
  "gemini-pro-vision",
]);

/**
 * The answer for an id with no row, read from its prefix and version. Embedding,
 * image and the non-chat ids come first because they share the `gemini-`
 * prefix, and often a version, with the chat models (`gemini-4-live` is a Live
 * API model, not a Gemini 4 chat model); a `gemini-` id with no version these name (`gemini-ultra`,
 * `gemini-exp-1206`) is left to the fallback rather than handed a thinking
 * config it may reject.
 */
export const GEMINI_MODEL_FAMILIES: readonly ModelProfileFamily<GeminiModelProfile>[] = [
  { when: [/^text-embedding/, /^embedding-\d/, /^gemini-embedding/], profile: EMBEDDING },
  { when: /^imagen-/, profile: IMAGEN },
  { when: [/^gemini-.*-image(?:-|$)/, /^gemini-nano-banana(?:-|$)/], profile: GEMINI_IMAGE },
  {
    when: [
      /^gemini-(?:.*-)?live(?:-|$)/,
      /-native-audio(?:-|$)/,
      /^gemini-(?:.*-)?transcribe(?:-|$)/,
      /^gemini-decision(?:-|$)/,
    ],
    profile: OTHER,
  },
  { when: /^gemini-1\.0-pro(?:$|-(?!vision))/, profile: LEGACY },
  { when: /^gemini-(?:1\.5|2\.0)/, profile: PRE_THINKING },
  { when: /^gemini-2\.5(?:[.-]|$)/, profile: THINKING },
  { when: /^gemini-4(?:[.-]|$)/, profile: GENERATION_4 },
  { when: /^gemini-(?:[3-9]|\d{2,})(?:[.-]|$)/, profile: GENERATION_3 },
  // `gemini-flash-latest` and kin point at a current thinking model, but a
  // request cannot tell which generation, so tool images take the portable shape.
  { when: /^gemini-[a-z-]*-latest$/, profile: THINKING },
];

/** An id no row or family names: a text-only chat model that does not think, not recognized. */
const UNKNOWN: GeminiModelProfile = chat({
  vision: false,
  thinks: false,
  cachedContent: false,
  explicitCaching: false,
});

/**
 * The canonical id for any spelling of a Gemini model: the API's `models/`
 * resource prefix and the gateway prefixes the pricing table strips name the
 * same model.
 */
export function normalizeGeminiModelId(id: string): string {
  return id
    .trim()
    .toLowerCase()
    .replace(/^(?:models|google|google-gemini)\//, "");
}

export type GeminiResolvedProfile = ResolvedModelProfile<GeminiModelProfile>;

export const resolveGeminiProfile: (modelName: string | undefined) => GeminiResolvedProfile =
  makeModelProfileResolver<GeminiModelProfile>({
    models: GEMINI_MODEL_PROFILES,
    families: GEMINI_MODEL_FAMILIES,
    normalize: normalizeGeminiModelId,
    fallback: UNKNOWN,
  });

/** The chat profile for a model, or `undefined` for any model that does not chat. */
export function resolveGeminiChatProfile(
  modelName: string | undefined
): GeminiChatProfile | undefined {
  const { profile } = resolveGeminiProfile(modelName);
  return profile.kind === "chat" ? profile : undefined;
}

/** The task capabilities a profile serves. */
export function geminiProfileCapabilities(profile: GeminiModelProfile): readonly Capability[] {
  switch (profile.kind) {
    case "other":
      return ["model.info", "model.search"];
    case "embedding":
      return ["text.embedding", "model.info", "model.search"];
    case "image":
      return [
        "image.generation",
        ...(profile.editing ? (["image.editing"] as const) : []),
        "model.info",
        "model.search",
      ];
    case "chat":
      return [
        "text.generation",
        "text.rewriter",
        "text.summary",
        "tool-use",
        "json-mode",
        ...(profile.vision ? (["vision-input"] as const) : []),
        ...(profile.cachedContent && profile.explicitCaching
          ? (["cache.checkpoint", "session.dispose"] as const)
          : []),
        ...(profile.cachedContent ? (["model.count-tokens"] as const) : []),
        "model.info",
        "model.search",
      ];
  }
}
