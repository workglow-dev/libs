/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ModelLifecycleResolver, ModelLifecycleTable } from "@workglow/ai/worker";
import { makeModelLifecycleResolver } from "@workglow/ai/worker";
import { normalizeAnthropicModelId } from "./Anthropic_ModelId";

const SONNET = "claude-sonnet-5-5";
const OPUS = "claude-opus-4-8";
const HAIKU = "claude-haiku-4-5";

/**
 * Anthropic's published deprecation schedule for its own API, keyed by
 * canonical id (a dated snapshot shares its alias's entry). Anthropic never
 * routes a retired id: the Messages API answers it with a 404. Amazon Bedrock
 * and Google Cloud keep some of these models on schedules of their own, which
 * this table does not describe.
 */
export const ANTHROPIC_MODEL_LIFECYCLE: ModelLifecycleTable = {
  "claude-mythos-preview": { deprecated: "2026-06-09" },
  "claude-opus-4-5": {
    deprecated: "2026-11-23",
    retired: "2027-01-22",
    replacement: "claude-opus-5-5",
  },
  "claude-sonnet-4-5": { deprecated: "2026-09-30", retired: "2026-11-30", replacement: SONNET },
  "claude-opus-4-1": { deprecated: "2026-06-05", retired: "2026-08-05", replacement: OPUS },
  "claude-opus-4": { deprecated: "2026-04-14", retired: "2026-06-15", replacement: OPUS },
  "claude-sonnet-4": { deprecated: "2026-04-14", retired: "2026-06-15", replacement: SONNET },
  "claude-3-7-sonnet": { deprecated: "2025-10-28", retired: "2026-02-19", replacement: SONNET },
  "claude-3-5-sonnet": { deprecated: "2025-08-13", retired: "2025-10-28", replacement: SONNET },
  "claude-3-5-haiku": { deprecated: "2025-12-19", retired: "2026-02-19", replacement: HAIKU },
  "claude-3-haiku": { deprecated: "2026-02-19", retired: "2026-04-20", replacement: HAIKU },
  "claude-3-opus": { deprecated: "2025-06-30", retired: "2026-01-05", replacement: OPUS },
  "claude-3-sonnet": { deprecated: "2025-01-21", retired: "2025-07-21", replacement: SONNET },
  "claude-2.1": { deprecated: "2025-01-21", retired: "2025-07-21", replacement: OPUS },
  "claude-2.0": { deprecated: "2025-01-21", retired: "2025-07-21", replacement: OPUS },
  "claude-instant-1.2": { deprecated: "2024-09-04", retired: "2024-11-06", replacement: HAIKU },
  "claude-instant-1.1": { deprecated: "2024-09-04", retired: "2024-11-06", replacement: HAIKU },
  "claude-instant-1.0": { deprecated: "2024-09-04", retired: "2024-11-06", replacement: HAIKU },
  "claude-1.3": { deprecated: "2024-09-04", retired: "2024-11-06", replacement: HAIKU },
  "claude-1.2": { deprecated: "2024-09-04", retired: "2024-11-06", replacement: HAIKU },
  "claude-1.1": { deprecated: "2024-09-04", retired: "2024-11-06", replacement: HAIKU },
  "claude-1.0": { deprecated: "2024-09-04", retired: "2024-11-06", replacement: HAIKU },
};

/** Where an Anthropic model stands, in any spelling a gateway sends. */
export const getAnthropicModelLifecycle: ModelLifecycleResolver = makeModelLifecycleResolver(
  ANTHROPIC_MODEL_LIFECYCLE,
  normalizeAnthropicModelId
);
