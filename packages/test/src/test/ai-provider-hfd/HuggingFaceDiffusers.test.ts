/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ModelRecord } from "@workglow/ai";
import { AiImageOutputTask, ProviderUnsupportedFeatureError } from "@workglow/ai";
import type { HfDiffusersModelConfig } from "@workglow/huggingface-diffusers/ai";
import {
  _testOnly,
  HF_DIFFUSERS,
  normalizeHfdModelId,
  registerHfdImageValidator,
  resolveHfdProfile,
} from "@workglow/huggingface-diffusers/ai";
import type {
  IHfdLoadOptions,
  IHfdLoadProgressEvent,
  IHfdRawImage,
  IHfdSdk,
} from "@workglow/huggingface-diffusers/ai-runtime";
import {
  _hfdPipelineCacheSizeForTesting,
  _resetHfdRuntimeForTesting,
  _setHfdSdkForTesting,
  buildHfdRunFns,
  clearHfdPipelines,
  closeHfdDiskCache,
  configureHfdPipelineCache,
  ensureHfdRuntime,
  HFD_Download,
  HFD_DownloadRemove,
  HFD_ImageEdit,
  HFD_ImageGenerate,
  HFD_ModelDispose,
  HFD_ModelInfo,
  HFD_ModelSearch,
  hfdCachedFiles,
  hfdModelRepos,
  hfdRepoUrlPrefix,
} from "@workglow/huggingface-diffusers/ai-runtime";
import { PermanentJobError } from "@workglow/job-queue";
import { imageValueFromBuffer, isNodeImageValue } from "@workglow/util/media";
import { IDBFactory, IDBKeyRange, IDBObjectStore as FDBObjectStore } from "fake-indexeddb";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { HuggingFaceDiffusersQueuedProvider, HFD_RUN_FN_SPECS } = _testOnly;

const BONSAI = "prism-ml/bonsai-image-ternary-4B-mlx-2bit";
const QWEN_GGUF = "unsloth/Qwen-Image-2.1-Turbo-GGUF";
const KANDINSKY = "kandinskylab/Kandinsky-ImageSR-2.0-Diffusers";
const WAN = "Wan-AI/Wan2.1-T2V-1.3B-Diffusers";

// ---------------------------------------------------------------------------
// Fake SDK
// ---------------------------------------------------------------------------

function rawImage(width = 2, height = 2): IHfdRawImage {
  const image: IHfdRawImage = {
    data: new Uint8ClampedArray(width * height * 4).fill(7),
    width,
    height,
    channels: 4,
    rgba: () => image,
  };
  return image;
}

interface IFakePipeline {
  (options: Readonly<Record<string, unknown>>): Promise<unknown>;
  readonly id: string;
  readonly calls: Readonly<Record<string, unknown>>[];
  readonly dispose: ReturnType<typeof vi.fn>;
  readonly enable_model_cpu_offload: ReturnType<typeof vi.fn>;
}

interface IFakeSdk extends IHfdSdk {
  readonly loads: { loader: string; id: string; options: IHfdLoadOptions | undefined }[];
  readonly pipelines: IFakePipeline[];
  /** Order of `load:<id>` / `dispose:<id>` events, to check eviction happens before a load. */
  readonly log: string[];
  availability: { ok: boolean; reason?: string };
  /** Progress events each load reports, in order. */
  progress: IHfdLoadProgressEvent[];
  /** Runs during each load, where the SDK would read the checkpoint's files. */
  readFiles: (() => Promise<void>) | undefined;
  /** When set, every load waits on it. */
  holdLoad: Promise<void> | undefined;
  /** When set, every call waits on it. */
  holdCall: Promise<void> | undefined;
  activeCalls: number;
  maxActiveCalls: number;
}

function makeSdk(): IFakeSdk {
  const sdk = {
    loads: [],
    pipelines: [],
    log: [],
    availability: { ok: true },
    progress: [{ phase: "download", component: "transformer", loaded: 50, total: 100 }],
    readFiles: undefined,
    holdLoad: undefined,
    holdCall: undefined,
    activeCalls: 0,
    maxActiveCalls: 0,
  } as unknown as IFakeSdk;

  const factory = (loader: string) => ({
    checkAvailability: vi.fn(async () => sdk.availability),
    from_pretrained: vi.fn(async (id: string, options?: IHfdLoadOptions) => {
      sdk.loads.push({ loader, id, options });
      sdk.log.push(`load:${id}`);
      await sdk.readFiles?.();
      for (const event of sdk.progress) options?.progress_callback?.(event);
      if (sdk.holdLoad) await sdk.holdLoad;
      options?.signal?.throwIfAborted();
      const calls: Record<string, unknown>[] = [];
      const pipe = Object.assign(
        async (callOptions: Readonly<Record<string, unknown>>) => {
          sdk.activeCalls++;
          sdk.maxActiveCalls = Math.max(sdk.maxActiveCalls, sdk.activeCalls);
          calls.push(callOptions);
          try {
            if (sdk.holdCall) await sdk.holdCall;
            return loader === "modular" ? [rawImage()] : { images: [rawImage()] };
          } finally {
            sdk.activeCalls--;
          }
        },
        {
          id,
          calls,
          dispose: vi.fn(async () => {
            sdk.log.push(`dispose:${id}`);
          }),
          enable_model_cpu_offload: vi.fn(),
        }
      ) as IFakePipeline;
      sdk.pipelines.push(pipe);
      return pipe;
    }),
  });

  class FakeGenerator {
    seed: number | undefined;
    manual_seed(seed: number): this {
      this.seed = seed;
      return this;
    }
  }

  Object.assign(sdk, {
    DiffusionPipeline: factory("diffusion"),
    ModularPipeline: factory("modular"),
    Generator: FakeGenerator,
    SUPPORTED_MODELS: {
      [BONSAI]: { kind: "pipeline", pipeline: "Flux2KleinPipeline" },
      [QWEN_GGUF]: {
        kind: "pipeline",
        pipeline: "QwenImage21Pipeline",
        base: "Qwen/Qwen-Image-2.1-Turbo",
        gguf: ["qwen-image-2.1-turbo-Q4_K_M.gguf", "qwen-image-2.1-turbo-Q8_0.gguf"],
        text_encoder_gguf: [{ repo: "unsloth/Qwen3-VL-8B-Instruct-GGUF", files: ["a.gguf"] }],
      },
      [KANDINSKY]: { kind: "pipeline", pipeline: "KandinskyImageSRModularPipeline" },
      [WAN]: { kind: "pipeline", pipeline: "WanPipeline" },
      "linoyts/Qwen-Image-2.1-DMD2-2steps": { kind: "lora", pipeline: "QwenImage21Pipeline" },
    },
  });
  return sdk;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function cfg(model_path: string, extra: Record<string, unknown> = {}): HfDiffusersModelConfig {
  return {
    model_id: `diffusers:${model_path}`,
    provider: HF_DIFFUSERS,
    provider_config: { model_path, ...extra },
  } as HfDiffusersModelConfig;
}

function record(model_path: string, capabilities: string[] = []): ModelRecord {
  return {
    model_id: model_path,
    title: model_path,
    description: "",
    provider: HF_DIFFUSERS,
    provider_config: { model_path },
    capabilities,
    metadata: {},
  } as ModelRecord;
}

function collector(): { events: any[]; emit: (event: any) => void } {
  const events: any[] = [];
  return { events, emit: (event) => events.push(event) };
}

function signal(): AbortSignal {
  return new AbortController().signal;
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

async function generate(model: HfDiffusersModelConfig, input: Record<string, unknown> = {}) {
  const { events, emit } = collector();
  await HFD_ImageGenerate({ model, prompt: "a bonsai", ...input } as any, model, signal(), emit);
  return events;
}

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function openCache(name = "bonsai-image-v1"): Promise<IDBDatabase> {
  const r = indexedDB.open(name, 2);
  r.onupgradeneeded = () => {
    r.result.createObjectStore("chunks");
    r.result.createObjectStore("meta");
  };
  return req(r);
}

/** Writes a file header and its weight ranges the way the SDK does. */
async function seedFile(url: string, size: number, ranges: [number, number][]): Promise<void> {
  const db = await openCache();
  const tx = db.transaction(["chunks", "meta"], "readwrite");
  tx.objectStore("meta").put({ size, dataStart: 8, header: {} }, url);
  for (const [start, end] of ranges) {
    tx.objectStore("chunks").put(new Uint8Array(end - start), [url, start, end]);
  }
  await new Promise<void>((resolve) => (tx.oncomplete = () => resolve()));
  db.close();
}

async function storeCounts(): Promise<{ chunks: number; meta: number }> {
  const db = await openCache();
  const tx = db.transaction(["chunks", "meta"], "readonly");
  const [chunks, meta] = await Promise.all([
    req(tx.objectStore("chunks").count()),
    req(tx.objectStore("meta").count()),
  ]);
  db.close();
  return { chunks, meta };
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

const originalIndexedDb = (globalThis as { indexedDB?: unknown }).indexedDB;
const originalKeyRange = (globalThis as { IDBKeyRange?: unknown }).IDBKeyRange;
let sdk: IFakeSdk;

beforeEach(() => {
  Object.assign(globalThis, { indexedDB: new IDBFactory(), IDBKeyRange });
  sdk = makeSdk();
  _setHfdSdkForTesting(sdk);
  _resetHfdRuntimeForTesting({ gpu: "native", weightCache: "memory" });
  configureHfdPipelineCache({ maxPipelines: 1 });
});

afterEach(async () => {
  await clearHfdPipelines();
  _setHfdSdkForTesting(undefined);
  _resetHfdRuntimeForTesting();
});

afterAll(() => {
  Object.assign(globalThis, { indexedDB: originalIndexedDb, IDBKeyRange: originalKeyRange });
});

// ---------------------------------------------------------------------------
// Profiles and capabilities
// ---------------------------------------------------------------------------

describe("HF Diffusers profiles", () => {
  it("normalizes Hub URLs and casing to the row key", () => {
    expect(normalizeHfdModelId(`https://huggingface.co/${BONSAI}/tree/main`)).toBe(
      BONSAI.toLowerCase()
    );
    expect(resolveHfdProfile(BONSAI.toUpperCase()).source).toBe("table");
  });

  it("loads FLUX.3 Klein and Kandinsky ImageSR through the modular factory only", () => {
    expect(resolveHfdProfile("unsloth/flux-3-image-klein-GGUF").profile.loader).toBe("modular");
    expect(resolveHfdProfile(KANDINSKY).profile.loader).toBe("modular");
    expect(resolveHfdProfile(BONSAI).profile.loader).toBe("diffusion");
  });
});

describe("HuggingFaceDiffusersQueuedProvider.inferCapabilities", () => {
  const provider = new HuggingFaceDiffusersQueuedProvider();
  const lifecycle = [
    "model.dispose",
    "model.download",
    "model.download-remove",
    "model.info",
    "model.search",
  ];

  it("gives a text-to-image checkpoint generation and the lifecycle", () => {
    expect([...provider.inferCapabilities(record(BONSAI))].sort()).toEqual(
      ["image.generation", ...lifecycle].sort()
    );
  });

  it("adds editing where the pipeline takes condition images", () => {
    expect(provider.inferCapabilities(record(QWEN_GGUF))).toContain("image.editing");
  });

  it("gives an upscaler editing only", () => {
    const caps = provider.inferCapabilities(record(KANDINSKY));
    expect(caps).toContain("image.editing");
    expect(caps).not.toContain("image.generation");
  });

  it("gives a video checkpoint the lifecycle and no image task", () => {
    expect([...provider.inferCapabilities(record(WAN))].sort()).toEqual(lifecycle);
  });

  it("keeps what an unrecognized record declared", () => {
    expect(provider.inferCapabilities(record("someone/else", ["image.generation"]))).toEqual([
      "image.generation",
    ]);
    expect(provider.inferCapabilities(record("someone/else"))).toEqual([
      "model.info",
      "model.search",
    ]);
  });

  it("registers run-fns in the order of the capability sets", () => {
    expect(buildHfdRunFns().map((r) => r.serves)).toEqual(HFD_RUN_FN_SPECS.map((s) => s.serves));
  });

  it("prices every model as free and local", () => {
    expect(provider.modelPricing(cfg(BONSAI))).toBeDefined();
    expect(provider.modelPricing({ ...cfg(BONSAI), provider: "OTHER" })).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Load, reuse, unload
// ---------------------------------------------------------------------------

describe("HF Diffusers pipeline lifecycle", () => {
  it("loads once and reuses the pipeline across calls", async () => {
    const model = cfg(BONSAI);
    await generate(model);
    await generate(model);
    expect(sdk.loads).toHaveLength(1);
    expect(sdk.pipelines[0]!.calls).toHaveLength(2);
  });

  it("never hands a run's signal to the load, whose signal outlives the run", async () => {
    const model = cfg(BONSAI);
    const run = new AbortController();
    await HFD_ImageGenerate({ model, prompt: "x" } as any, model, run.signal, () => {});
    expect(sdk.loads[0]!.options?.signal).toBeDefined();
    expect(sdk.loads[0]!.options?.signal).not.toBe(run.signal);
    expect(sdk.pipelines[0]!.calls[0]!["signal"]).toBe(run.signal);
  });

  it("reports load progress as phase events", async () => {
    const events = await generate(cfg(BONSAI));
    expect(events).toContainEqual({ type: "phase", message: "Downloading model", progress: 50 });
  });

  it("labels a load read back from the weight cache as loading, not downloading", async () => {
    sdk.progress = [
      { phase: "download", component: "transformer", loaded: 50, total: 100, fromCache: true },
      { phase: "download", component: "transformer", loaded: 100, total: 100, fromCache: true },
    ];
    const events = await generate(cfg(BONSAI));
    const labels = events.filter((e: any) => e.type === "phase").map((e: any) => e.message);
    expect(labels).toContain("Loading model");
    expect(labels).not.toContain("Downloading model");
  });

  it("switches to downloading once a byte comes off the network", async () => {
    sdk.progress = [
      { phase: "download", component: "transformer", loaded: 50, total: 100, fromCache: true },
      { phase: "download", component: "transformer", loaded: 50, total: 100, fromCache: false },
      { phase: "download", component: "transformer", loaded: 75, total: 100, fromCache: true },
    ];
    const events = await generate(cfg(BONSAI));
    const phases = events.filter((e: any) => e.type === "phase" && e.progress !== undefined);
    expect(phases).toEqual([
      { type: "phase", message: "Loading model", progress: 50 },
      { type: "phase", message: "Downloading model", progress: 50 },
      { type: "phase", message: "Downloading model", progress: 75 },
    ]);
  });

  it("joins a load already under way instead of starting a second", async () => {
    const gate = deferred();
    sdk.holdLoad = gate.promise;
    const model = cfg(BONSAI);
    const first = generate(model);
    const second = generate(model);
    await vi.waitFor(() => expect(sdk.loads).toHaveLength(1));
    gate.resolve();
    await Promise.all([first, second]);
    expect(sdk.loads).toHaveLength(1);
    expect(sdk.pipelines[0]!.calls).toHaveLength(2);
  });

  it("runs one call at a time on a pipeline", async () => {
    const gate = deferred();
    const model = cfg(BONSAI);
    await HFD_Download({ model } as any, model, signal(), () => {});
    sdk.holdCall = gate.promise;
    const calls = [generate(model), generate(model), generate(model)];
    await vi.waitFor(() => expect(sdk.activeCalls).toBe(1));
    gate.resolve();
    await Promise.all(calls);
    expect(sdk.maxActiveCalls).toBe(1);
  });

  it("keeps the queue ordered when a waiting run gives up", async () => {
    const gate = deferred();
    const model = cfg(BONSAI);
    await HFD_Download({ model } as any, model, signal(), () => {});
    sdk.holdCall = gate.promise;
    const running = generate(model);
    await vi.waitFor(() => expect(sdk.activeCalls).toBe(1));
    const quitter = new AbortController();
    const waiting = HFD_ImageGenerate(
      { model, prompt: "x" } as any,
      model,
      quitter.signal,
      () => {}
    );
    quitter.abort(new Error("stop"));
    await expect(waiting).rejects.toThrow("stop");
    const next = generate(model);
    await new Promise((r) => setTimeout(r, 10));
    expect(sdk.maxActiveCalls).toBe(1);
    gate.resolve();
    await Promise.all([running, next]);
    expect(sdk.maxActiveCalls).toBe(1);
  });

  it("abandons a load when its only waiter gives up", async () => {
    const gate = deferred();
    sdk.holdLoad = gate.promise;
    const model = cfg(BONSAI);
    const run = new AbortController();
    const pending = HFD_Download({ model } as any, model, run.signal, () => {});
    await vi.waitFor(() => expect(sdk.loads).toHaveLength(1));
    run.abort(new Error("cancelled"));
    await expect(pending).rejects.toThrow("cancelled");
    expect(sdk.loads[0]!.options?.signal?.aborted).toBe(true);
    expect(_hfdPipelineCacheSizeForTesting()).toBe(0);
    gate.resolve();
  });

  it("disposes the idle pipeline before loading another past the cap", async () => {
    await generate(cfg(BONSAI));
    await generate(cfg(QWEN_GGUF));
    expect(sdk.log).toEqual([`load:${BONSAI}`, `dispose:${BONSAI}`, `load:${QWEN_GGUF}`]);
  });

  it("keeps pipelines up to a raised cap", async () => {
    configureHfdPipelineCache({ maxPipelines: 2 });
    await generate(cfg(BONSAI));
    await generate(cfg(QWEN_GGUF));
    expect(sdk.log).not.toContain(`dispose:${BONSAI}`);
  });

  it("model.dispose unloads the pipeline and the next call loads it again", async () => {
    const model = cfg(BONSAI);
    await generate(model);
    const { events, emit } = collector();
    await HFD_ModelDispose({ model } as any, model, signal(), emit);
    expect(sdk.pipelines[0]!.dispose).toHaveBeenCalledOnce();
    expect(events.at(-1)).toEqual({ type: "finish", data: { model: model.model_id } });
    await generate(model);
    expect(sdk.loads).toHaveLength(2);
  });

  it("model.dispose waits for a call in progress before unloading", async () => {
    const gate = deferred();
    const model = cfg(BONSAI);
    await HFD_Download({ model } as any, model, signal(), () => {});
    sdk.holdCall = gate.promise;
    const running = generate(model);
    await vi.waitFor(() => expect(sdk.activeCalls).toBe(1));
    await HFD_ModelDispose({ model } as any, model, signal(), () => {});
    expect(sdk.pipelines[0]!.dispose).not.toHaveBeenCalled();
    gate.resolve();
    await running;
    expect(sdk.pipelines[0]!.dispose).toHaveBeenCalledOnce();
  });

  it("refuses a checkpoint the SDK reports unavailable, permanently", async () => {
    sdk.availability = { ok: false, reason: "binding exceeds maxStorageBufferBindingSize" };
    const err = await generate(cfg(BONSAI)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PermanentJobError);
    expect(String(err)).toContain("maxStorageBufferBindingSize");
    expect(_hfdPipelineCacheSizeForTesting()).toBe(0);
  });

  it("loads an offloading pipeline from local storage and enables offload", async () => {
    await generate(cfg(BONSAI, { cpu_offload: true }));
    expect(sdk.loads[0]!.options?.device_map).toBe("cpu");
    expect(sdk.pipelines[0]!.enable_model_cpu_offload).toHaveBeenCalledOnce();
  });

  it("passes the load options a record names, and a token without keying on it", async () => {
    const model = cfg(QWEN_GGUF, {
      revision: "main",
      gguf_file: "qwen-image-2.1-turbo-Q8_0.gguf",
      credential_key: "hf_secret",
    });
    await generate(model);
    expect(sdk.loads[0]!.options).toMatchObject({
      revision: "main",
      gguf_file: "qwen-image-2.1-turbo-Q8_0.gguf",
      token: "hf_secret",
    });
    await generate(
      cfg(QWEN_GGUF, { revision: "main", gguf_file: "qwen-image-2.1-turbo-Q8_0.gguf" })
    );
    expect(sdk.loads).toHaveLength(1);
  });

  it("model.download loads and leaves the pipeline resident", async () => {
    const model = cfg(BONSAI);
    const { events, emit } = collector();
    await HFD_Download({ model } as any, model, signal(), emit);
    expect(events.at(-1)).toEqual({ type: "finish", data: { model } });
    await generate(model);
    expect(sdk.loads).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Image calls
// ---------------------------------------------------------------------------

describe("HF Diffusers image run-fns", () => {
  it("emits the image as one snapshot then an empty finish", async () => {
    const events = await generate(cfg(BONSAI));
    const snapshots = events.filter((e) => e.type === "snapshot");
    expect(snapshots).toHaveLength(1);
    const image = snapshots[0].data.image;
    expect(isNodeImageValue(image)).toBe(true);
    expect(image).toMatchObject({ format: "raw-rgba", width: 2, height: 2 });
    expect(events.at(-1)).toEqual({ type: "finish", data: {} });
  });

  it("maps seed, aspect ratio and provider options onto the call", async () => {
    await generate(cfg(BONSAI), {
      seed: 42,
      aspectRatio: "16:9",
      providerOptions: { num_inference_steps: 6, signal: "ignored" },
    });
    const call = sdk.pipelines[0]!.calls[0]!;
    expect(call).toMatchObject({
      prompt: "a bonsai",
      width: 1344,
      height: 768,
      num_inference_steps: 6,
    });
    expect((call["generator"] as { seed: number }).seed).toBe(42);
    expect(call["signal"]).toBeInstanceOf(AbortSignal);
  });

  it("reports denoising steps as progress", async () => {
    sdk.holdCall = undefined;
    const model = cfg(BONSAI);
    const { events, emit } = collector();
    const origin = sdk.DiffusionPipeline.from_pretrained;
    (sdk.DiffusionPipeline as { from_pretrained: unknown }).from_pretrained = async (
      id: string,
      options?: IHfdLoadOptions
    ) => {
      const pipe = await origin(id, options);
      return Object.assign(async (opts: Record<string, unknown>) => {
        const progress = opts["progress_callback"] as (s: string, a?: number, b?: number) => void;
        progress("text_encoder");
        progress("denoise", 2, 4);
        return pipe(opts);
      }, pipe);
    };
    await HFD_ImageGenerate({ model, prompt: "x" } as any, model, signal(), emit);
    expect(events).toContainEqual({
      type: "phase",
      message: "Encoding prompt",
      progress: undefined,
    });
    expect(events).toContainEqual({
      type: "phase",
      message: "Denoising step 2 of 4",
      progress: 50,
    });
  });

  it("hands Qwen the input and additional images as an array of condition pictures", async () => {
    const model = cfg(QWEN_GGUF);
    const pixels = (w: number, h: number) =>
      imageValueFromBuffer(Buffer.alloc(w * h * 4, 1), "raw-rgba", w, h);
    await HFD_ImageEdit(
      {
        model,
        prompt: "Picture 1 in the style of Picture 2",
        image: pixels(2, 2),
        additionalImages: [pixels(3, 1)],
      } as any,
      model,
      signal(),
      () => {}
    );
    const images = sdk.pipelines[0]!.calls[0]!["image"] as { width: number; height: number }[];
    expect(images.map((i) => [i.width, i.height])).toEqual([
      [2, 2],
      [3, 1],
    ]);
  });

  it("upscales through the modular pipeline with no prompt and reads its array result", async () => {
    const model = cfg(KANDINSKY);
    const { events, emit } = collector();
    await HFD_ImageEdit(
      {
        model,
        prompt: "",
        image: imageValueFromBuffer(Buffer.alloc(16), "raw-rgba", 2, 2),
        providerOptions: { upscale_factor: 2 },
      } as any,
      model,
      signal(),
      emit
    );
    expect(sdk.loads[0]!.loader).toBe("modular");
    const call = sdk.pipelines[0]!.calls[0]!;
    expect(call).toMatchObject({ output: "images", upscale_factor: 2 });
    expect(call).not.toHaveProperty("prompt");
    expect(events.some((e) => e.type === "snapshot")).toBe(true);
  });

  it("refuses options the pipeline cannot honor before loading", async () => {
    await expect(generate(cfg(BONSAI), { negativePrompt: "blurry" })).rejects.toBeInstanceOf(
      ProviderUnsupportedFeatureError
    );
    await expect(generate(cfg(BONSAI), { seed: -1 })).rejects.toBeInstanceOf(
      ProviderUnsupportedFeatureError
    );
    expect(sdk.loads).toHaveLength(0);
  });

  it("registers a validator refusing a mask and an upscaler aspect ratio", () => {
    let validate: ((t: string, i: Record<string, unknown>, m: any) => unknown) | undefined;
    const spy = vi
      .spyOn(AiImageOutputTask, "registerProviderImageValidator")
      .mockImplementation((name, fn) => {
        if (name === HF_DIFFUSERS) validate = fn;
      });
    try {
      registerHfdImageValidator();
    } finally {
      spy.mockRestore();
    }
    expect(validate).toBeDefined();
    expect(() => validate!("ImageEditTask", { mask: {} }, cfg(QWEN_GGUF))).toThrow(
      ProviderUnsupportedFeatureError
    );
    expect(() => validate!("ImageEditTask", { aspectRatio: "1:1" }, cfg(KANDINSKY))).toThrow(
      ProviderUnsupportedFeatureError
    );
    expect(() => validate!("ImageGenerateTask", { prompt: "x" }, cfg(BONSAI))).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// Weight cache: info, remove, in-memory policy
// ---------------------------------------------------------------------------

describe("HF Diffusers weight cache", () => {
  const bonsaiFile = `${hfdRepoUrlPrefix(BONSAI)}main/transformer/model.safetensors`;
  const otherFile = `${hfdRepoUrlPrefix("Qwen/Qwen-Image-2.1-Turbo")}main/vae/model.safetensors`;

  it("names every repo a checkpoint reads", () => {
    expect(hfdModelRepos(sdk, QWEN_GGUF)).toEqual([
      QWEN_GGUF,
      "Qwen/Qwen-Image-2.1-Turbo",
      "unsloth/Qwen3-VL-8B-Instruct-GGUF",
    ]);
  });

  it("reports cached files and byte counts per repo", async () => {
    await seedFile(bonsaiFile, 1000, [
      [8, 508],
      [508, 1000],
    ]);
    await seedFile(otherFile, 50, [[8, 50]]);
    const files = await hfdCachedFiles([BONSAI]);
    expect(files).toEqual([{ url: bonsaiFile, size: 1000, cachedBytes: 992 }]);
  });

  it("reports a failed read once, leaving no second rejection unhandled", async () => {
    await seedFile(`${hfdRepoUrlPrefix(BONSAI)}main/a.safetensors`, 100, [[0, 10]]);
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => void unhandled.push(reason);
    const listeners = process.listeners("unhandledRejection");
    process.removeAllListeners("unhandledRejection");
    process.on("unhandledRejection", onUnhandled);
    const getAll = vi.spyOn(FDBObjectStore.prototype, "getAll").mockImplementation(function (
      this: IDBObjectStore
    ) {
      // The transaction fails under its reads, as it does when the store cannot be read.
      const failing = this.getAllKeys();
      queueMicrotask(() => {
        this.transaction.abort();
      });
      return failing as unknown as IDBRequest<unknown[]>;
    } as never);
    try {
      await expect(hfdCachedFiles([BONSAI])).rejects.toBeDefined();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unhandled).toEqual([]);
    } finally {
      getAll.mockRestore();
      process.off("unhandledRejection", onUnhandled);
      for (const listener of listeners) process.on("unhandledRejection", listener);
    }
  });

  it("model.info reads cache state and residency without loading", async () => {
    const model = cfg(BONSAI);
    const info = async () => {
      const { events, emit } = collector();
      await HFD_ModelInfo({ model } as any, model, signal(), emit);
      return events.at(-1).data;
    };
    expect(await info()).toMatchObject({ is_cached: false, is_loaded: false, file_sizes: null });
    await seedFile(bonsaiFile, 1000, [[8, 1000]]);
    expect(await info()).toMatchObject({ is_cached: true, file_sizes: { [bonsaiFile]: 1000 } });
    await HFD_Download({ model } as any, model, signal(), () => {});
    expect(await info()).toMatchObject({ is_loaded: true });
    expect(sdk.loads).toHaveLength(1);
  });

  it("model.info lists a GGUF repo's quantizations", async () => {
    const model = cfg(QWEN_GGUF);
    const { events, emit } = collector();
    await HFD_ModelInfo({ model } as any, model, signal(), emit);
    expect(events.at(-1).data.quantizations).toEqual([
      "qwen-image-2.1-turbo-Q4_K_M.gguf",
      "qwen-image-2.1-turbo-Q8_0.gguf",
    ]);
  });

  it("model.download-remove unloads and deletes only that checkpoint's repos", async () => {
    const model = cfg(BONSAI);
    await HFD_Download({ model } as any, model, signal(), () => {});
    await seedFile(bonsaiFile, 1000, [[8, 1000]]);
    await seedFile(otherFile, 50, [[8, 50]]);
    const { events, emit } = collector();
    await HFD_DownloadRemove({ model } as any, model, signal(), emit);
    expect(sdk.pipelines[0]!.dispose).toHaveBeenCalledOnce();
    expect(await storeCounts()).toEqual({ chunks: 1, meta: 1 });
    expect(await hfdCachedFiles(["Qwen/Qwen-Image-2.1-Turbo"])).toHaveLength(1);
    expect(events.at(-1)).toEqual({ type: "finish", data: { model } });
  });

  it("drops an in-memory cache's weights once a pipeline holds them, keeping headers", async () => {
    await seedFile(bonsaiFile, 1000, [[8, 1000]]);
    await generate(cfg(BONSAI));
    expect(await storeCounts()).toEqual({ chunks: 0, meta: 1 });
  });

  it("keeps an in-memory cache's weights for an offloading pipeline", async () => {
    await seedFile(bonsaiFile, 1000, [[8, 1000]]);
    await generate(cfg(BONSAI, { cpu_offload: true }));
    expect(await storeCounts()).toEqual({ chunks: 1, meta: 1 });
  });

  it("keeps a persistent cache's weights", async () => {
    _resetHfdRuntimeForTesting({ gpu: "native", weightCache: "indexeddb" });
    await seedFile(bonsaiFile, 1000, [[8, 1000]]);
    await generate(cfg(BONSAI));
    expect(await storeCounts()).toEqual({ chunks: 1, meta: 1 });
  });
});

describe("HF Diffusers weights on disk", () => {
  const file = `${hfdRepoUrlPrefix(BONSAI)}main/transformer/model.safetensors`;
  const originalFetch = globalThis.fetch;
  const model = cfg(BONSAI);
  let cacheDir = "";
  let online = true;

  /** The Hub and its CDN, for one 1000-byte file. */
  const network = async (input: unknown, init?: RequestInit): Promise<Response> => {
    if (!online) throw new TypeError("fetch failed");
    if (init?.method === "HEAD") {
      return new Response(null, {
        headers: { "x-linked-etag": `"v1"`, "x-linked-size": "1000", "x-seen": String(input) },
      });
    }
    const [, begin, end] = /bytes=(\d+)-(\d+)/.exec(new Headers(init?.headers).get("range")!)!;
    return new Response(new Uint8Array(Number(end) + 1 - Number(begin)), { status: 206 });
  };

  /** Forgets everything but the disk, as a restarted worker would. */
  async function restart(): Promise<void> {
    await clearHfdPipelines();
    closeHfdDiskCache();
    // Uninstalling follows the cache's own opening, a few microtasks on.
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  async function info(of: HfDiffusersModelConfig = model) {
    const { events, emit } = collector();
    await HFD_ModelInfo({ model: of } as any, of, signal(), emit);
    return events.at(-1).data;
  }

  async function labels(of: HfDiffusersModelConfig = model): Promise<string[]> {
    const { events, emit } = collector();
    await HFD_Download({ model: of } as any, of, signal(), emit);
    return events.filter((e) => e.progress !== undefined).map((e) => e.message);
  }

  beforeEach(async () => {
    online = true;
    globalThis.fetch = network as typeof fetch;
    delete (globalThis as { indexedDB?: unknown }).indexedDB;
    cacheDir = await fs.mkdtemp(path.join(tmpdir(), "hfd-provider-"));
    _resetHfdRuntimeForTesting({ gpu: "native", weightCache: "disk" });
    configureHfdPipelineCache({ maxPipelines: 1, cacheDir });
    sdk.readFiles = async () => {
      const response = await fetch(file, { headers: { range: "bytes=0-499" } });
      await response.arrayBuffer();
    };
  });

  afterEach(async () => {
    await restart();
    configureHfdPipelineCache({});
    globalThis.fetch = originalFetch;
    await fs.rm(cacheDir, { recursive: true, force: true });
  });

  it("loads offline after a restart, and says it is loading rather than downloading", async () => {
    expect(await info()).toMatchObject({ is_cached: false, file_sizes: null });
    expect(await labels()).toEqual(["Downloading model"]);
    await restart();
    online = false;
    expect(await info()).toMatchObject({
      is_cached: true,
      is_loaded: false,
      file_sizes: { [file]: 1000 },
    });
    expect(await labels()).toEqual(["Loading model"]);
  });

  it("does not report a load that failed partway as cached", async () => {
    const read = sdk.readFiles!;
    sdk.readFiles = async () => {
      await read();
      throw new Error("lost the connection");
    };
    await expect(labels()).rejects.toThrow("lost the connection");
    expect(await info()).toMatchObject({ is_cached: false, file_sizes: { [file]: 1000 } });
  });

  it("tells quantizations of one repo apart", async () => {
    await labels();
    expect(await info(cfg(BONSAI, { dtype: "float16" }))).toMatchObject({ is_cached: true });
    expect(await info(cfg(BONSAI, { gguf_file: "a.gguf" }))).toMatchObject({ is_cached: false });
    expect(await info(cfg(BONSAI, { revision: "v2" }))).toMatchObject({ is_cached: false });
  });

  it("model.download-remove deletes the files", async () => {
    await labels();
    await HFD_DownloadRemove({ model } as any, model, signal(), () => {});
    expect(await info()).toMatchObject({ is_cached: false, is_loaded: false, file_sizes: null });
    expect(await fs.readdir(path.join(cacheDir, "v1", "loads"))).toEqual([]);
  });

  it("keeps a copy in memory only for an offloading pipeline", async () => {
    await labels();
    expect((globalThis as { indexedDB?: unknown }).indexedDB).toBeUndefined();
    await labels(cfg(BONSAI, { cpu_offload: true }));
    expect((globalThis as { indexedDB?: unknown }).indexedDB).toBeDefined();
    await seedFile(file, 1000, [[0, 500]]);
    await restart();
    await labels();
    expect(await storeCounts()).toEqual({ chunks: 0, meta: 1 });
  });

  it("leaves the global fetch alone without a cache folder", async () => {
    configureHfdPipelineCache({ maxPipelines: 1 });
    _resetHfdRuntimeForTesting({ gpu: "native", weightCache: "memory" });
    await labels();
    expect(globalThis.fetch).toBe(network);
  });
});

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

describe("HF Diffusers runtime", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");

  beforeEach(() => {
    Object.defineProperty(globalThis, "navigator", {
      value: { gpu: { requestAdapter: async () => ({}) } },
      configurable: true,
    });
    delete (globalThis as { indexedDB?: unknown }).indexedDB;
    _resetHfdRuntimeForTesting();
  });

  afterEach(() => {
    if (original) Object.defineProperty(globalThis, "navigator", original);
    else delete (globalThis as { navigator?: unknown }).navigator;
  });

  it("follows a cache folder configured or dropped after the first load", async () => {
    expect((await ensureHfdRuntime({})).weightCache).toBe("memory");
    expect((await ensureHfdRuntime({ cacheDir: "/models" })).weightCache).toBe("disk");
    expect((await ensureHfdRuntime({})).weightCache).toBe("memory");
  });
});

describe("HF Diffusers model.search", () => {
  it("lists the SDK's image and upscale checkpoints, with their capabilities", async () => {
    const { events, emit } = collector();
    await HFD_ModelSearch({ provider: HF_DIFFUSERS } as any, undefined, signal(), emit);
    const results = events.at(-1).data.results as { id: string; record: ModelRecord }[];
    expect(results.map((r) => r.id).sort()).toEqual([BONSAI, KANDINSKY, QWEN_GGUF].sort());
    const qwen = results.find((r) => r.id === QWEN_GGUF)!;
    expect(qwen.record.provider_config).toEqual({ model_path: QWEN_GGUF });
    expect(qwen.record.capabilities).toContain("image.editing");
  });

  it("filters by query", async () => {
    const { events, emit } = collector();
    await HFD_ModelSearch(
      { provider: HF_DIFFUSERS, query: "kandinsky" } as any,
      undefined,
      signal(),
      emit
    );
    expect(events.at(-1).data.results.map((r: { id: string }) => r.id)).toEqual([KANDINSKY]);
  });
});
