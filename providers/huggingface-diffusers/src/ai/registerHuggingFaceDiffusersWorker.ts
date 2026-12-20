/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { registerProviderWorker } from "@workglow/ai/provider-utils";
import type { IHfdProviderOptions } from "./common/HFD_JobRunFns";
import { buildHfdRunFns } from "./common/HFD_JobRunFns";
import { HuggingFaceDiffusersProvider } from "./HuggingFaceDiffusersProvider";

/**
 * Worker-side registration: the run-fns, the pipeline cache and the GPU device live here.
 * In a browser the worker uses its own `navigator.gpu`; in a Node or Bun worker thread the
 * `webgpu` addon is installed on first use.
 */
export async function registerHuggingFaceDiffusersWorker(
  options: IHfdProviderOptions = {}
): Promise<void> {
  await registerProviderWorker(
    (ws) => new HuggingFaceDiffusersProvider(buildHfdRunFns(options)).registerOnWorkerServer(ws),
    "HuggingFaceDiffusers"
  );
}
