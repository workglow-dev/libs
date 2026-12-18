/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ModelLifecycleResolver, ModelLifecycleTable } from "@workglow/ai/worker";
import { makeModelLifecycleResolver } from "@workglow/ai/worker";
import { normalizeMetaModelId } from "./Meta_ModelProfiles";

/**
 * The Meta Model API's schedule. The Muse Spark contributor variants were
 * withdrawn on 2026-12-16 and requests to them fail; contributor mode remains
 * only in Muse Code subscriptions.
 */
export const META_MODEL_LIFECYCLE: ModelLifecycleTable = {
  "muse-spark-1.3-contributor": { retired: "2026-12-16", replacement: "muse-spark-1.3" },
  "muse-spark-1.2-contributor": { retired: "2026-12-16", replacement: "muse-spark-1.3" },
};

/** Where a Meta model stands, in any spelling a gateway sends. */
export const getMetaModelLifecycle: ModelLifecycleResolver = makeModelLifecycleResolver(
  META_MODEL_LIFECYCLE,
  normalizeMetaModelId
);
