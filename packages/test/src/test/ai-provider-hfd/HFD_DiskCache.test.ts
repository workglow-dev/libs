/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { IHfdDiskCacheOptions } from "@workglow/huggingface-diffusers/ai-runtime";
import { HfdDiskCache } from "@workglow/huggingface-diffusers/ai-runtime";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import type { Server } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

const HUB = "https://huggingface.co";
const CDN = "https://cdn.example";
const REPO = "acme/picture";
const PINNED = "0123456789abcdef0123456789abcdef01234567";
const WEIGHTS = `${HUB}/${REPO}/resolve/main/vae/model.safetensors`;
const CONFIG = `${HUB}/${REPO}/resolve/main/vae/config.json`;
const LISTING = `${HUB}/api/models/${REPO}/revision/main`;
const SIZE = 3_000_000;

function content(seed: number, size = SIZE): Buffer {
  const bytes = Buffer.alloc(size);
  for (let i = 0; i < size; i++) bytes[i] = (i * 31 + (i >> 8) + seed) & 0xff;
  return bytes;
}

interface IRequest {
  readonly method: string;
  readonly url: string;
  readonly authorization: string | undefined;
}

/** A Hub that redirects to a CDN through signed links, as huggingface.co does. */
class FakeHub {
  readonly requests: IRequest[] = [];
  readonly files = new Map<string, Buffer>();
  readonly renamed = new Map<string, string>();
  /** Status the Hub answers every request with, instead of doing its job. */
  hubStatus: number | undefined;
  unreachable = false;
  private validFrom = 0;
  /** The CDN closes the connection after this many bytes. */
  cutAfter: number | undefined;
  private signature = 0;

  /** The CDN refuses every link signed so far. */
  expireLinks(): void {
    this.validFrom = this.signature;
  }
  private server!: Server;
  private origin = "";

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      const url = String(req.headers["x-test-url"]);
      const { origin, pathname, searchParams } = new URL(url);
      this.requests.push({
        method: req.method ?? "",
        url,
        authorization: req.headers.authorization,
      });
      if (origin === CDN) {
        const bytes = this.files.get(pathname.slice(1).replace(/^[0-9a-f]+\//, ""))!;
        if (Number(searchParams.get("sig")) < this.validFrom) return void res.writeHead(403).end();
        const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? "");
        const body = range ? bytes.subarray(Number(range[1]), Number(range[2]) + 1) : bytes;
        res.writeHead(range ? 206 : 200, { "content-length": String(body.length) });
        if (this.cutAfter === undefined) return void res.end(body);
        res.write(body.subarray(0, this.cutAfter), () => res.destroy());
        return;
      }
      if (this.hubStatus !== undefined) return void res.writeHead(this.hubStatus).end();
      if (pathname.startsWith("/api/")) return void res.end(JSON.stringify({ siblings: [] }));
      const moved = this.renamed.get(pathname);
      if (moved) return void res.writeHead(307, { location: moved }).end();
      const key = pathname.slice(1);
      const bytes = this.files.get(key);
      if (!bytes) return void res.writeHead(404, { "x-error-code": "EntryNotFound" }).end();
      const etag = createHash("sha256").update(bytes).digest("hex");
      res
        .writeHead(302, {
          location: `${CDN}/${etag}/${key}?sig=${this.signature++}`,
          "x-linked-etag": `"${etag}"`,
          "x-linked-size": String(bytes.length),
        })
        .end();
    });
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    this.origin = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/`;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }

  readonly fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    if (this.unreachable) throw new TypeError("fetch failed");
    const headers = new Headers(init?.headers);
    headers.set("x-test-url", input instanceof Request ? input.url : String(input));
    return fetch(this.origin, { ...init, headers });
  };
}

const hub = new FakeHub();
let dir = "";
const weights = content(1);

function open(options: Partial<IHfdDiskCacheOptions> = {}): Promise<HfdDiskCache> {
  return HfdDiskCache.open({ cacheDir: dir, fetch: hub.fetch, reserveBytes: 0, ...options });
}

/** A cache as a new process would find it, with a load of the repo under way. */
async function restart(options: Partial<IHfdDiskCacheOptions> = {}) {
  const cache = await open(options);
  const load = cache.beginLoad("picture", [REPO]);
  hub.requests.length = 0;
  return { cache, load };
}

function get(
  cache: HfdDiskCache,
  begin: number,
  end: number,
  init: RequestInit = {}
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("range", `bytes=${begin}-${end - 1}`);
  return cache.fetch(WEIGHTS, { ...init, headers });
}

async function bytes(response: Response): Promise<Buffer> {
  return Buffer.from(await response.arrayBuffer());
}

async function diskFiles(): Promise<string[]> {
  const names = await fs.readdir(dir, { recursive: true }).catch(() => [] as string[]);
  return names.map((name) => name.replaceAll("\\", "/"));
}

async function rangeFiles(): Promise<string[]> {
  return (await diskFiles()).filter((name) => /\/\d+-\d+$/.test(name));
}

beforeAll(() => hub.start());
afterAll(() => hub.stop());

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(tmpdir(), "hfd-disk-"));
  hub.requests.length = 0;
  hub.files.clear();
  hub.renamed.clear();
  hub.files.set(`${REPO}/resolve/main/vae/model.safetensors`, weights);
  hub.files.set(`${REPO}/resolve/main/vae/config.json`, Buffer.from(`{"a":1}`));
  hub.hubStatus = undefined;
  hub.unreachable = false;
  hub.cutAfter = undefined;
});

afterEach(() => fs.rm(dir, { recursive: true, force: true }));

describe("HF Diffusers disk cache: reading", () => {
  it("answers HEAD from the Hub's own reply", async () => {
    const { cache } = await restart();
    const response = await cache.fetch(WEIGHTS, { method: "HEAD" });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-length")).toBe(String(SIZE));
    expect(response.headers.get("accept-ranges")).toBe("bytes");
    expect(hub.requests.map((r) => r.method)).toEqual(["HEAD"]);
  });

  it("downloads a range once, then reads it, parts of it and joined ranges from disk", async () => {
    const first = await restart();
    const response = await get(first.cache, 0, 1_500_000);
    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe(`bytes 0-1499999/${SIZE}`);
    expect((await bytes(response)).equals(weights.subarray(0, 1_500_000))).toBe(true);
    await bytes(await get(first.cache, 1_500_000, SIZE));
    expect(first.load.networkBytes()).toBe(SIZE);

    const second = await restart();
    const joined = await bytes(await get(second.cache, 1_000_000, 2_500_000));
    expect(joined.equals(weights.subarray(1_000_000, 2_500_000))).toBe(true);
    expect((await bytes(await get(second.cache, 5, 6))).equals(weights.subarray(5, 6))).toBe(true);
    expect(second.load.networkBytes()).toBe(0);
    expect(hub.requests.map((r) => r.method)).toEqual(["HEAD"]);
  });

  it("clamps a range past the end of the file", async () => {
    const { cache } = await restart();
    const response = await get(cache, SIZE - 10, SIZE + 100);
    expect((await bytes(response)).equals(weights.subarray(SIZE - 10))).toBe(true);
    expect(await rangeFiles()).toHaveLength(1);
  });

  it("serves whole files, whose bytes do not count as weights downloaded", async () => {
    const { cache, load } = await restart();
    expect(await (await cache.fetch(CONFIG)).json()).toEqual({ a: 1 });
    expect(load.networkBytes()).toBe(0);
    hub.unreachable = true;
    expect(await (await (await restart()).cache.fetch(CONFIG)).json()).toEqual({ a: 1 });
  });

  it("follows a renamed repo to the file's new address", async () => {
    hub.files.set("acme/renamed/resolve/main/vae/model.safetensors", weights);
    hub.renamed.set(
      `/${REPO}/resolve/main/vae/model.safetensors`,
      "/acme/renamed/resolve/main/vae/model.safetensors"
    );
    const { cache } = await restart();
    expect((await bytes(await get(cache, 0, 100))).equals(weights.subarray(0, 100))).toBe(true);
    expect(await rangeFiles()).toHaveLength(1);
  });

  it("falls back to the network for a range deleted under it", async () => {
    const { cache } = await restart();
    await bytes(await get(cache, 0, 1000));
    for (const name of await rangeFiles()) await fs.rm(path.join(dir, name));
    expect((await bytes(await get(cache, 0, 1000))).equals(weights.subarray(0, 1000))).toBe(true);
  });

  it("downloads a truncated range again", async () => {
    const first = await restart();
    await bytes(await get(first.cache, 0, 1000));
    await fs.truncate(path.join(dir, (await rangeFiles())[0]!), 10);
    const { cache, load } = await restart();
    expect((await bytes(await get(cache, 0, 1000))).equals(weights.subarray(0, 1000))).toBe(true);
    expect(load.networkBytes()).toBe(1000);
  });
});

describe("HF Diffusers disk cache: freshness", () => {
  async function seeded() {
    const { cache } = await restart();
    await bytes(await get(cache, 0, 1000));
    return restart();
  }

  it("asks about a moving revision once per load", async () => {
    const { cache } = await seeded();
    await Promise.all([get(cache, 0, 10), get(cache, 10, 20)].map(async (r) => bytes(await r)));
    expect(hub.requests).toHaveLength(1);
    cache.beginLoad("other", ["acme/other"]);
    await bytes(await get(cache, 0, 10));
    expect(hub.requests).toHaveLength(1);
  });

  it("asks again on the next load, but not while another load still reads the file", async () => {
    const { cache, load } = await seeded();
    await bytes(await get(cache, 0, 10));
    const overlapping = cache.beginLoad("picture", [REPO]);
    await bytes(await get(cache, 0, 10));
    expect(hub.requests).toHaveLength(1);
    overlapping.end();
    load.end();
    cache.beginLoad("picture", [REPO]);
    await bytes(await get(cache, 0, 10));
    expect(hub.requests).toHaveLength(2);
  });

  it("never asks about a commit", async () => {
    const url = WEIGHTS.replace("/main/", `/${PINNED}/`);
    hub.files.set(new URL(url).pathname.slice(1), weights);
    const range = { headers: { range: "bytes=0-99" } };
    await bytes(await (await restart()).cache.fetch(url, range));
    const { cache } = await restart();
    expect((await bytes(await cache.fetch(url, range))).length).toBe(100);
    expect(hub.requests).toHaveLength(0);
  });

  it("replaces the ranges of a file that changed", async () => {
    await seeded();
    const changed = content(2);
    hub.files.set(`${REPO}/resolve/main/vae/model.safetensors`, changed);
    const { cache } = await restart();
    expect((await bytes(await get(cache, 0, 500))).equals(changed.subarray(0, 500))).toBe(true);
    expect((await rangeFiles()).map((name) => path.basename(name))).toEqual(["0-500"]);
  });

  it("remembers that a file does not exist", async () => {
    const missing = `${HUB}/${REPO}/resolve/main/vae/model.safetensors.index.json`;
    expect((await (await restart()).cache.fetch(missing)).status).toBe(404);
    hub.unreachable = true;
    expect((await (await restart()).cache.fetch(missing)).status).toBe(404);
  });

  it("lets a refusal stand over the copy on disk", async () => {
    const { cache } = await seeded();
    hub.hubStatus = 401;
    expect((await get(cache, 0, 10)).status).toBe(401);
  });

  it.each([429, 503])("uses the copy on disk when the Hub answers %i", async (status) => {
    const { cache } = await seeded();
    hub.hubStatus = status;
    expect((await bytes(await get(cache, 0, 10))).equals(weights.subarray(0, 10))).toBe(true);
  });

  it("reads what is on disk offline, and fails for what is not", async () => {
    const { cache } = await seeded();
    hub.unreachable = true;
    expect((await bytes(await get(cache, 0, 10))).equals(weights.subarray(0, 10))).toBe(true);
    await expect(get(cache, 5000, 6000)).rejects.toThrow("fetch failed");
  });

  it("keeps the last listing of a repo's files for when the Hub is out of reach", async () => {
    expect((await (await restart()).cache.fetch(LISTING)).status).toBe(200);
    hub.unreachable = true;
    const { cache } = await restart();
    expect(await (await cache.fetch(LISTING)).json()).toEqual({ siblings: [] });
  });
});

describe("HF Diffusers disk cache: download links", () => {
  it("gets a new link when one has expired", async () => {
    const { cache } = await restart();
    await bytes(await get(cache, 0, 10));
    hub.expireLinks();
    expect((await bytes(await get(cache, 10, 20))).equals(weights.subarray(10, 20))).toBe(true);
  });

  it("fails the rest of the load when the file changed under an expired link", async () => {
    const { cache, load } = await restart();
    await bytes(await get(cache, 0, 10));
    hub.expireLinks();
    const changed = content(2);
    hub.files.set(`${REPO}/resolve/main/vae/model.safetensors`, changed);
    await expect(get(cache, 10, 20)).rejects.toThrow("changed while it was loading");
    await expect(get(cache, 10, 20)).rejects.toThrow("changed while it was loading");
    load.end();
    cache.beginLoad("picture", [REPO]);
    expect((await bytes(await get(cache, 10, 20))).equals(changed.subarray(10, 20))).toBe(true);
  });

  it("sends the token to the Hub only, and keeps it off the disk", async () => {
    const { cache } = await restart();
    await bytes(await get(cache, 0, 10, { headers: { authorization: "Bearer hf_secret" } }));
    const seen = hub.requests.map((r) => [new URL(r.url).origin, r.authorization]);
    expect(seen).toEqual([
      [HUB, "Bearer hf_secret"],
      [CDN, undefined],
    ]);
    for (const name of await diskFiles()) {
      const file = path.join(dir, name);
      if (!(await fs.stat(file)).isFile()) continue;
      expect((await fs.readFile(file)).includes("hf_secret")).toBe(false);
    }
  });
});

describe("HF Diffusers disk cache: writing", () => {
  it("keeps nothing of a download that is aborted", async () => {
    const { cache } = await restart();
    const run = new AbortController();
    const response = await get(cache, 0, SIZE, { signal: run.signal });
    const reader = response.body!.getReader();
    await reader.read();
    run.abort(new Error("stop"));
    await expect(
      (async () => {
        while (!(await reader.read()).done);
      })()
    ).rejects.toThrow();
    expect((await diskFiles()).filter((name) => /\d+-\d+/.test(name))).toEqual([]);
  });

  it("keeps nothing of a download that is cut short or given up on", async () => {
    const { cache, load } = await restart();
    hub.cutAfter = 1000;
    await expect(get(cache, 0, SIZE).then(bytes)).rejects.toThrow();
    hub.cutAfter = undefined;
    const response = await get(cache, 0, SIZE);
    await response.body!.cancel();
    expect((await diskFiles()).filter((name) => /\d+-\d+/.test(name))).toEqual([]);
    await load.complete();
    expect(await cache.isComplete("picture")).toBe(false);
  });

  it("has a range on disk once its last byte is read, without reading to the end", async () => {
    const { cache } = await restart();
    const reader = (await get(cache, 0, 100)).body!.getReader();
    let received = 0;
    while (received < 100) received += (await reader.read()).value!.length;
    expect(await rangeFiles()).toHaveLength(1);
  });

  it("carries on from the network when the folder cannot be written", async () => {
    const blocked = path.join(dir, "file");
    await fs.writeFile(blocked, "");
    const { cache, load } = await restart({ cacheDir: blocked });
    expect((await bytes(await get(cache, 0, 100))).equals(weights.subarray(0, 100))).toBe(true);
    await load.complete();
    expect(await cache.isComplete("picture")).toBe(false);
  });

  it("carries on from the network when the disk is nearly full", async () => {
    const { cache, load } = await restart({ reserveBytes: Number.MAX_SAFE_INTEGER });
    expect((await bytes(await get(cache, 0, 100))).equals(weights.subarray(0, 100))).toBe(true);
    expect(await rangeFiles()).toEqual([]);
    await load.complete();
    expect(await cache.isComplete("picture")).toBe(false);
  });

  it("lets two processes fill one folder at once", async () => {
    const [a, b] = [await restart(), await restart()];
    const both = await Promise.all([a, b].map(async (p) => bytes(await get(p.cache, 0, SIZE))));
    expect(both.every((read) => read.equals(weights))).toBe(true);
    hub.unreachable = true;
    const { cache } = await restart();
    expect((await bytes(await get(cache, 0, SIZE))).equals(weights)).toBe(true);
    expect((await diskFiles()).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("sweeps temporary files a dead process left, not ones still being written", async () => {
    const { cache } = await restart();
    await bytes(await get(cache, 0, 100));
    const folder = path.dirname(path.join(dir, (await rangeFiles())[0]!));
    await fs.writeFile(path.join(folder, "0-9.dead.tmp"), "x");
    await cache.sweep();
    expect((await diskFiles()).some((name) => name.endsWith(".tmp"))).toBe(true);
    await cache.sweep(Date.now() + 25 * 60 * 60 * 1000);
    expect((await diskFiles()).some((name) => name.endsWith(".tmp"))).toBe(false);
    expect(await rangeFiles()).toHaveLength(1);
  });
});

describe("HF Diffusers disk cache: what it answers for", () => {
  it("hands every other request on with its arguments unchanged", async () => {
    const calls: unknown[][] = [];
    const cache = await open({
      fetch: async (...args) => {
        calls.push(args);
        return new Response("ok");
      },
    });
    cache.beginLoad("picture", [REPO]);
    const init = { headers: { a: "b" } };
    const post = { method: "POST" };
    const odd = { headers: { range: "bytes=-5" } };
    const requests: [string | URL | Request, RequestInit?][] = [
      ["https://example.com/a", init],
      [`${HUB}/acme/other/resolve/main/x.json`, init],
      [`${HUB}/${REPO}`],
      [WEIGHTS, post],
      [WEIGHTS, odd],
      [`${HUB}/${REPO}/../secret/resolve/main/x`, init],
      [new Request("https://example.com/b")],
    ];
    for (const [input, options] of requests) await cache.fetch(input, options);
    expect(calls).toHaveLength(requests.length);
    calls.forEach((call, i) => {
      expect(call[0]).toBe(requests[i]![0]);
      expect(call[1]).toBe(requests[i]![1]);
    });
    expect(await diskFiles()).toEqual([]);
  });

  it("keeps the shader kernels, whichever load asked for them", async () => {
    const key = `kernels/webgpu-kernels/com.acme.Blur/resolve/${PINNED}/build/webgpu/metadata.json`;
    hub.files.set(key, Buffer.from(`{"k":1}`));
    await (await (await open()).fetch(`${HUB}/${key}`)).text();
    hub.unreachable = true;
    expect(await (await (await open()).fetch(`${HUB}/${key}`)).json()).toEqual({ k: 1 });
  });

  it("stands in for the global fetch until it is uninstalled", async () => {
    const original = globalThis.fetch;
    const calls: unknown[] = [];
    const stub = Object.assign(
      async (input: unknown) => {
        calls.push(input);
        return new Response("ok");
      },
      { preconnect: () => "kept" }
    );
    globalThis.fetch = stub as unknown as typeof fetch;
    try {
      const cache = await HfdDiskCache.open({ cacheDir: dir });
      cache.install();
      cache.install();
      expect(globalThis.fetch).not.toBe(stub);
      expect((globalThis.fetch as unknown as typeof stub).preconnect()).toBe("kept");
      await globalThis.fetch("https://example.com/");
      expect(calls).toEqual(["https://example.com/"]);
      cache.uninstall();
      expect(globalThis.fetch).toBe(stub);
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("HF Diffusers disk cache: completed loads", () => {
  async function loadOnce() {
    const { cache, load } = await restart();
    await bytes(await get(cache, 0, 1000));
    await bytes(await cache.fetch(CONFIG));
    await load.complete();
    load.end();
  }

  it("records a finished load and lists its files", async () => {
    const { cache } = await restart();
    await bytes(await get(cache, 0, 1000));
    expect(await cache.isComplete("picture")).toBe(false);
    await loadOnce();
    const later = await open();
    expect(await later.isComplete("picture")).toBe(true);
    expect(await later.isComplete("something else")).toBe(false);
    const files = [...(await later.files([REPO]))].sort((a, b) => a.cachedBytes - b.cachedBytes);
    expect(files).toEqual([
      { url: CONFIG, size: 7, cachedBytes: 7 },
      { url: WEIGHTS, size: SIZE, cachedBytes: 1000 },
    ]);
  });

  it("no longer counts as complete once some of it is gone", async () => {
    await loadOnce();
    const range = (await rangeFiles()).find((name) => name.endsWith("/0-1000"))!;
    await fs.rm(path.join(dir, range));
    expect(await (await open()).isComplete("picture")).toBe(false);
  });

  it("does not record a load whose files were removed while it was reading", async () => {
    const { cache, load } = await restart();
    await bytes(await get(cache, 0, 1000));
    await cache.remove([REPO]);
    await bytes(await get(cache, 1000, 2000));
    await load.complete();
    load.end();
    expect(await cache.isComplete("picture")).toBe(false);
  });

  it("removes a repo with the record of every load that read it, and nothing else", async () => {
    await loadOnce();
    hub.files.set("acme/other/resolve/main/x.bin", Buffer.from("other"));
    const cache = await open();
    const other = cache.beginLoad("other", ["acme/other"]);
    await bytes(await cache.fetch(`${HUB}/acme/other/resolve/main/x.bin`));
    await other.complete();
    await cache.remove([REPO, "../escape"]);
    expect(await cache.isComplete("picture")).toBe(false);
    expect(await cache.files([REPO])).toEqual([]);
    expect(await cache.isComplete("other")).toBe(true);
    expect((await diskFiles()).some((name) => name.includes("acme--picture"))).toBe(false);
  });
});
