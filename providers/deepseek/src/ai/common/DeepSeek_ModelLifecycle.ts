/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ModelLifecycleResolver, ModelLifecycleTable } from "@workglow/ai/worker";
import { makeModelLifecycleResolver } from "@workglow/ai/worker";
import { normalizeDeepSeekModelId } from "./DeepSeek_ModelProfiles";

/**
 * DeepSeek's schedule. `deepseek-v4-flash` is still accepted but answered by
 * DeepSeek Flash (V4.1), at its price — "temporarily", with no end date given.
 * DeepSeek announced the legacy `deepseek-chat` and `deepseek-reasoner` names
 * would be discontinued on 2026-07-24.
 */
export const DEEPSEEK_MODEL_LIFECYCLE: ModelLifecycleTable = {
  "deepseek-v4-flash": {
    routed: { on: "2026-09-10", to: "deepseek-flash" },
    replacement: "deepseek-flash",
  },
  "deepseek-v4-flash-vision-exp": {
    routed: { on: "2026-09-10", to: "deepseek-flash" },
    replacement: "deepseek-flash",
  },
  "deepseek-chat": {
    deprecated: "2026-04-24",
    retired: "2026-07-24",
    replacement: "deepseek-flash",
  },
  "deepseek-reasoner": {
    deprecated: "2026-04-24",
    retired: "2026-07-24",
    replacement: "deepseek-flash",
  },
};

/** Where a DeepSeek model stands, in any spelling a gateway sends. */
export const getDeepSeekModelLifecycle: ModelLifecycleResolver = makeModelLifecycleResolver(
  DEEPSEEK_MODEL_LIFECYCLE,
  normalizeDeepSeekModelId
);
