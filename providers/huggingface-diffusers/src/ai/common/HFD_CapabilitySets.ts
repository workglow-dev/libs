/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Capability } from "@workglow/ai/worker";

export const HFD_IMAGE_GENERATION = ["image.generation"] as const satisfies Capability[];
export const HFD_IMAGE_EDITING = ["image.editing"] as const satisfies Capability[];
export const HFD_MODEL_DOWNLOAD = ["model.download"] as const satisfies Capability[];
export const HFD_MODEL_DOWNLOAD_REMOVE = ["model.download-remove"] as const satisfies Capability[];
export const HFD_MODEL_DISPOSE = ["model.dispose"] as const satisfies Capability[];
export const HFD_MODEL_INFO = ["model.info"] as const satisfies Capability[];
export const HFD_MODEL_SEARCH = ["model.search"] as const satisfies Capability[];

/** Order MUST match the registrations built in `HFD_JobRunFns`. */
export const HFD_CAPABILITY_SETS = [
  HFD_IMAGE_GENERATION,
  HFD_IMAGE_EDITING,
  HFD_MODEL_DOWNLOAD,
  HFD_MODEL_DOWNLOAD_REMOVE,
  HFD_MODEL_DISPOSE,
  HFD_MODEL_INFO,
  HFD_MODEL_SEARCH,
] as const;
