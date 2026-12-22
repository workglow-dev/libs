/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

export interface IHfdNodeModules {
  readonly fs: typeof import("node:fs/promises");
  readonly path: typeof import("node:path");
  readonly crypto: typeof import("node:crypto");
}

/** Named through variables, as `webgpu` is: a browser bundler must not try to resolve them. */
const FS_MODULE = "node:fs/promises";
const PATH_MODULE = "node:path";
const CRYPTO_MODULE = "node:crypto";

export async function loadHfdNodeModules(): Promise<IHfdNodeModules> {
  const [fs, path, crypto] = await Promise.all([
    import(/* @vite-ignore */ FS_MODULE),
    import(/* @vite-ignore */ PATH_MODULE),
    import(/* @vite-ignore */ CRYPTO_MODULE),
  ]);
  return { fs, path, crypto } as IHfdNodeModules;
}

/** Bytes gathered before each disk write: the network delivers them in far smaller pieces. */
const WRITE_BYTES = 1 << 20;
const READ_BYTES = 1 << 20;
/** A temporary file this old was left by a process that died, not by one still writing. */
const STALE_TEMP_MS = 24 * 60 * 60 * 1000;
const FREE_SPACE_TTL_MS = 1000;

interface IRange {
  readonly begin: number;
  readonly end: number;
  readonly file: string;
}

interface IPart {
  readonly file: string;
  position: number;
  remaining: number;
}

export interface IHfdRangeStoreOptions {
  /** Free disk space never written into. */
  readonly reserveBytes: number;
}

/**
 * Byte ranges of files, each kept in a file named `<begin>-<end>`. A range is written under a
 * temporary name and renamed once whole, so any number of processes can share a folder without
 * locks, and one killed halfway leaves nothing that can be mistaken for a range.
 *
 * No file stays open between two reads or writes of a stream. A reader may drop a response
 * without cancelling it, and Bun raises an uncaught error for a handle that is collected open.
 */
export class HfdRangeStore {
  private freeBytes = 0;
  private freeCheckedAt = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly node: IHfdNodeModules,
    readonly root: string,
    private readonly options: IHfdRangeStoreOptions
  ) {}

  path(...segments: readonly string[]): string {
    return this.node.path.join(this.root, ...segments);
  }

  /** A file name for text that must not become a path itself. */
  hash(text: string): string {
    return this.node.crypto.createHash("sha256").update(text).digest("hex").slice(0, 32);
  }

  async readText(file: string): Promise<string | undefined> {
    return this.node.fs.readFile(file, "utf8").catch(() => undefined);
  }

  async readJson(file: string): Promise<unknown> {
    try {
      return JSON.parse((await this.readText(file)) ?? "null");
    } catch {
      return null;
    }
  }

  async writeText(file: string, text: string): Promise<void> {
    await this.node.fs.mkdir(this.node.path.dirname(file), { recursive: true });
    const temp = this.tempName(file);
    try {
      await this.node.fs.writeFile(temp, text);
      await this.node.fs.rename(temp, file);
    } catch (err) {
      await this.node.fs.rm(temp, { force: true }).catch(() => undefined);
      throw err;
    }
  }

  async list(dir: string): Promise<readonly string[]> {
    return this.node.fs.readdir(dir).catch(() => []);
  }

  async remove(target: string): Promise<void> {
    await this.node.fs.rm(target, { recursive: true, force: true, maxRetries: 3 });
  }

  /** Distinct bytes held in a range folder. */
  async heldBytes(dir: string): Promise<number> {
    let held = 0;
    let at = 0;
    for (const range of await this.ranges(dir)) {
      if (range.end <= at) continue;
      const stat = await this.node.fs.stat(range.file).catch(() => undefined);
      if (stat?.size !== range.end - range.begin) continue;
      held += range.end - Math.max(at, range.begin);
      at = range.end;
    }
    return held;
  }

  /**
   * The bytes `[begin, end)` as a stream, joined from as many ranges as it takes, or
   * `undefined` when they are not all held.
   */
  async read(
    dir: string,
    begin: number,
    end: number,
    signal: AbortSignal | undefined
  ): Promise<ReadableStream<Uint8Array> | undefined> {
    const parts = await this.cover(dir, begin, end);
    if (!parts) return undefined;
    let current = 0;
    return new ReadableStream<Uint8Array>(
      {
        pull: async (controller) => {
          signal?.throwIfAborted();
          const part = parts[current];
          if (!part) {
            controller.close();
            return;
          }
          const bytes = await this.readPiece(part);
          part.position += bytes.length;
          part.remaining -= bytes.length;
          if (part.remaining === 0) current++;
          controller.enqueue(bytes);
        },
      },
      { highWaterMark: 0 }
    );
  }

  /**
   * Passes `body` through while keeping it as the range `[begin, end)`. The range appears
   * just before its last bytes are handed on, and only if exactly that many arrived.
   * `onUnstored` is told when it was not kept; the stream itself carries on regardless.
   */
  tee(
    body: ReadableStream<Uint8Array>,
    dir: string,
    begin: number,
    end: number,
    onBytes: (count: number) => void,
    onUnstored: (reason: unknown) => void
  ): ReadableStream<Uint8Array> {
    const expected = end - begin;
    const file = this.node.path.join(dir, `${begin}-${end}`);
    const reader = body.getReader();
    let received = 0;
    let writer: RangeWriter | undefined;
    let settled = false;
    const abandon = async (reason: unknown): Promise<void> => {
      if (settled) return;
      settled = true;
      await writer?.discard();
      onUnstored(reason);
    };
    return new ReadableStream<Uint8Array>(
      {
        pull: async (controller) => {
          let result: Awaited<ReturnType<typeof reader.read>>;
          try {
            result = await reader.read();
          } catch (err) {
            await abandon(err);
            throw err;
          }
          if (result.done) {
            await abandon(new Error(`Expected ${expected} bytes and received ${received}`));
            controller.close();
            return;
          }
          received += result.value.length;
          onBytes(result.value.length);
          if (!settled) {
            try {
              if (received > expected) throw new Error(`Received more than ${expected} bytes`);
              if (!writer) {
                await this.requireRoom(expected);
                await this.node.fs.mkdir(dir, { recursive: true });
                writer = new RangeWriter(this.node, file, this.tempName(file), expected);
              }
              await writer.write(result.value);
              if (received === expected) {
                await writer.commit();
                settled = true;
              }
            } catch (err) {
              await abandon(err);
            }
          }
          controller.enqueue(result.value);
        },
        cancel: async (reason) => {
          await abandon(reason);
          await reader.cancel(reason);
        },
      },
      { highWaterMark: 0 }
    );
  }

  /** Deletes temporary files left behind by processes that died while writing. */
  async sweep(now: number = Date.now()): Promise<void> {
    const names = await this.node.fs.readdir(this.root, { recursive: true }).catch(() => []);
    for (const name of names) {
      if (!name.endsWith(".tmp")) continue;
      const file = this.path(name);
      const stat = await this.node.fs.stat(file).catch(() => undefined);
      if (stat && now - stat.mtimeMs > STALE_TEMP_MS) {
        await this.node.fs.rm(file, { force: true }).catch(() => undefined);
      }
    }
  }

  private tempName(file: string): string {
    return `${file}.${this.node.crypto.randomUUID()}.tmp`;
  }

  private async ranges(dir: string): Promise<IRange[]> {
    const ranges: IRange[] = [];
    for (const name of await this.list(dir)) {
      const match = /^(\d+)-(\d+)$/.exec(name);
      if (!match) continue;
      ranges.push({
        begin: Number(match[1]),
        end: Number(match[2]),
        file: this.node.path.join(dir, name),
      });
    }
    return ranges.sort((a, b) => a.begin - b.begin || b.end - a.end);
  }

  private async cover(dir: string, begin: number, end: number): Promise<IPart[] | undefined> {
    let ranges = await this.ranges(dir);
    const parts: IPart[] = [];
    let at = begin;
    while (at < end) {
      let best: IRange | undefined;
      for (const range of ranges) {
        if (range.begin > at) break;
        if (range.end > at && (!best || range.end > best.end)) best = range;
      }
      if (!best) return undefined;
      const chosen = best;
      if (!(await this.isWhole(chosen))) {
        ranges = ranges.filter((range) => range !== chosen);
        continue;
      }
      const stop = Math.min(end, chosen.end);
      parts.push({ file: chosen.file, position: at - chosen.begin, remaining: stop - at });
      at = stop;
    }
    return parts;
  }

  /** Whether a range's size matches its name. One that does not is deleted. */
  private async isWhole(range: IRange): Promise<boolean> {
    const stat = await this.node.fs.stat(range.file).catch(() => undefined);
    if (stat?.size === range.end - range.begin) return true;
    if (stat) await this.node.fs.rm(range.file, { force: true }).catch(() => undefined);
    return false;
  }

  private async readPiece(part: IPart): Promise<Uint8Array> {
    const buffer = new Uint8Array(Math.min(part.remaining, READ_BYTES));
    const handle = await this.node.fs.open(part.file, "r");
    try {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, part.position);
      if (bytesRead === 0) throw new Error("A cached range ended early");
      return buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  }

  private async requireRoom(bytes: number): Promise<void> {
    if (Date.now() - this.freeCheckedAt >= FREE_SPACE_TTL_MS) {
      await this.node.fs.mkdir(this.root, { recursive: true });
      const stat = await this.node.fs.statfs(this.root);
      this.freeBytes = stat.bavail * stat.bsize;
      this.freeCheckedAt = Date.now();
    }
    if (this.freeBytes - bytes < this.options.reserveBytes) {
      throw new Error("The disk is nearly full");
    }
    this.freeBytes -= bytes;
  }
}

/** Gathers a range in memory a piece at a time, appending each to its temporary file. */
class RangeWriter {
  private readonly buffer: Uint8Array;
  private filled = 0;

  constructor(
    private readonly node: IHfdNodeModules,
    private readonly file: string,
    private readonly temp: string,
    private readonly size: number
  ) {
    this.buffer = new Uint8Array(Math.min(size, WRITE_BYTES));
  }

  async write(bytes: Uint8Array): Promise<void> {
    let offset = 0;
    while (offset < bytes.length) {
      const count = Math.min(bytes.length - offset, this.buffer.length - this.filled);
      this.buffer.set(bytes.subarray(offset, offset + count), this.filled);
      this.filled += count;
      offset += count;
      if (this.filled === this.buffer.length) await this.flush();
    }
  }

  async commit(): Promise<void> {
    await this.flush();
    // Without the sync, a power cut can leave a file of the right size holding zeros.
    const handle = await this.node.fs.open(this.temp, "r+");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await this.node.fs.rename(this.temp, this.file);
    } catch (err) {
      // Windows refuses to replace a file another process is reading. That file is this range.
      const existing = await this.node.fs.stat(this.file).catch(() => undefined);
      if (existing?.size !== this.size) throw err;
      await this.discard();
    }
  }

  async discard(): Promise<void> {
    await this.node.fs.rm(this.temp, { force: true }).catch(() => undefined);
  }

  private async flush(): Promise<void> {
    if (this.filled === 0) return;
    await this.node.fs.appendFile(this.temp, this.buffer.subarray(0, this.filled));
    this.filled = 0;
  }
}
