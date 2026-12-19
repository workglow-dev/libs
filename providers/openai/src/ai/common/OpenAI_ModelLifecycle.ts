/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  ModelLifecycleEntry,
  ModelLifecycleResolver,
  ModelLifecycleTable,
} from "@workglow/ai/worker";
import { makeModelLifecycleResolver } from "@workglow/ai/worker";
import { normalizeOpenAiModelId } from "./OpenAI_ModelProfiles";

const retiring = (
  deprecated: string,
  retired: string,
  replacement?: string | undefined
): ModelLifecycleEntry => ({ deprecated, retired, replacement });

/**
 * OpenAI's published deprecation schedule, keyed by canonical id: a dated
 * snapshot (`gpt-4o-2024-08-06`) shares its alias's entry, since the
 * normalizer strips the date. OpenAI does not say it routes a shut-down id;
 * the model stops accepting requests.
 */
export const OPENAI_MODEL_LIFECYCLE: ModelLifecycleTable = {
  "gpt-5.5-cyber-preview": retiring("2026-11-05", "2027-02-01"),
  "gpt-5.4-nano": retiring("2026-10-01", "2027-04-01", "gpt-6-luna"),
  "gpt-5.3-codex": retiring("2026-10-01", "2027-04-01", "gpt-6.2-sol"),
  "gpt-5.1": retiring("2026-10-01", "2027-04-01", "gpt-6.2-sol"),
  "gpt-5-pro": retiring("2026-06-11", "2026-12-11", "gpt-6.2-sol"),
  "gpt-5-mini": retiring("2026-06-11", "2026-12-11", "gpt-6.1-terra"),
  "gpt-5-nano": retiring("2026-06-11", "2026-12-11", "gpt-6-luna"),
  "gpt-5": retiring("2026-06-11", "2026-12-11", "gpt-6.2-sol"),
  // Published only as `gpt-4.5-preview`; the bare id is the same model.
  "gpt-4.5-preview": retiring("2025-04-14", "2025-07-14", "gpt-4.1"),
  "gpt-4.5": retiring("2025-04-14", "2025-07-14", "gpt-4.1"),
  "gpt-4.1": retiring("2026-10-14", "2027-01-14", "gpt-6-luna"),
  "gpt-4.1-mini": retiring("2026-10-14", "2027-01-14", "gpt-6-luna"),
  "gpt-4.1-nano": retiring("2026-04-22", "2026-10-23", "gpt-5.6-luna"),
  // gpt-4o-2024-05-13 was shut down earlier (2026-10-23), but every snapshot
  // shares this entry.
  "gpt-4o": retiring("2026-10-14", "2027-01-14", "gpt-6-luna"),
  "gpt-4o-mini": retiring("2026-10-14", "2027-01-14", "gpt-6-luna"),
  "chatgpt-4o-latest": retiring("2025-11-18", "2026-02-17", "gpt-5.1-chat-latest"),
  "gpt-4-turbo": retiring("2026-04-22", "2026-10-23", "gpt-5.6-sol"),
  "gpt-4-turbo-preview": retiring("2025-09-26", "2026-03-26", "gpt-5.6-sol"),
  "gpt-4": retiring("2026-04-22", "2026-10-23", "gpt-5.6-sol"),
  "gpt-3.5-turbo": retiring("2026-04-22", "2026-10-23", "gpt-5.6-terra"),
  "o3-pro": retiring("2026-06-11", "2026-12-11", "gpt-6.2-sol"),
  o3: retiring("2026-06-11", "2026-12-11", "gpt-6.2-sol"),
  "o3-mini": retiring("2026-04-22", "2026-10-23", "gpt-5.6-sol"),
  "o4-mini": retiring("2026-04-22", "2026-10-23", "gpt-5.6-terra"),
  "o1-pro": retiring("2026-04-22", "2026-10-23", "gpt-5.6-sol"),
  o1: retiring("2026-04-22", "2026-10-23", "gpt-5.6-sol"),
  "o1-mini": retiring("2025-04-28", "2025-10-27", "o4-mini"),
  "o1-preview": retiring("2025-04-28", "2025-07-28", "o3"),
  "gpt-image-2": retiring("2026-11-10", "2027-02-10", "gpt-image-2.6-sunburst"),
  "gpt-image-1.5": retiring("2026-06-02", "2026-12-01", "gpt-image-2.6-sunburst"),
  "gpt-image-1-mini": retiring("2026-06-02", "2026-12-01", "gpt-image-2.6-sunburst"),
  "chatgpt-image-latest": retiring("2026-06-02", "2026-12-01", "gpt-image-2.6-sunburst"),
  "gpt-image-1": retiring("2026-04-22", "2026-10-23", "gpt-image-2.5-sunburst"),
  "dall-e-2": retiring("2025-11-14", "2026-05-12"),
  // Deprecated with dall-e-2; its shutdown date is not recorded here.
  "dall-e-3": { deprecated: "2025-11-14" },
  "tts-1": { retired: "2027-01-06" },
  "tts-1-hd": { retired: "2027-01-06" },
  "whisper-1": { retired: "2027-02-26" },
  "gpt-realtime-2": { retired: "2027-06-01" },
  "gpt-live-1": { retired: "2027-06-01" },
};

/** Where an OpenAI model stands, in any spelling a gateway sends. */
export const getOpenAiModelLifecycle: ModelLifecycleResolver = makeModelLifecycleResolver(
  OPENAI_MODEL_LIFECYCLE,
  normalizeOpenAiModelId
);
