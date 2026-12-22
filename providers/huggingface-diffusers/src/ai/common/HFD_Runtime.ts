/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { PermanentJobError } from "@workglow/job-queue";

export interface IHfdRuntimeOptions {
  /**
   * Dawn toggles for the server-side `webgpu` addon, as `create()` takes them, e.g.
   * `["enable-dawn-features=allow_unsafe_apis"]`. Ignored where WebGPU is native.
   */
  readonly dawnFlags?: readonly string[] | undefined;
  /**
   * Folder that keeps model files between runs on Node and Bun, so a model is downloaded once
   * and loads offline. Unset, weights live only in memory. Ignored in a browser, which has
   * IndexedDB. Anyone who can read the folder can read what is in it, gated models included.
   */
  readonly cacheDir?: string | undefined;
}

/**
 * Where the SDK's weights are kept: the platform's IndexedDB, files under `cacheDir`, an
 * in-memory IndexedDB, or nowhere.
 */
export type HfdWeightCacheKind = "indexeddb" | "disk" | "memory" | "none";

export interface IHfdRuntimeState {
  readonly gpu: "native" | "dawn";
  readonly weightCache: HfdWeightCacheKind;
}

interface IWebGpuModule {
  readonly create: (flags: string[]) => unknown;
  readonly globals: Record<string, unknown>;
}

interface IFakeIndexedDbModule {
  readonly indexedDB: unknown;
  readonly IDBKeyRange: unknown;
}

interface IGpuLike {
  requestAdapter(options?: { powerPreference?: string }): Promise<unknown>;
}

/**
 * Server-only modules, named through variables: a browser bundler must not try to resolve
 * them, and `webgpu` is an optional peer whose types need not be installed to build.
 */
const WEBGPU_MODULE = "webgpu";
const FAKE_INDEXEDDB_MODULE = "fake-indexeddb";

let _runtime: Promise<IHfdRuntimeState> | undefined;
let _state: IHfdRuntimeState | undefined;

export function isHfdServerRuntime(): boolean {
  const proc = (globalThis as { process?: { versions?: { node?: string } } }).process;
  return typeof proc?.versions?.node === "string";
}

function navigatorGpu(): IGpuLike | undefined {
  const nav = (globalThis as { navigator?: { gpu?: IGpuLike } }).navigator;
  return nav?.gpu;
}

async function installDawn(flags: readonly string[]): Promise<void> {
  let mod: IWebGpuModule;
  try {
    mod = (await import(/* @vite-ignore */ WEBGPU_MODULE)) as unknown as IWebGpuModule;
  } catch {
    throw new PermanentJobError(
      "Hugging Face Diffusers needs WebGPU. On Node and Bun install the `webgpu` package: bun add webgpu"
    );
  }
  Object.assign(globalThis, mod.globals);
  const g = globalThis as { navigator?: object };
  if (g.navigator === undefined) {
    Object.defineProperty(globalThis, "navigator", {
      value: {},
      configurable: true,
      writable: true,
    });
  }
  Object.defineProperty(g.navigator, "gpu", { value: mod.create([...flags]), configurable: true });
}

/**
 * The SDK opens its weight cache only when `indexedDB` exists. A server has none, so an
 * in-memory one stands in: with it a load reads each range from the network once, and
 * `cpu_offload` can re-upload a component from it instead of downloading it again. With weights
 * on disk only `cpu_offload` needs it, since the SDK offloads to IndexedDB and nothing else.
 */
export async function ensureHfdMemoryStore(): Promise<HfdWeightCacheKind> {
  if (typeof (globalThis as { indexedDB?: unknown }).indexedDB !== "undefined") return "memory";
  try {
    const mod = (await import(
      /* @vite-ignore */ FAKE_INDEXEDDB_MODULE
    )) as unknown as IFakeIndexedDbModule;
    Object.assign(globalThis, { indexedDB: mod.indexedDB, IDBKeyRange: mod.IDBKeyRange });
    return "memory";
  } catch {
    return "none";
  }
}

async function setUp(options: IHfdRuntimeOptions): Promise<IHfdRuntimeState> {
  let gpu: IHfdRuntimeState["gpu"] = "native";
  if (!navigatorGpu()) {
    if (!isHfdServerRuntime()) {
      throw new PermanentJobError(
        "Hugging Face Diffusers needs WebGPU, which this browser does not expose (navigator.gpu)."
      );
    }
    await installDawn(options.dawnFlags ?? []);
    gpu = "dawn";
  }
  const adapter = await navigatorGpu()?.requestAdapter({ powerPreference: "high-performance" });
  if (!adapter) {
    throw new PermanentJobError(
      gpu === "dawn"
        ? "Hugging Face Diffusers found no WebGPU adapter. The `webgpu` addon needs a Vulkan, Metal or D3D12 driver for a GPU on this machine."
        : "Hugging Face Diffusers found no WebGPU adapter: the browser exposes WebGPU but no GPU it can use."
    );
  }
  let weightCache: HfdWeightCacheKind = "indexeddb";
  if (options.cacheDir !== undefined && isHfdServerRuntime()) {
    weightCache = "disk";
  } else if (typeof (globalThis as { indexedDB?: unknown }).indexedDB === "undefined") {
    weightCache = isHfdServerRuntime() ? await ensureHfdMemoryStore() : "none";
  }
  return { gpu, weightCache };
}

/**
 * Makes WebGPU and a weight cache available to the SDK, once per thread. A browser's own
 * `navigator.gpu` and `indexedDB` are used as they are; Node and Bun get the `webgpu` addon and,
 * unless weights are kept on disk, an in-memory IndexedDB. A failure is not remembered, so a later call tries again.
 */
export async function ensureHfdRuntime(
  options: IHfdRuntimeOptions = {}
): Promise<IHfdRuntimeState> {
  _runtime ??= setUp(options).then(
    (state) => {
      _state = state;
      return state;
    },
    (err: unknown) => {
      _runtime = undefined;
      throw err;
    }
  );
  return _runtime;
}

/** The state {@link ensureHfdRuntime} settled on, or `undefined` before it has run. */
export function getHfdRuntimeState(): IHfdRuntimeState | undefined {
  return _state;
}

/** @internal Test-only: forget the runtime so the next call sets it up again. */
export function _resetHfdRuntimeForTesting(state?: IHfdRuntimeState): void {
  _state = state;
  _runtime = state ? Promise.resolve(state) : undefined;
}
