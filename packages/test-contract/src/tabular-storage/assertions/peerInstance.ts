/**
 * @license
 * Copyright 2027 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ITabularStorage } from "@workglow/storage";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { itExpectFail } from "../../itExpectFail";
import type { CompoundPrimaryKeyNames, CompoundSchema } from "../fixtures";
import type { TabularStorageContractOpts } from "../types";

type CompoundStorage = ITabularStorage<typeof CompoundSchema, typeof CompoundPrimaryKeyNames>;

const row = (name: string, option: string) => ({ name, type: "t", option, success: true });

/**
 * Two instances open on the same rows at once: two browser tabs, or two
 * processes on one folder. Every kind of write made through one has to reach the
 * other, including by the peer's own notification route where nothing but that
 * route connects them, and opening a peer must not cost anyone a row.
 */
export function peerInstanceBlock(opts: TabularStorageContractOpts): void {
  const itImpl = new Set(opts.expectedFailures ?? []).has("peerInstance") ? itExpectFail : it;

  describe.skipIf(!opts.createPeerStorage)("peerInstance", () => {
    let primary: CompoundStorage;
    let peer: CompoundStorage;

    const contents = async (storage: CompoundStorage) =>
      ((await storage.getAll()) ?? []).map((r) => `${r.name}:${r.option}`).sort();
    const bothHold = (expected: string[]) =>
      vi.waitFor(async () => {
        expect(await contents(primary)).toEqual(expected);
        expect(await contents(peer)).toEqual(expected);
      });

    beforeEach(async () => {
      primary = await opts.createStorage();
      await primary.setupDatabase?.();
      await primary.putBulk([row("a", "1"), row("b", "1")]);
      peer = await opts.createPeerStorage!(primary);
      await peer.setupDatabase?.();
    });

    afterEach(async () => {
      await primary.deleteAll();
      primary.destroy?.();
      peer.destroy?.();
      await opts.releaseStorage?.(primary);
      await opts.releaseStorage?.(peer);
    });

    itImpl(
      "a peer opened later sees the rows already stored",
      async () => {
        await bothHold(["a:1", "b:1"]);
      },
      opts.timeout
    );

    itImpl(
      "writes through either reach both",
      async () => {
        await primary.put(row("c", "1"));
        await peer.putBulk([row("d", "1"), row("e", "1")]);
        await bothHold(["a:1", "b:1", "c:1", "d:1", "e:1"]);

        await peer.put(row("a", "2"));
        await primary.delete({ name: "d", type: "t" });
        await bothHold(["a:2", "b:1", "c:1", "e:1"]);
      },
      opts.timeout
    );

    // `updateWhere` matches on non-key columns, which a backend without `query`
    // does not support either.
    if (opts.capabilities.supportsQuery) {
      itImpl(
        "updateWhere reaches the peer",
        async () => {
          await bothHold(["a:1", "b:1"]);
          await primary.updateWhere({ name: "a", type: "t", option: "1" }, { option: "2" });
          await bothHold(["a:2", "b:1"]);
        },
        opts.timeout
      );
    }

    itImpl(
      "deleteAll reaches the peer",
      async () => {
        await bothHold(["a:1", "b:1"]);
        await primary.deleteAll();
        await bothHold([]);
      },
      opts.timeout
    );
  });
}
