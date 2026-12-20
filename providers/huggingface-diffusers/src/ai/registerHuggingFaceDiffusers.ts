/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { AiProviderRegisterOptions } from "@workglow/ai";
import { registerProviderWithWorker } from "@workglow/ai/provider-utils";
import { registerHfdImageValidator } from "./common/HFD_ImageValidation";
import { HuggingFaceDiffusersQueuedProvider } from "./HuggingFaceDiffusersQueuedProvider";

/**
 * Main-thread registration backed by a worker that called
 * {@link registerHuggingFaceDiffusersWorker}. The pipelines live in that worker, so a load
 * of several GB never blocks the thread the UI runs on.
 */
export async function registerHuggingFaceDiffusers(
  options: AiProviderRegisterOptions & {
    worker: Worker | (() => Worker);
  }
): Promise<void> {
  registerHfdImageValidator();
  await registerProviderWithWorker(
    new HuggingFaceDiffusersQueuedProvider(),
    "HuggingFaceDiffusers",
    options
  );
}
