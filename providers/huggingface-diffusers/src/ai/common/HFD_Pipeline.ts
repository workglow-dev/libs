/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { AiEmit } from "@workglow/ai";
import { PermanentJobError } from "@workglow/job-queue";
import { abortable } from "./HFD_Abort";
import { HF_DIFFUSERS_DEFAULT_MAX_PIPELINES } from "./HFD_Constants";
import type { IHfdDiskLoad } from "./HFD_DiskCache";
import { configureHfdDiskCache, getHfdDiskCache } from "./HFD_DiskCache";
import type { HfDiffusersModelConfig } from "./HFD_ModelSchema";
import { resolveHfdProfile } from "./HFD_ModelProfiles";
import type { IHfdRuntimeOptions, IHfdRuntimeState } from "./HFD_Runtime";
import { ensureHfdMemoryStore, ensureHfdRuntime } from "./HFD_Runtime";
import type { IHfdLoadOptions, IHfdLoadProgressEvent, IHfdPipeline, IHfdSdk } from "./HFD_Sdk";
import { loadHfdSdk } from "./HFD_Sdk";
import { dropHfdWeightChunks, hfdModelRepos } from "./HFD_WeightCache";

/** Everything that decides which pipeline a record loads. The token is not part of it. */
export interface IHfdLoadSpec {
  readonly key: string;
  readonly modelPath: string;
  readonly revision: string | undefined;
  readonly dtype: IHfdLoadOptions["dtype"];
  readonly ggufFile: string | undefined;
  readonly textEncoderGgufFile: string | undefined;
  readonly cpuOffload: boolean;
}

type HfdProviderConfig = NonNullable<HfDiffusersModelConfig["provider_config"]>;

export function hfdModelPath(model: HfDiffusersModelConfig | undefined): string {
  const path = model?.provider_config?.model_path;
  if (typeof path !== "string" || path.trim().length === 0) {
    throw new PermanentJobError("Hugging Face Diffusers: provider_config.model_path is required.");
  }
  return path.trim();
}

export function hfdLoadSpec(model: HfDiffusersModelConfig | undefined): IHfdLoadSpec {
  const modelPath = hfdModelPath(model);
  const pc = (model?.provider_config ?? {}) as HfdProviderConfig;
  const spec = {
    modelPath,
    revision: pc.revision,
    dtype: pc.dtype,
    ggufFile: pc.gguf_file,
    textEncoderGgufFile: pc.text_encoder_gguf_file,
    cpuOffload: pc.cpu_offload === true,
  };
  return { key: JSON.stringify(spec), ...spec };
}

/** What a record's files on disk are recorded under: everything that decides which ones it reads. */
export function hfdDiskKey(spec: IHfdLoadSpec): string {
  const { modelPath, revision, ggufFile, textEncoderGgufFile } = spec;
  return JSON.stringify([
    modelPath,
    revision ?? "main",
    ggufFile ?? null,
    textEncoderGgufFile ?? null,
  ]);
}

/**
 * A Hub token for gated repos: the record's resolved credential, else `HF_TOKEN` on a server.
 * Optional, since most checkpoints are public; never logged, keyed on or put in an error.
 */
function hfdToken(model: HfDiffusersModelConfig | undefined): string | undefined {
  const fromConfig = model?.provider_config?.credential_key;
  if (typeof fromConfig === "string" && fromConfig.length > 0) return fromConfig;
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
    ?.env;
  const fromEnv = env?.["HF_TOKEN"];
  return fromEnv && fromEnv.length > 0 ? fromEnv : undefined;
}

interface IEntry {
  readonly spec: IHfdLoadSpec;
  /**
   * Owned by the cache, never by a run: the SDK keeps a load signal for the pipeline's whole
   * life, so a run's own signal would break the pipeline for every later run.
   */
  readonly controller: AbortController;
  readonly emitters: Set<AiEmit<any>>;
  loading: Promise<IHfdPipeline> | undefined;
  pipeline: IHfdPipeline | undefined;
  /** Runs waiting on the load. When the last one gives up, the load is abandoned. */
  waiters: number;
  /** Runs holding the pipeline. An entry in use is never evicted or disposed under them. */
  inUse: number;
  /** Tail of the call chain: a pipeline takes one call at a time. */
  tail: Promise<void>;
  disposeWhenIdle: boolean;
  lastUsed: number;
}

const entries = new Map<string, IEntry>();
let maxPipelines = HF_DIFFUSERS_DEFAULT_MAX_PIPELINES;
let runtimeOptions: IHfdRuntimeOptions = {};

export interface IHfdPipelineCacheOptions extends IHfdRuntimeOptions {
  /** Pipelines kept resident at once (default 1). Idle ones beyond it are disposed, oldest first. */
  readonly maxPipelines?: number | undefined;
}

export function configureHfdPipelineCache(options: IHfdPipelineCacheOptions): void {
  if (options.maxPipelines !== undefined) {
    maxPipelines = Math.max(1, Math.floor(options.maxPipelines));
  }
  runtimeOptions = { dawnFlags: options.dawnFlags, cacheDir: options.cacheDir };
  configureHfdDiskCache(options.cacheDir);
}

function broadcast(entry: IEntry, message: string, progress: number | undefined): void {
  for (const emit of entry.emitters) {
    emit({ type: "phase", message, progress });
  }
}

/**
 * Folds per-component byte counts into one percentage, at most once per whole percent.
 *
 * The SDK reports bytes read back from its weight cache through the same `download` phase as
 * bytes off the network, flagging them `fromCache`. A load that has fetched nothing yet is
 * labelled as loading rather than downloading: every load after the first reads only the cache,
 * and calling that a download reads as the model being fetched again. Bytes from the disk cache
 * reach the SDK as a response, so it flags them as fetched; there the disk cache's count decides.
 */
function progressReporter(
  entry: IEntry,
  disk: IHfdDiskLoad | undefined
): (event: IHfdLoadProgressEvent) => void {
  const components = new Map<string, { loaded: number; total: number }>();
  let last = -1;
  let fetched = false;
  return (event) => {
    if (event.phase !== "download" && event.phase !== "loaded") return;
    if (typeof event.loaded !== "number" || typeof event.total !== "number" || event.total <= 0) {
      return;
    }
    const wasFetched = fetched;
    if (disk) {
      fetched ||= disk.networkBytes() > 0;
    } else if (event.phase === "download" && event.fromCache !== true) {
      fetched = true;
    }
    components.set(event.component ?? "", { loaded: event.loaded, total: event.total });
    let loaded = 0;
    let total = 0;
    for (const c of components.values()) {
      loaded += Math.min(c.loaded, c.total);
      total += c.total;
    }
    const percent = Math.floor((loaded / total) * 100);
    if (percent === last && fetched === wasFetched) return;
    last = percent;
    broadcast(entry, fetched ? "Downloading model" : "Loading model", percent);
  };
}

async function load(entry: IEntry, token: string | undefined): Promise<IHfdPipeline> {
  const { spec } = entry;
  const [sdk, runtime] = await Promise.all([loadHfdSdk(), ensureHfdRuntime(runtimeOptions)]);
  if (runtime.weightCache !== "disk") return loadPipeline(entry, token, sdk, runtime, undefined);

  if (spec.cpuOffload) await ensureHfdMemoryStore();
  const cache = await getHfdDiskCache();
  cache?.install();
  const disk = cache?.beginLoad(hfdDiskKey(spec), hfdModelRepos(sdk, spec.modelPath));
  try {
    const pipeline = await loadPipeline(entry, token, sdk, runtime, disk);
    await disk?.complete();
    return pipeline;
  } finally {
    disk?.end();
  }
}

async function loadPipeline(
  entry: IEntry,
  token: string | undefined,
  sdk: IHfdSdk,
  runtime: IHfdRuntimeState,
  disk: IHfdDiskLoad | undefined
): Promise<IHfdPipeline> {
  const { spec } = entry;
  const { profile } = resolveHfdProfile(spec.modelPath);
  const factory = profile.loader === "modular" ? sdk.ModularPipeline : sdk.DiffusionPipeline;

  broadcast(entry, "Checking model support", undefined);
  const availability = await factory.checkAvailability(spec.modelPath, {
    revision: spec.revision,
    gguf_file: spec.ggufFile,
  });
  if (!availability.ok) {
    throw new PermanentJobError(
      `Hugging Face Diffusers cannot run ${spec.modelPath} here: ${availability.reason ?? "unsupported"}`
    );
  }
  entry.controller.signal.throwIfAborted();

  const options: IHfdLoadOptions = {
    progress_callback: progressReporter(entry, disk),
    signal: entry.controller.signal,
    // Offload starts from local storage, so the first upload does not peak the GPU.
    ...(spec.cpuOffload ? { device_map: "cpu" as const } : {}),
    ...(spec.revision ? { revision: spec.revision } : {}),
    ...(spec.dtype ? { dtype: spec.dtype } : {}),
    ...(spec.ggufFile ? { gguf_file: spec.ggufFile } : {}),
    ...(spec.textEncoderGgufFile ? { text_encoder_gguf_file: spec.textEncoderGgufFile } : {}),
    ...(token ? { token } : {}),
  };
  const pipeline = await factory.from_pretrained(spec.modelPath, options);
  if (spec.cpuOffload) pipeline.enable_model_cpu_offload?.();

  // An offloading pipeline re-reads its weights from the cache on every call; any other one
  // now holds them on the GPU, and an in-memory cache would keep a second copy for nothing. With
  // weights on disk there is one only once an offloading pipeline has needed it.
  const inMemory = runtime.weightCache === "memory" || runtime.weightCache === "disk";
  if (inMemory && !spec.cpuOffload) {
    await dropHfdWeightChunks(hfdModelRepos(sdk, spec.modelPath)).catch(() => undefined);
  }
  return pipeline;
}

async function disposeEntry(entry: IEntry): Promise<void> {
  if (entries.get(entry.spec.key) === entry) entries.delete(entry.spec.key);
  const pipeline = entry.pipeline;
  entry.pipeline = undefined;
  if (entry.loading) entry.controller.abort(new Error("Pipeline unloaded"));
  if (pipeline) await pipeline.dispose().catch(() => undefined);
}

/** Disposes idle pipelines, oldest first, until `room` more fit under the cap. */
async function evictForRoom(room: number, keep: string): Promise<void> {
  const resident = [...entries.values()].filter((e) => e.spec.key !== keep);
  const idle = resident
    .filter((e) => e.pipeline && e.inUse === 0 && e.waiters === 0)
    .sort((a, b) => a.lastUsed - b.lastUsed);
  let excess = resident.length + room - maxPipelines;
  for (const entry of idle) {
    if (excess <= 0) break;
    await disposeEntry(entry);
    excess--;
  }
}

/**
 * Loads the record's pipeline or joins a load already running. A run that stops waiting
 * leaves the load to the others; the last one to leave abandons it.
 */
async function acquire(
  model: HfDiffusersModelConfig | undefined,
  emit: AiEmit<any>,
  signal: AbortSignal | undefined
): Promise<IEntry> {
  const spec = hfdLoadSpec(model);
  let entry = entries.get(spec.key);
  if (entry?.pipeline) {
    entry.lastUsed = Date.now();
    return entry;
  }
  if (!entry) {
    // Free GPU memory before the next multi-GB load starts, not after it lands.
    await evictForRoom(1, spec.key);
    entry = entries.get(spec.key);
  }
  if (!entry) {
    const created: IEntry = {
      spec,
      controller: new AbortController(),
      emitters: new Set(),
      loading: undefined,
      pipeline: undefined,
      waiters: 0,
      inUse: 0,
      tail: Promise.resolve(),
      disposeWhenIdle: false,
      lastUsed: Date.now(),
    };
    created.loading = load(created, hfdToken(model)).then(
      (pipeline) => {
        created.loading = undefined;
        if (created.controller.signal.aborted) {
          void pipeline.dispose().catch(() => undefined);
          throw created.controller.signal.reason;
        }
        created.pipeline = pipeline;
        return pipeline;
      },
      (err: unknown) => {
        created.loading = undefined;
        if (entries.get(spec.key) === created) entries.delete(spec.key);
        throw err;
      }
    );
    entries.set(spec.key, created);
    entry = created;
  } else if (entry.loading) {
    emit({
      type: "phase",
      message: "Waiting for an earlier load of this model to finish",
      progress: undefined,
    });
  }
  if (entry.pipeline) return entry;

  const joined = entry;
  joined.waiters++;
  joined.emitters.add(emit);
  try {
    await abortable(joined.loading!, signal);
  } finally {
    joined.waiters--;
    joined.emitters.delete(emit);
    if (joined.waiters === 0 && joined.loading) {
      void disposeEntry(joined);
    }
  }
  joined.lastUsed = Date.now();
  return joined;
}

/**
 * Loads the pipeline if it is not resident and returns once it is. Used by model.download,
 * where loading is the point: the SDK caches the weights as it streams them.
 */
export async function loadHfdPipeline(
  model: HfDiffusersModelConfig | undefined,
  emit: AiEmit<any>,
  signal: AbortSignal | undefined
): Promise<void> {
  await acquire(model, emit, signal);
}

/**
 * Runs `fn` with the record's pipeline, loading it first if needed. Calls on one pipeline are
 * serialized, since the SDK takes one at a time; the pipeline cannot be evicted mid-call.
 */
export async function withHfdPipeline<T>(
  model: HfDiffusersModelConfig | undefined,
  emit: AiEmit<any>,
  signal: AbortSignal | undefined,
  fn: (pipeline: IHfdPipeline) => Promise<T>
): Promise<T> {
  const entry = await acquire(model, emit, signal);
  entry.inUse++;
  const previous = entry.tail;
  let release!: () => void;
  const mine = new Promise<void>((resolve) => (release = resolve));
  // Chained behind the previous call, so a run that gives up while queued still cannot let
  // the next one start beside a call that is running.
  entry.tail = previous.then(() => mine);
  try {
    await abortable(previous, signal);
    const pipeline = entry.pipeline;
    if (!pipeline) throw new Error("Hugging Face Diffusers: the pipeline was unloaded");
    return await fn(pipeline);
  } finally {
    release();
    entry.inUse--;
    entry.lastUsed = Date.now();
    if (entry.inUse === 0 && entry.disposeWhenIdle) await disposeEntry(entry);
  }
}

/** Whether the record's pipeline is resident. */
export function isHfdPipelineLoaded(model: HfDiffusersModelConfig | undefined): boolean {
  const entry = entries.get(hfdLoadSpec(model).key);
  return entry?.pipeline !== undefined;
}

/** Whether a load of the record's pipeline is under way. */
export function isHfdPipelineLoading(model: HfDiffusersModelConfig | undefined): boolean {
  const entry = entries.get(hfdLoadSpec(model).key);
  return entry?.loading !== undefined;
}

/**
 * Unloads every pipeline of a repo, in any configuration. One in use goes when its last call
 * ends; a load other runs still wait on is left to finish.
 */
export async function unloadHfdPipelines(modelPath: string): Promise<void> {
  for (const entry of [...entries.values()]) {
    if (entry.spec.modelPath !== modelPath) continue;
    if (entry.inUse > 0) {
      entry.disposeWhenIdle = true;
    } else if (entry.pipeline || entry.waiters === 0) {
      await disposeEntry(entry);
    }
  }
}

/** Unloads everything, in use or not. For provider teardown. */
export async function clearHfdPipelines(): Promise<void> {
  await Promise.all([...entries.values()].map((entry) => disposeEntry(entry)));
}

/** @internal Test-only view of the cache. */
export function _hfdPipelineCacheSizeForTesting(): number {
  return entries.size;
}
