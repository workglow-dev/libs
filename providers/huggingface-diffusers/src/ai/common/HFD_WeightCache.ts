/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  HF_DIFFUSERS_HUB_ORIGIN,
  HF_DIFFUSERS_WEIGHT_CACHE_DBS,
  HF_DIFFUSERS_WEIGHT_CACHE_VERSION,
} from "./HFD_Constants";
import type { IHfdSdk } from "./HFD_Sdk";

const CHUNKS = "chunks";
const META = "meta";

/**
 * Every Hub repo loading `modelPath` reads: its own, the base a GGUF repo takes its config
 * from, the repos its components come from, and the repos its text-encoder GGUFs live in.
 */
export function hfdModelRepos(sdk: IHfdSdk | undefined, modelPath: string): readonly string[] {
  const repos = new Set<string>([modelPath]);
  const entry = sdk?.SUPPORTED_MODELS[modelPath];
  if (entry) {
    if (typeof entry.base === "string") repos.add(entry.base);
    for (const repo of Object.values(entry.components ?? {})) {
      if (typeof repo === "string") repos.add(repo);
    }
    if (Array.isArray(entry.text_encoder_gguf)) {
      for (const source of entry.text_encoder_gguf as readonly unknown[]) {
        const repo = (source as { repo?: unknown } | null)?.repo;
        if (typeof repo === "string") repos.add(repo);
      }
    }
  }
  return [...repos];
}

/** The prefix of every URL the SDK reads a repo's files from, which keys both stores. */
export function hfdRepoUrlPrefix(repo: string): string {
  return `${HF_DIFFUSERS_HUB_ORIGIN}/${repo}/resolve/`;
}

function factory(): IDBFactory | undefined {
  return (globalThis as { indexedDB?: IDBFactory }).indexedDB;
}

function keyRange(): typeof IDBKeyRange | undefined {
  return (globalThis as { IDBKeyRange?: typeof IDBKeyRange }).IDBKeyRange;
}

async function existingDatabases(idb: IDBFactory): Promise<readonly string[]> {
  if (typeof idb.databases === "function") {
    try {
      const names = new Set((await idb.databases()).map((db) => db.name));
      return HF_DIFFUSERS_WEIGHT_CACHE_DBS.filter((name) => names.has(name));
    } catch {
      // Fall through: open each, as the SDK would.
    }
  }
  return HF_DIFFUSERS_WEIGHT_CACHE_DBS;
}

/** Opens a cache database the way the SDK does, so neither side ever upgrades the other's. */
function openDatabase(idb: IDBFactory, name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = idb.open(name, HF_DIFFUSERS_WEIGHT_CACHE_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(CHUNKS)) db.createObjectStore(CHUNKS);
      if (!db.objectStoreNames.contains(META)) db.createObjectStore(META);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error(`IndexedDB open of ${name} blocked`));
  });
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

function ranges(
  range: typeof IDBKeyRange,
  prefix: string
): { chunks: IDBKeyRange; meta: IDBKeyRange } {
  // An array key sorts after every array it extends, so [prefix] opens the chunk range.
  return {
    chunks: range.bound([prefix], [`${prefix}\uffff`]),
    meta: range.bound(prefix, `${prefix}\uffff`),
  };
}

async function eachDatabase(
  fn: (db: IDBDatabase, range: typeof IDBKeyRange) => Promise<void>
): Promise<void> {
  const idb = factory();
  const range = keyRange();
  if (!idb || !range) return;
  for (const name of await existingDatabases(idb)) {
    const db = await openDatabase(idb, name);
    try {
      await fn(db, range);
    } finally {
      db.close();
    }
  }
}

export interface IHfdCachedFile {
  readonly url: string;
  /** File size the SDK recorded for it. */
  readonly size: number | undefined;
  /** Weight bytes held for it. */
  readonly cachedBytes: number;
}

/** What the weight cache holds for the given repos: one row per file the SDK has opened. */
export async function hfdCachedFiles(repos: readonly string[]): Promise<readonly IHfdCachedFile[]> {
  const files = new Map<string, { size: number | undefined; cachedBytes: number }>();
  await eachDatabase(async (db, range) => {
    const tx = db.transaction([CHUNKS, META], "readonly");
    // Every request goes out before the first await, so the transaction cannot commit between.
    const reads = repos.map((repo) => {
      const r = ranges(range, hfdRepoUrlPrefix(repo));
      return Promise.all([
        request(tx.objectStore(META).getAllKeys(r.meta)),
        request(tx.objectStore(META).getAll(r.meta)),
        request(tx.objectStore(CHUNKS).getAllKeys(r.chunks)),
      ]);
    });
    // Awaited together: a failed read fails the transaction too, and neither may go unhandled.
    const [rows] = await Promise.all([Promise.all(reads), done(tx)]);
    for (const [metaKeys, metaValues, chunkKeys] of rows) {
      metaKeys.forEach((key, i) => {
        if (typeof key !== "string") return;
        const size = (metaValues[i] as { size?: unknown } | undefined)?.size;
        const row = files.get(key) ?? { size: undefined, cachedBytes: 0 };
        row.size = typeof size === "number" ? size : row.size;
        files.set(key, row);
      });
      for (const key of chunkKeys) {
        const [url, start, end] = key as [string, number, number];
        const row = files.get(url) ?? { size: undefined, cachedBytes: 0 };
        row.cachedBytes += Math.max(0, end - start);
        files.set(url, row);
      }
    }
  });
  return [...files].map(([url, row]) => ({ url, ...row }));
}

async function deleteRanges(repos: readonly string[], stores: readonly string[]): Promise<void> {
  await eachDatabase(async (db, range) => {
    const tx = db.transaction([...stores], "readwrite");
    const finished = done(tx);
    for (const repo of repos) {
      const r = ranges(range, hfdRepoUrlPrefix(repo));
      for (const store of stores) {
        tx.objectStore(store).delete(store === CHUNKS ? r.chunks : r.meta);
      }
    }
    await finished;
  });
}

/** Deletes every cached range and file header for the given repos. */
export async function removeHfdWeights(repos: readonly string[]): Promise<void> {
  await deleteRanges(repos, [CHUNKS, META]);
}

/**
 * Drops the weight ranges but keeps the file headers. Used on an in-memory cache once a
 * pipeline holds its weights on the GPU: the copy would otherwise sit in process memory for
 * as long as the process runs, and the headers spare the next load its header requests.
 */
export async function dropHfdWeightChunks(repos: readonly string[]): Promise<void> {
  await deleteRanges(repos, [CHUNKS]);
}
