/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ModelLifecycleResolver, ModelLifecycleTable } from "@workglow/ai/worker";
import { makeModelLifecycleResolver } from "@workglow/ai/worker";
import { normalizeXaiModelId } from "./Xai_ModelProfiles";

/**
 * xAI's model schedule. `grok-4` and `grok-3` were retired on 2026-05-15, but
 * a request naming either still succeeds: xAI answers it with `grok-4.3`, at
 * that model's rates.
 */
export const XAI_MODEL_LIFECYCLE: ModelLifecycleTable = {
  "grok-4": { routed: { on: "2026-05-15", to: "grok-4.3" }, replacement: "grok-4.7" },
  "grok-3": { routed: { on: "2026-05-15", to: "grok-4.3" }, replacement: "grok-4.7" },
};

/** Where an xAI model stands, in any spelling a gateway sends. */
export const getXaiModelLifecycle: ModelLifecycleResolver = makeModelLifecycleResolver(
  XAI_MODEL_LIFECYCLE,
  normalizeXaiModelId
);
