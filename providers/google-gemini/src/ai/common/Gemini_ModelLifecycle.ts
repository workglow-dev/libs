/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ModelLifecycleResolver, ModelLifecycleTable } from "@workglow/ai/worker";
import { makeModelLifecycleResolver } from "@workglow/ai/worker";
import { normalizeGeminiModelId } from "./Gemini_ModelProfiles";

const NANO_BANANA = "gemini-nano-banana-3";
const EMBEDDING = "gemini-embedding-2";

/**
 * Google's published schedule for the Gemini API. Google often routes an id it
 * ends instead of failing it — `routed` — and bills the request at the target
 * model's rates; a "shutdown" with no routing fails. Ids are canonical, and a
 * Gemini id keeps its suffix (`-001`, `-preview-06-06`), so each published
 * spelling is its own entry.
 */
export const GEMINI_MODEL_LIFECYCLE: ModelLifecycleTable = {
  "gemini-4-argon": {
    deprecated: "2026-12-01",
    // New projects cannot call it at all; existing projects are routed.
    routed: { on: "2026-12-15", to: "gemini-4-carbon" },
    replacement: "gemini-4-carbon",
  },
  // Google states the routing is in effect but gives no start date; the
  // deprecation notice's date stands in for it.
  "gemini-3.7-flash": {
    deprecated: "2026-10-08",
    routed: { on: "2026-10-08", to: "gemini-3.8-flash" },
    replacement: "gemini-3.8-flash",
  },
  "gemini-3.5-flash": {
    deprecated: "2026-10-08",
    routed: { on: "2026-10-08", to: "gemini-3.6-flash" },
    replacement: "gemini-3.6-flash",
  },
  "gemini-3.1-flash-lite": { retired: "2027-05-07", replacement: "gemini-3.5-flash-lite" },
  "gemini-3.1-flash-lite-preview": {
    retired: "2026-05-25",
    replacement: "gemini-3.1-flash-lite",
  },
  // The deprecations table lists a shutdown; the changelog says the id "now
  // points to" 3.1 Pro. Recorded as routed, so a saved record is not refused.
  "gemini-3-pro-preview": {
    deprecated: "2026-02-26",
    routed: { on: "2026-03-09", to: "gemini-3.1-pro-preview" },
    replacement: "gemini-3.1-pro-preview",
  },
  "gemini-2.5-pro": {
    deprecated: "2026-11-02",
    routed: { on: "2026-12-01", to: "gemini-3.8-flash" },
    replacement: "gemini-3.8-flash",
  },
  "gemini-2.5-flash": {
    deprecated: "2026-11-02",
    routed: { on: "2026-12-01", to: "gemini-3.5-flash-lite" },
    replacement: "gemini-3.5-flash-lite",
  },
  "gemini-2.5-pro-preview-06-05": { retired: "2025-12-02", replacement: "gemini-3.8-flash" },
  "gemini-2.5-pro-preview-05-06": { retired: "2025-12-02", replacement: "gemini-3.8-flash" },
  "gemini-2.5-pro-preview-03-25": { retired: "2025-12-02", replacement: "gemini-3.8-flash" },
  "gemini-2.5-flash-preview-09-2025": {
    retired: "2026-02-17",
    replacement: "gemini-3.5-flash-lite",
  },
  "gemini-2.5-flash-preview-05-20": { retired: "2025-11-18", replacement: "gemini-3.6-flash" },
  "gemini-2.5-flash-lite-preview-09-2025": {
    routed: { on: "2026-03-31", to: "gemini-3.1-flash-lite" },
    replacement: "gemini-3.1-flash-lite",
  },
  "gemini-2.5-computer-use-preview-10-2025": {
    retired: "2026-07-28",
    replacement: "gemini-3.8-flash",
  },
  "gemini-2.0-flash": {
    deprecated: "2026-02-18",
    retired: "2026-06-01",
    replacement: "gemini-3.6-flash",
  },
  "gemini-2.0-flash-001": { retired: "2026-06-01", replacement: "gemini-3.6-flash" },
  "gemini-2.0-flash-lite": {
    deprecated: "2026-02-18",
    retired: "2026-06-01",
    replacement: "gemini-3.1-flash-lite",
  },
  "gemini-2.0-flash-lite-001": { retired: "2026-06-01", replacement: "gemini-3.1-flash-lite" },
  "gemini-2.0-flash-lite-preview": {
    retired: "2025-12-09",
    replacement: "gemini-3.1-flash-lite",
  },
  "gemini-2.0-flash-lite-preview-02-05": {
    retired: "2025-12-09",
    replacement: "gemini-3.1-flash-lite",
  },
  "gemini-embedding-2-preview": {
    deprecated: "2026-11-06",
    routed: { on: "2026-11-06", to: EMBEDDING },
    replacement: EMBEDDING,
  },
  "gemini-embedding-001": { retired: "2028-05-14", replacement: EMBEDDING },
  "text-embedding-004": { retired: "2026-01-14", replacement: EMBEDDING },
  "embedding-001": { retired: "2025-10-30", replacement: EMBEDDING },
  "embedding-gecko-001": { retired: "2025-10-30", replacement: EMBEDDING },
  "gemini-embedding-exp": { retired: "2025-10-30", replacement: EMBEDDING },
  "gemini-embedding-exp-03-07": { retired: "2025-10-30", replacement: EMBEDDING },
  "gemini-3.1-flash-image": {
    deprecated: "2026-10-06",
    replacement: "gemini-nano-banana-2.1",
  },
  "gemini-3.1-flash-image-preview": { retired: "2026-06-25", replacement: NANO_BANANA },
  "gemini-3-pro-image-preview": { retired: "2026-06-25", replacement: "gemini-3-pro-image" },
  "gemini-2.5-flash-image": {
    retired: "2027-03-15",
    replacement: "gemini-3.1-flash-lite-image",
  },
  "gemini-2.5-flash-image-preview": { retired: "2026-01-15", replacement: NANO_BANANA },
  "gemini-2.0-flash-preview-image-generation": {
    retired: "2025-11-14",
    replacement: NANO_BANANA,
  },
  "imagen-4.0-generate-001": {
    deprecated: "2026-06-15",
    retired: "2026-08-17",
    replacement: NANO_BANANA,
  },
  "imagen-4.0-ultra-generate-001": { retired: "2026-08-17", replacement: NANO_BANANA },
  "imagen-4.0-fast-generate-001": { retired: "2026-08-17", replacement: NANO_BANANA },
  "imagen-4.0-generate-preview-06-06": { retired: "2026-02-17", replacement: NANO_BANANA },
  "imagen-4.0-ultra-generate-preview-06-06": { retired: "2026-02-17", replacement: NANO_BANANA },
  "imagen-3.0-generate-002": { retired: "2025-11-10", replacement: NANO_BANANA },
  // Live, transcription and speech ids: no run-fn here serves them, but the
  // live model list carries them. Google marks the 3.x Live and transcription
  // ids deprecated with no date; their successors' release dates stand in.
  "gemini-3.8-live": { deprecated: "2026-12-16", replacement: "gemini-live-1" },
  "gemini-3.8-live-extended-thinking": { deprecated: "2026-12-16", replacement: "gemini-live-1" },
  "gemini-3.1-flash-live-preview": { deprecated: "2026-12-16", replacement: "gemini-live-1" },
  "gemini-2.5-flash-native-audio-preview-12-2025": {
    retired: "2027-03-31",
    replacement: "gemini-live-1",
  },
  "gemini-live-2.5-flash-preview": { retired: "2025-12-09", replacement: "gemini-4-live" },
  "gemini-2.0-flash-live-001": { retired: "2025-12-09", replacement: "gemini-4-live" },
  "gemini-3.5-transcribe": { deprecated: "2026-12-10", replacement: "gemini-transcribe-1" },
  "gemini-3.5-transcribe-live": {
    deprecated: "2026-12-10",
    replacement: "gemini-transcribe-live-1",
  },
  "gemini-2.5-flash-preview-tts": { retired: "2027-01-30", replacement: "gemini-3.8-flash-tts" },
  "gemini-2.5-pro-preview-tts": { retired: "2027-01-30", replacement: "gemini-3.8-flash-tts" },
  "gemini-3.1-flash-tts-preview": { retired: "2027-01-30", replacement: "gemini-3.8-flash-tts" },
  "gemini-omni-1.1-flash": {
    routed: { on: "2026-12-10", to: "gemini-omni-1.2-flash" },
    replacement: "gemini-omni-1.2-flash",
  },
  "lyria-realtime-exp": { retired: "2026-12-15", replacement: "lyria-4" },
};

/** Where a Gemini model stands, in any spelling a gateway sends. */
export const getGeminiModelLifecycle: ModelLifecycleResolver = makeModelLifecycleResolver(
  GEMINI_MODEL_LIFECYCLE,
  normalizeGeminiModelId
);
