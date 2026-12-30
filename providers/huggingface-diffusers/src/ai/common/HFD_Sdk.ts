/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * The part of `@huggingface/diffusers` this provider calls, typed structurally. The SDK's own
 * declarations key every option type off a literal checkpoint id, which a run-fn holding an id
 * from a model record cannot supply; these describe what every pipeline accepts.
 */

export type HfdImageChannels = 1 | 3 | 4;

/** Pixels the SDK accepts as `image`: `ImageData` qualifies, and `channels` defaults to 4. */
export interface IHfdImageLike {
  readonly data: Uint8Array | Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
  readonly channels?: HfdImageChannels | undefined;
}

export interface IHfdRawImage {
  readonly data: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
  readonly channels: HfdImageChannels;
  rgba(): IHfdRawImage;
}

export interface IHfdGenerator {
  manual_seed(seed: number): IHfdGenerator;
}

export interface IHfdLoadProgressEvent {
  readonly phase: "init" | "open" | "download" | "loaded" | "support-check" | "tokenizer";
  readonly component?: string | undefined;
  readonly loaded?: number | undefined;
  readonly total?: number | null | undefined;
  readonly fromCache?: boolean | undefined;
}

export interface IHfdLoadOptions {
  readonly revision?: string | undefined;
  readonly dtype?: "float32" | "float16" | "bfloat16" | undefined;
  readonly gguf_file?: string | undefined;
  readonly text_encoder_gguf_file?: string | undefined;
  readonly token?: string | undefined;
  readonly device_map?: "webgpu" | "cpu" | undefined;
  readonly progress_callback?: ((event: IHfdLoadProgressEvent) => void) | undefined;
  /** Spans the pipeline's whole life, not one load: aborting it later breaks the pipeline. */
  readonly signal?: AbortSignal | undefined;
}

export type HfdCallProgress = (stage: string, step?: number, total?: number) => void;

/** A loaded pipeline: callable once at a time, then disposed. */
export interface IHfdPipeline {
  (options: Readonly<Record<string, unknown>>): Promise<unknown>;
  dispose(): Promise<void>;
  enable_model_cpu_offload?: (() => void) | undefined;
}

export interface IHfdAvailability {
  readonly ok: boolean;
  readonly reason?: string | undefined;
}

export interface IHfdPipelineFactory {
  checkAvailability(
    id: string,
    options?: { readonly revision?: string | undefined; readonly gguf_file?: string | undefined }
  ): Promise<IHfdAvailability>;
  from_pretrained(id: string, options?: IHfdLoadOptions): Promise<IHfdPipeline>;
}

/** One `SUPPORTED_MODELS` entry, read loosely: its fields vary by kind and SDK release. */
export interface IHfdSupportedModel {
  readonly kind?: string | undefined;
  readonly pipeline?: string | undefined;
  readonly base?: string | undefined;
  readonly gguf?: unknown;
  readonly components?: Readonly<Record<string, string>> | undefined;
  readonly text_encoder_gguf?: unknown;
}

export interface IHfdSdk {
  readonly DiffusionPipeline: IHfdPipelineFactory;
  readonly ModularPipeline: IHfdPipelineFactory;
  readonly Generator: new () => IHfdGenerator;
  readonly SUPPORTED_MODELS: Readonly<Record<string, IHfdSupportedModel>>;
}

let _loadPromise: Promise<IHfdSdk> | undefined;
let _sdkOverride: IHfdSdk | undefined;

// The specifier stays a string literal at the call site, with no `@vite-ignore`: an app bundling
// a worker (Vite, Rolldown) must resolve and chunk the SDK here, and a host loading this source
// directly (linked into an app in development) would otherwise leave a bare specifier the browser
// cannot load.
export async function loadHfdSdk(): Promise<IHfdSdk> {
  if (_sdkOverride) return _sdkOverride;
  _loadPromise ??= import("@huggingface/diffusers")
    .then((mod) => mod as unknown as IHfdSdk)
    .catch((err: unknown) => {
      _loadPromise = undefined;
      throw new Error(
        "@huggingface/diffusers is required for Hugging Face Diffusers tasks. Install it with: bun add @huggingface/diffusers",
        { cause: err }
      );
    });
  return _loadPromise;
}

/**
 * @internal Test-only injection point: a test swaps the SDK between cases here rather than
 * through a hoisted module mock, which runs once per file and only under Vitest.
 */
export function _setHfdSdkForTesting(sdk: IHfdSdk | undefined): void {
  _sdkOverride = sdk;
  _loadPromise = undefined;
}
