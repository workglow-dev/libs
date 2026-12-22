/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { AiProviderRegisterOptions } from "@workglow/ai";
import { registerProviderInline } from "@workglow/ai/provider-utils";
import { registerHfdImageValidator } from "./common/HFD_ImageValidation";
import { closeHfdDiskCache } from "./common/HFD_DiskCache";
import type { IHfdProviderOptions } from "./common/HFD_JobRunFns";
import { buildHfdRunFns } from "./common/HFD_JobRunFns";
import { clearHfdPipelines } from "./common/HFD_Pipeline";
import { HuggingFaceDiffusersQueuedProvider } from "./HuggingFaceDiffusersQueuedProvider";

export interface IRegisterHuggingFaceDiffusersInlineOptions
  extends AiProviderRegisterOptions, IHfdProviderOptions {}

/**
 * Registers the provider with its run-fns on this thread. Disposing the provider unloads
 * every pipeline it loaded.
 */
export async function registerHuggingFaceDiffusersInline(
  options: IRegisterHuggingFaceDiffusersInlineOptions = {}
): Promise<void> {
  const { maxPipelines, dawnFlags, cacheDir, ...registerOptions } = options;
  registerHfdImageValidator();
  const provider = new HuggingFaceDiffusersQueuedProvider(
    buildHfdRunFns({ maxPipelines, dawnFlags, cacheDir })
  );
  const baseDispose = provider.dispose.bind(provider);
  provider.dispose = async () => {
    await clearHfdPipelines();
    closeHfdDiskCache();
    await baseDispose();
  };
  await registerProviderInline(provider, "HuggingFaceDiffusers", registerOptions);
}
