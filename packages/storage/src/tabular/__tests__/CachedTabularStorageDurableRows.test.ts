/**
 * @license
 * Copyright 2027 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  CachedTabularStorage,
  InMemoryTabularStorage,
  SharedInMemoryTabularStorage,
} from "@workglow/storage";
import { uuid4 } from "@workglow/util";
import type { DataPortSchemaObject } from "@workglow/util/schema";
import { describe, expect, it, vi } from "vitest";

const NoteSchema = {
  type: "object",
  properties: {
    id: { type: "string", "x-auto-generated": true },
    text: { type: "string", maxLength: 5 },
  },
  required: ["id", "text"],
  additionalProperties: false,
} as const satisfies DataPortSchemaObject;

const NotePK = ["id"] as const;

describe("CachedTabularStorage takes rows as the durable store returns them", () => {
  it('keeps the durable key under clientProvidedKeys "never"', async () => {
    const durable = new InMemoryTabularStorage(NoteSchema, NotePK, [], "never");
    const cached = new CachedTabularStorage(durable, undefined, NoteSchema, NotePK, [], "never");

    const stored = await cached.put({ text: "one" });

    expect(await cached.get({ id: stored.id })).toEqual(stored);
    expect(await cached.getAll()).toEqual([stored]);
    expect(await durable.getAll()).toEqual([stored]);
  });

  it("reads a row the durable store accepted but the schema's limits would refuse", async () => {
    const durable = new InMemoryTabularStorage(
      NoteSchema,
      NotePK,
      [],
      "if-missing",
      undefined,
      undefined,
      [],
      "off"
    );
    const writer = new CachedTabularStorage(durable, undefined, NoteSchema, NotePK);
    const stored = await writer.put({ text: "far too long" });

    const reader = new CachedTabularStorage(durable, undefined, NoteSchema, NotePK);
    expect(await reader.get({ id: stored.id })).toEqual(stored);
    expect(await reader.query({ text: "far too long" })).toEqual([stored]);
  });

  it("drops its rows when the durable store reports a delete without naming the row", async () => {
    const durable = new SharedInMemoryTabularStorage(`cached_${uuid4()}`, NoteSchema, NotePK);
    await durable.setupDatabase();
    const cached = new CachedTabularStorage(durable, undefined, NoteSchema, NotePK);
    const unsubscribe = cached.subscribeToChanges(() => {});
    try {
      await cached.put({ text: "one" });
      expect(await cached.query({ text: "one" })).toHaveLength(1);

      await durable.deleteAll();

      await vi.waitFor(async () => {
        expect((await cached.query({ text: "one" })) ?? []).toEqual([]);
      });
      // Still a working cache: the next row is read back, not reported missing.
      await durable.put({ text: "two" });
      await vi.waitFor(async () => {
        expect(await cached.query({ text: "two" })).toHaveLength(1);
      });
    } finally {
      unsubscribe();
      durable.destroy();
    }
  });
});
