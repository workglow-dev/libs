/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { RetryableJobError } from "@workglow/job-queue";
import { getLogger } from "@workglow/util/worker";
import { abortable } from "./HFD_Abort";
import { HF_DIFFUSERS_HUB_ORIGIN } from "./HFD_Constants";
import { HfdRangeStore, loadHfdNodeModules } from "./HFD_RangeStore";
import { isHfdServerRuntime } from "./HFD_Runtime";
import type { IHfdCachedFile } from "./HFD_WeightCache";

const LAYOUT_VERSION = "v1";
/** How long the Hub gets to confirm a file already on disk before the copy is used unconfirmed. */
const CONFIRM_TIMEOUT_MS = 4000;
const DEFAULT_RESERVE_BYTES = 2 * 1024 ** 3;
const MAX_HUB_REDIRECTS = 4;
const COMMIT = /^[0-9a-f]{40,64}$/i;
const SEGMENT = /^[\w.-]+$/;
const KERNELS = "kernels/webgpu-kernels/";

type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

interface IHubFile {
  readonly repo: string;
  readonly revision: string;
  readonly path: string;
}

/** What is known of a Hub file. `status: 404` records that the repo has no such file. */
interface IEntry {
  readonly url: string;
  readonly status: 200 | 404;
  readonly etag: string;
  readonly size: number;
  readonly commit: string | null;
}

type Check =
  | {
      readonly kind: "file";
      readonly entry: IEntry;
      readonly dir: string;
      /** Where the Hub said to download it, unless this came from disk. */
      readonly location: string | undefined;
    }
  | { readonly kind: "missing" }
  /** Not cacheable: the request goes to the network as it came. */
  | { readonly kind: "pass" };

interface IHubReply {
  readonly status: number;
  readonly errorCode: string | null;
  readonly etag: string | null;
  readonly size: number;
  readonly commit: string | null;
  readonly location: string | undefined;
}

interface ILoadRecord {
  readonly repos: readonly string[];
  readonly files: readonly {
    readonly entry: string;
    readonly etag: string;
    readonly bytes: number;
  }[];
}

interface IActiveLoad {
  readonly repos: ReadonlySet<string>;
  readonly files: Map<string, string>;
  networkBytes: number;
  unstored: boolean;
}

/** One pipeline load, from its first request until {@link IHfdDiskLoad.end}. */
export interface IHfdDiskLoad {
  /** Weight bytes this load has taken off the network, as opposed to off the disk. */
  networkBytes(): number;
  /** Records that everything the load read is on disk, unless some of it could not be kept. */
  complete(): Promise<void>;
  end(): void;
}

export interface IHfdDiskCacheOptions {
  readonly cacheDir: string;
  /** The network. Defaults to the global `fetch` in place when the cache is installed. */
  readonly fetch?: Fetch | undefined;
  /** Free disk space never written into (default 2 GB). */
  readonly reserveBytes?: number | undefined;
}

function hubUrlParts(input: string): readonly string[] | undefined {
  if (!input.startsWith(`${HF_DIFFUSERS_HUB_ORIGIN}/`)) return undefined;
  try {
    return new URL(input).pathname.split("/").filter((part) => part.length > 0);
  } catch {
    return undefined;
  }
}

function isRepo(segments: readonly string[]): boolean {
  return segments.every((part) => SEGMENT.test(part) && part !== "." && part !== "..");
}

function parseHubFile(input: string): IHubFile | undefined {
  const parts = hubUrlParts(input);
  const at = parts?.indexOf("resolve") ?? -1;
  if (!parts || at < 2 || parts.length < at + 3) return undefined;
  const segments = parts.slice(0, at);
  if (!isRepo(segments)) return undefined;
  return {
    repo: segments.join("/"),
    revision: parts[at + 1]!,
    path: parts.slice(at + 2).join("/"),
  };
}

/** `GET /api/models/<repo>/revision/<rev>`, which lists a revision's files. */
function parseHubListing(input: string): { repo: string; revision: string } | undefined {
  const parts = hubUrlParts(input);
  if (parts?.length !== 6 || parts[0] !== "api" || parts[1] !== "models") return undefined;
  if (parts[4] !== "revision" || !isRepo(parts.slice(2, 4))) return undefined;
  return { repo: `${parts[2]}/${parts[3]}`, revision: parts[5]! };
}

function readEntry(value: unknown): IEntry | undefined {
  const entry = value as Partial<IEntry> | null;
  if (entry?.status === 404) return entry as IEntry;
  if (entry?.status !== 200 || typeof entry.etag !== "string") return undefined;
  return typeof entry.size === "number" ? (entry as IEntry) : undefined;
}

function isUnavailable(status: number): boolean {
  return status === 429 || status >= 500;
}

/**
 * Keeps the Hub files a pipeline reads on disk, behind the `fetch` they are read with.
 *
 * The SDK caches weights only in IndexedDB, which Node and Bun lack, and its own `fetch` option
 * reaches neither every pipeline nor the shader kernels; so this stands in for the global one.
 * It answers for the repos a load has named and for the kernels, and hands every other request
 * on untouched. The SDK reads ranges, not files, so ranges are what is kept.
 */
export class HfdDiskCache {
  private readonly allowed = new Set<string>();
  private readonly checks = new Map<string, Promise<Check>>();
  private readonly rechecks = new Map<string, Promise<Check>>();
  private readonly loads = new Set<IActiveLoad>();
  private warned = false;
  private upstream: Fetch;
  private installed: { readonly wrapper: Fetch; readonly original: typeof fetch } | undefined;

  private constructor(
    private readonly store: HfdRangeStore,
    network: Fetch | undefined
  ) {
    this.upstream = network ?? ((input, init) => fetch(input, init));
  }

  static async open(options: IHfdDiskCacheOptions): Promise<HfdDiskCache> {
    const node = await loadHfdNodeModules();
    const store = new HfdRangeStore(node, node.path.join(options.cacheDir, LAYOUT_VERSION), {
      reserveBytes: options.reserveBytes ?? DEFAULT_RESERVE_BYTES,
    });
    return new HfdDiskCache(store, options.fetch);
  }

  /** Puts this cache in front of the thread's global `fetch`. */
  install(): void {
    if (this.installed) return;
    const original = globalThis.fetch;
    const wrapper: Fetch = (input, init) => this.fetch(input, init);
    // Bun hangs `preconnect` off its fetch.
    for (const key of Reflect.ownKeys(original)) {
      if (Object.hasOwn(wrapper, key)) continue;
      Object.defineProperty(wrapper, key, Object.getOwnPropertyDescriptor(original, key)!);
    }
    this.upstream = (input, init) => original(input, init);
    this.installed = { wrapper, original };
    globalThis.fetch = wrapper as typeof fetch;
  }

  uninstall(): void {
    if (!this.installed) return;
    if (globalThis.fetch === this.installed.wrapper) globalThis.fetch = this.installed.original;
    this.installed = undefined;
  }

  async sweep(now?: number): Promise<void> {
    await this.store.sweep(now);
  }

  async fetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    const method = (init?.method ?? "GET").toUpperCase();
    if ((typeof input === "string" || input instanceof URL) && /^(GET|HEAD)$/.test(method)) {
      const url = String(input);
      const file = parseHubFile(url);
      if (file && (this.allowed.has(file.repo) || file.repo.startsWith(KERNELS))) {
        return this.serveFile(url, file, method, init ?? {});
      }
      const listing = method === "GET" ? parseHubListing(url) : undefined;
      if (listing && this.allowed.has(listing.repo)) {
        return this.serveListing(url, listing, init ?? {});
      }
    }
    return this.upstream(input, init);
  }

  /**
   * Starts a load of `repos`, whose files are answered for from here on. Each file on a moving
   * revision is confirmed with the Hub once per load, unless another load is still reading it.
   */
  beginLoad(key: string, repos: readonly string[]): IHfdDiskLoad {
    const busy = new Set([...this.loads].flatMap((load) => [...load.repos]));
    for (const url of [...this.checks.keys()]) {
      const repo = parseHubFile(url)?.repo;
      if (repo && repos.includes(repo) && !busy.has(repo)) this.checks.delete(url);
    }
    for (const repo of repos) this.allowed.add(repo);
    this.warned = false;
    const load: IActiveLoad = {
      repos: new Set(repos),
      files: new Map(),
      networkBytes: 0,
      unstored: false,
    };
    this.loads.add(load);
    return {
      networkBytes: () => load.networkBytes,
      complete: () => this.recordLoad(key, load),
      end: () => void this.loads.delete(load),
    };
  }

  /** Whether an earlier load of `key` finished and all it read is still here. */
  async isComplete(key: string): Promise<boolean> {
    const record = (await this.store.readJson(this.recordFile(key))) as ILoadRecord | null;
    if (!Array.isArray(record?.files) || record.files.length === 0) return false;
    for (const file of record.files) {
      const dir = this.store.path(file.entry);
      const entry = readEntry(await this.store.readJson(`${dir}/entry.json`));
      if (entry?.etag !== file.etag) return false;
      if ((await this.store.heldBytes(this.rangesDir(dir, file.etag))) < file.bytes) return false;
    }
    return true;
  }

  /** What is held of the given repos, one row per file with any bytes on disk. */
  async files(repos: readonly string[]): Promise<readonly IHfdCachedFile[]> {
    const files: IHfdCachedFile[] = [];
    for (const repo of repos) {
      const repoDir = this.repoDir(repo);
      if (!repoDir) continue;
      for (const name of await this.store.list(repoDir)) {
        const dir = `${repoDir}/${name}`;
        const entry = readEntry(await this.store.readJson(`${dir}/entry.json`));
        if (entry?.status !== 200) continue;
        const cachedBytes = await this.store.heldBytes(this.rangesDir(dir, entry.etag));
        if (cachedBytes > 0) files.push({ url: entry.url, size: entry.size, cachedBytes });
      }
    }
    return files;
  }

  /** Deletes everything held of the given repos, and the record of every load that read them. */
  async remove(repos: readonly string[]): Promise<void> {
    for (const url of [...this.checks.keys()]) {
      if (repos.includes(parseHubFile(url)?.repo ?? "")) this.checks.delete(url);
    }
    // A load still reading them loses ranges it has already had, so it must not be recorded.
    for (const load of this.loads) {
      if (repos.some((repo) => load.repos.has(repo))) load.unstored = true;
    }
    const records = this.store.path("loads");
    for (const name of await this.store.list(records)) {
      const file = `${records}/${name}`;
      const record = (await this.store.readJson(file)) as ILoadRecord | null;
      if (record?.repos?.some((repo) => repos.includes(repo))) await this.store.remove(file);
    }
    for (const repo of repos) {
      const dir = this.repoDir(repo);
      if (dir) await this.store.remove(dir);
    }
  }

  private repoDir(repo: string): string | undefined {
    const segments = repo.split("/");
    return isRepo(segments) ? this.store.path(segments.join("--")) : undefined;
  }

  private fileDir(file: IHubFile): string {
    return `${this.repoDir(file.repo)!}/${this.store.hash(`${file.revision}/${file.path}`)}`;
  }

  private rangesDir(dir: string, etag: string): string {
    return `${dir}/${this.store.hash(etag)}`;
  }

  private recordFile(key: string): string {
    return this.store.path("loads", `${this.store.hash(key)}.json`);
  }

  private async recordLoad(key: string, load: IActiveLoad): Promise<void> {
    if (load.unstored || load.files.size === 0 || (await this.isComplete(key))) return;
    const files = [];
    for (const [dir, etag] of load.files) {
      const bytes = await this.store.heldBytes(this.rangesDir(dir, etag));
      files.push({ entry: dir.slice(this.store.root.length + 1), etag, bytes });
    }
    const record: ILoadRecord = { repos: [...load.repos], files };
    await this.store.writeText(this.recordFile(key), JSON.stringify(record)).catch((err) => {
      this.unstored(undefined, err);
    });
  }

  private loadsReading(repo: string): readonly IActiveLoad[] {
    return [...this.loads].filter((load) => load.repos.has(repo) || repo.startsWith(KERNELS));
  }

  private unstored(repo: string | undefined, reason: unknown): void {
    if (repo !== undefined) for (const load of this.loadsReading(repo)) load.unstored = true;
    if (this.warned) return;
    this.warned = true;
    getLogger().warn("Hugging Face Diffusers: could not keep a model file on disk", {
      reason: reason instanceof Error ? reason.message : String(reason),
    });
  }

  private async serveFile(
    url: string,
    file: IHubFile,
    method: string,
    init: RequestInit
  ): Promise<Response> {
    const signal = init.signal ?? undefined;
    const headers = new Headers(init.headers);
    const rangeHeader = headers.get("range");
    const range = /^bytes=(\d+)-(\d+)$/.exec(rangeHeader ?? "");
    if (rangeHeader !== null && !range) return this.upstream(url, init);

    const check = await abortable(this.check(url, file, headers.get("authorization")), signal);
    if (check.kind === "pass") return this.upstream(url, init);
    if (check.kind === "missing") return new Response(null, { status: 404 });

    const { etag, size } = check.entry;
    const begin = range ? Number(range[1]) : 0;
    const end = range ? Math.min(Number(range[2]) + 1, size) : size;
    if (range && begin >= end) return this.upstream(url, init);
    const reply = {
      status: range ? 206 : 200,
      headers: {
        "accept-ranges": "bytes",
        etag,
        "content-length": String(end - begin),
        ...(range ? { "content-range": `bytes ${begin}-${end - 1}/${size}` } : {}),
      },
    };
    if (method === "HEAD") return new Response(null, reply);

    const loads = this.loadsReading(file.repo);
    if (!file.repo.startsWith(KERNELS)) {
      for (const load of loads) load.files.set(check.dir, etag);
    }
    const dir = this.rangesDir(check.dir, etag);
    const held = await this.store.read(dir, begin, end, signal);
    if (held) return new Response(held as BodyInit, reply);

    const response = await this.download(url, file, check, headers, init);
    if (response.status !== reply.status || !response.body) return response;
    const body = this.store.tee(
      response.body as ReadableStream<Uint8Array>,
      dir,
      begin,
      end,
      (count) => {
        // Only weights are read by range; a refreshed config is not a model being downloaded.
        if (range) for (const load of loads) load.networkBytes += count;
      },
      (reason) => {
        if (!signal?.aborted) this.unstored(file.repo, reason);
      }
    );
    return new Response(body as BodyInit, reply);
  }

  private async download(
    url: string,
    file: IHubFile,
    check: Extract<Check, { kind: "file" }>,
    headers: Headers,
    init: RequestInit
  ): Promise<Response> {
    const auth = headers.get("authorization");
    const get = (location: string): Promise<Response> => {
      const sent = new Headers(headers);
      if (new URL(location).origin !== HF_DIFFUSERS_HUB_ORIGIN) sent.delete("authorization");
      return this.upstream(location, { ...init, headers: sent });
    };
    if (check.location) {
      const response = await get(check.location);
      // A download link is signed and expires.
      if (![401, 403, 410].includes(response.status)) return response;
      await response.body?.cancel().catch(() => undefined);
    }
    return get(
      await abortable(this.freshLocation(url, file, check, auth), init.signal ?? undefined)
    );
  }

  /** A new download link for the version of the file already being read, or an error. */
  private async freshLocation(
    url: string,
    file: IHubFile,
    stale: Extract<Check, { kind: "file" }>,
    auth: string | null
  ): Promise<string> {
    let pending = this.rechecks.get(url);
    if (!pending) {
      pending = this.askHub(url, file, auth, undefined).finally(() => this.rechecks.delete(url));
      this.rechecks.set(url, pending);
    }
    const fresh = await pending;
    if (fresh.kind === "file" && fresh.location && fresh.entry.etag === stale.entry.etag) {
      this.checks.set(url, Promise.resolve(fresh));
      return fresh.location;
    }
    if (fresh.kind === "pass" || (fresh.kind === "file" && !fresh.location)) {
      throw new RetryableJobError(`The Hub gave no download link for ${file.repo}/${file.path}`);
    }
    const error = new RetryableJobError(`${file.repo}/${file.path} changed while it was loading`);
    // Every later read of this load must fail too: the SDK already holds bytes of the old version.
    const failed = Promise.reject<Check>(error);
    failed.catch(() => undefined);
    this.checks.set(url, failed);
    throw error;
  }

  private check(url: string, file: IHubFile, auth: string | null): Promise<Check> {
    const known = this.checks.get(url);
    if (known) return known;
    const pending = this.confirm(url, file, auth);
    this.checks.set(url, pending);
    const forget = (): void => {
      if (this.checks.get(url) === pending) this.checks.delete(url);
    };
    pending.then((check) => {
      if (check.kind === "pass") forget();
    }, forget);
    return pending;
  }

  /** The file as it is on disk if the Hub confirms or cannot be asked, else as the Hub has it. */
  private async confirm(url: string, file: IHubFile, auth: string | null): Promise<Check> {
    const dir = this.fileDir(file);
    const held = readEntry(await this.store.readJson(`${dir}/entry.json`));
    if (!held) return this.askHub(url, file, auth, undefined);
    const fromDisk: Check =
      held.status === 404
        ? { kind: "missing" }
        : { kind: "file", entry: held, dir, location: undefined };
    if (COMMIT.test(file.revision)) return fromDisk;
    try {
      return await this.askHub(url, file, auth, held);
    } catch {
      return fromDisk;
    }
  }

  /** Throws when the Hub cannot be reached, or cannot answer now and `held` could stand in. */
  private async askHub(
    url: string,
    file: IHubFile,
    auth: string | null,
    held: IEntry | undefined
  ): Promise<Check> {
    const reply = await this.head(url, auth, held !== undefined);
    if (held && isUnavailable(reply.status)) throw new Error(`The Hub answered ${reply.status}`);
    const dir = this.fileDir(file);
    if (reply.status === 404 && reply.errorCode === "EntryNotFound") {
      await this.writeEntry(file, dir, {
        url,
        status: 404,
        etag: "",
        size: 0,
        commit: reply.commit,
      });
      return { kind: "missing" };
    }
    const { etag, size, location } = reply;
    if (reply.status >= 400 || !etag || !Number.isSafeInteger(size) || size < 0 || !location) {
      return { kind: "pass" };
    }
    const entry: IEntry = { url, status: 200, etag, size, commit: reply.commit };
    await this.writeEntry(file, dir, entry);
    return { kind: "file", entry, dir, location };
  }

  /** Records a file's current version, deleting the ranges of the one it replaces. */
  private async writeEntry(file: IHubFile, dir: string, entry: IEntry): Promise<void> {
    try {
      const path = `${dir}/entry.json`;
      const previous = readEntry(await this.store.readJson(path));
      if (previous?.status === entry.status && previous.etag === entry.etag) return;
      await this.store.writeText(path, JSON.stringify(entry));
      if (previous?.status === 200) await this.store.remove(this.rangesDir(dir, previous.etag));
    } catch (err) {
      this.unstored(file.repo, err);
    }
  }

  /**
   * Asks the Hub about a file without following it to the CDN. Only the Hub's own reply names
   * the file's version: the CDN has several hosts, and its headers and URL differ between them.
   */
  private async head(url: string, auth: string | null, bounded: boolean): Promise<IHubReply> {
    let target = url;
    for (let hop = 0; ; hop++) {
      const response = await this.upstream(target, {
        method: "HEAD",
        redirect: "manual",
        headers: auth ? { authorization: auth } : {},
        ...(bounded ? { signal: AbortSignal.timeout(CONFIRM_TIMEOUT_MS) } : {}),
      });
      const { status, headers } = response;
      const redirected = status >= 300 && status < 400;
      const linkedSize = headers.get("x-linked-size");
      const header = headers.get("location");
      const next = redirected && header ? new URL(header, target) : undefined;
      if (next && !linkedSize && hop < MAX_HUB_REDIRECTS && parseHubFile(next.href)) {
        // A renamed repo: the Hub points at the file's new address on itself.
        target = next.href;
        continue;
      }
      // The length of a redirect is that of its own body, not of the file.
      const size = linkedSize ?? (redirected ? null : headers.get("content-length"));
      const location = redirected ? next : new URL(target);
      return {
        status,
        errorCode: headers.get("x-error-code"),
        etag: headers.get("x-linked-etag") ?? headers.get("etag"),
        size: size === null ? Number.NaN : Number(size),
        commit: headers.get("x-repo-commit"),
        location: location?.protocol === "https:" ? location.href : undefined,
      };
    }
  }

  /** A pipeline may ask which files exist before reading any; offline, the last answer stands. */
  private async serveListing(
    url: string,
    listing: { readonly repo: string; readonly revision: string },
    init: RequestInit
  ): Promise<Response> {
    const name = `listing-${this.store.hash(listing.revision)}.json`;
    const file = `${this.repoDir(listing.repo)!}/${name}`;
    const saved = await this.store.readText(file);
    const signals = [init.signal, saved ? AbortSignal.timeout(CONFIRM_TIMEOUT_MS) : undefined];
    const active = signals.filter((signal): signal is AbortSignal => signal instanceof AbortSignal);
    const fromDisk = (): Response =>
      new Response(saved, { headers: { "content-type": "application/json" } });
    let response: Response;
    let text: string;
    try {
      response = await this.upstream(url, { ...init, signal: AbortSignal.any(active) });
      if (saved && isUnavailable(response.status)) return fromDisk();
      if (!response.ok) return response;
      text = await response.text();
    } catch (err) {
      init.signal?.throwIfAborted();
      if (saved) return fromDisk();
      throw err;
    }
    if (text !== saved) {
      await this.store.writeText(file, text).catch((err) => this.unstored(listing.repo, err));
    }
    return new Response(text, { headers: { "content-type": "application/json" } });
  }
}

let _cacheDir: string | undefined;
let _cache: Promise<HfdDiskCache | undefined> | undefined;

/** Names the folder model files are kept in on Node and Bun; `undefined` keeps none. */
export function configureHfdDiskCache(cacheDir: string | undefined): void {
  if (cacheDir === _cacheDir) return;
  closeHfdDiskCache();
  _cacheDir = cacheDir;
}

/** Takes the cache out of the global `fetch`. What it holds stays on disk. */
export function closeHfdDiskCache(): void {
  _cache?.then(
    (cache) => cache?.uninstall(),
    () => undefined
  );
  _cache = undefined;
}

/** This thread's disk cache, or `undefined` where none is configured or there is no disk. */
export function getHfdDiskCache(): Promise<HfdDiskCache | undefined> {
  if (_cacheDir === undefined || !isHfdServerRuntime()) return Promise.resolve(undefined);
  const cacheDir = _cacheDir;
  _cache ??= HfdDiskCache.open({ cacheDir }).then((cache) => {
    void cache.sweep().catch(() => undefined);
    return cache;
  });
  return _cache;
}
