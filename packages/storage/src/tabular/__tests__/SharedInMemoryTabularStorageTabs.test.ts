/**
 * @license
 * Copyright 2027 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ClientProvidedKeysOption } from "@workglow/storage";
import { SharedInMemoryTabularStorage, StorageUnsupportedError } from "@workglow/storage";
import { sleep, uuid4 } from "@workglow/util";
import type { DataPortSchemaObject } from "@workglow/util/schema";
import { afterEach, describe, expect, it, vi } from "vitest";

const CounterSchema = {
  type: "object",
  properties: {
    id: { type: "integer", "x-auto-generated": true },
    value: { type: "string" },
  },
  required: ["id", "value"],
  additionalProperties: false,
} as const satisfies DataPortSchemaObject;

const ItemSchema = {
  type: "object",
  properties: {
    id: { type: "string", "x-auto-generated": true },
    value: { type: "string" },
  },
  required: ["id", "value"],
  additionalProperties: false,
} as const satisfies DataPortSchemaObject;

const PK = ["id"] as const;

const open: { destroy(): void }[] = [];
const rawChannels: BroadcastChannel[] = [];

function openTab(channel: string, clientProvidedKeys: ClientProvidedKeysOption = "if-missing") {
  const tab = new SharedInMemoryTabularStorage(channel, ItemSchema, PK, [], clientProvidedKeys);
  open.push(tab);
  return tab;
}

/** A channel the test speaks on directly, standing in for a tab it controls. */
function openRaw(name: string): BroadcastChannel {
  const channel = new BroadcastChannel(name);
  rawChannels.push(channel);
  return channel;
}

afterEach(() => {
  for (const tab of open.splice(0)) tab.destroy();
  for (const channel of rawChannels.splice(0)) channel.close();
});

describe("SharedInMemoryTabularStorage generated keys", () => {
  it.each(["if-missing", "never"] as const)(
    "refuses a generated integer key under %s",
    (clientProvidedKeys) => {
      expect(
        () => new SharedInMemoryTabularStorage(uuid4(), CounterSchema, PK, [], clientProvidedKeys)
      ).toThrow(StorageUnsupportedError);
    }
  );

  it("accepts an integer key the caller always supplies", async () => {
    const tab = new SharedInMemoryTabularStorage(uuid4(), CounterSchema, PK, [], "always");
    open.push(tab);
    await tab.put({ id: 7, value: "x" });
    expect(await tab.get({ id: 7 })).toEqual({ id: 7, value: "x" });
    await expect(tab.put({ value: "y" })).rejects.toThrow(/is required/);
  });

  it('under "never", both tabs hold a row under the key its own tab generated', async () => {
    const channel = uuid4();
    const a = openTab(channel, "never");
    const b = openTab(channel, "never");
    await a.setupDatabase();
    await b.setupDatabase();

    const stored = await a.put({ value: "x" });
    await vi.waitFor(async () => expect(await b.getAll()).toEqual([stored]));

    await a.delete({ id: stored.id });
    await vi.waitFor(async () => expect(await b.size()).toBe(0));
  });

  it("holds local writes to the policy", async () => {
    const never = openTab(uuid4(), "never");
    const single = await never.put({ id: "mine", value: "x" });
    const [batched] = await never.putBulk([{ id: "mine", value: "y" }]);
    expect(single.id).not.toBe("mine");
    expect(batched.id).not.toBe("mine");
    expect(await never.size()).toBe(2);

    const always = openTab(uuid4(), "always");
    await expect(always.put({ value: "x" })).rejects.toThrow(/is required/);
    await expect(always.putBulk([{ id: "ok", value: "x" }, { value: "y" }])).rejects.toThrow(
      /is required/
    );
    expect(await always.size()).toBe(0);
  });
});

describe("SharedInMemoryTabularStorage between tabs", () => {
  it("updateWhere reaches the other tab", async () => {
    const channel = uuid4();
    const a = openTab(channel);
    const b = openTab(channel);
    await a.setupDatabase();
    await b.setupDatabase();
    await a.put({ id: "1", value: "before" });
    await vi.waitFor(async () => expect(await b.size()).toBe(1));

    await a.updateWhere({ id: "1", value: "before" }, { value: "after" });

    await vi.waitFor(async () =>
      expect(await b.get({ id: "1" })).toEqual({ id: "1", value: "after" })
    );
  });

  it("a tab joining does not disturb the tabs already open", async () => {
    const channel = uuid4();
    const a = openTab(channel);
    const b = openTab(channel);
    await a.setupDatabase();
    await b.setupDatabase();
    await a.put({ id: "1", value: "x" });
    await vi.waitFor(async () => expect(await b.size()).toBe(1));
    const events: string[] = [];
    for (const tab of [a, b]) {
      tab.on("clearall", () => events.push("clearall"));
      tab.on("put", () => events.push("put"));
    }

    const c = openTab(channel);
    await c.setupDatabase();
    await sleep(50);

    expect(await c.getAll()).toEqual([{ id: "1", value: "x" }]);
    expect(events).toEqual([]);
  });

  it("keeps a row written before the first sync answer arrives", async () => {
    const channel = uuid4();
    const a = openTab(channel);
    await a.setupDatabase();
    await a.put({ id: "1", value: "old" });
    await a.put({ id: "2", value: "x" });

    const b = openTab(channel);
    const ready = b.setupDatabase();
    await b.put({ id: "1", value: "new" });
    await b.put({ id: "3", value: "y" });
    await ready;

    await vi.waitFor(async () => {
      for (const tab of [a, b]) {
        const rows = (await tab.getAll()) ?? [];
        expect(rows.map((r) => `${r.id}:${r.value}`).sort()).toEqual(["1:new", "2:x", "3:y"]);
      }
    });
  });

  it("applies one answer to its own request and ignores every other", async () => {
    const channel = uuid4();
    const peer = openRaw(channel);
    const requests: string[] = [];
    peer.onmessage = (event: MessageEvent) => {
      if (event.data.type === "SYNC_REQUEST") requests.push(event.data.syncId);
    };
    const answer = (syncId: string, id: string) =>
      peer.postMessage({ type: "SYNC_RESPONSE", syncId, data: [{ id, value: "x" }] });

    const tab = openTab(channel);
    const ready = tab.setupDatabase();
    await vi.waitFor(() => expect(requests.length).toBeGreaterThan(0));
    await sleep(20);
    const own = requests[requests.length - 1];

    answer("another tab's request", "foreign");
    peer.postMessage({ type: "SYNC_RESPONSE", syncId: own, data: [] });
    answer(own, "first");
    answer(own, "late");
    await ready;
    await sleep(50);

    expect(await tab.getAll()).toEqual([{ id: "first", value: "x" }]);
  });

  it("still syncs with a tab on a version that sends no request id", async () => {
    const channel = uuid4();
    const peer = openRaw(channel);
    const replies: unknown[] = [];
    peer.onmessage = (event: MessageEvent) => {
      if (event.data.type === "SYNC_REQUEST") {
        peer.postMessage({ type: "SYNC_RESPONSE", data: [{ id: "old", value: "x" }] });
      } else if (event.data.type === "SYNC_RESPONSE") {
        replies.push(event.data.data);
      }
    };
    const tab = openTab(channel);
    await tab.setupDatabase();
    expect(await tab.getAll()).toEqual([{ id: "old", value: "x" }]);

    peer.postMessage({ type: "SYNC_REQUEST" });
    await vi.waitFor(() => expect(replies).toEqual([[{ id: "old", value: "x" }]]));
  });
});
