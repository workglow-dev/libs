/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it } from "vitest";
import { applyModelLifecycleToSearchResults } from "../../provider-utils/modelSearchQuery";
import type { ModelSearchResultItem } from "../../task/ModelSearchTask";
import {
  isModelLifecycleDay,
  isModelLifecycleSuggestable,
  isModelLifecycleUsable,
  makeModelLifecycleResolver,
  modelConfigLifecycle,
  modelLifecycleAt,
} from "../ModelLifecycle";

const day = (d: string): Date => new Date(`${d}T12:00:00Z`);

describe("modelLifecycleAt", () => {
  it("is active with no entry, or an entry that has not started", () => {
    expect(modelLifecycleAt(undefined)).toEqual({ status: "active" });
    expect(modelLifecycleAt({ deprecated: "2027-01-01" }, day("2026-12-18"))).toEqual({
      status: "active",
    });
  });

  it("reads a published deprecation with no end as deprecated", () => {
    expect(
      modelLifecycleAt({ deprecated: "2026-10-06", replacement: "b" }, day("2026-12-18"))
    ).toEqual({ status: "deprecated", since: "2026-10-06", ends: undefined, replacement: "b" });
  });

  it("is deprecated while a scheduled end is ahead, and names the next one", () => {
    const entry = {
      deprecated: "2026-11-23",
      routed: { on: "2027-01-10", to: "b" },
      retired: "2027-03-01",
    };
    expect(modelLifecycleAt(entry, day("2026-12-18"))).toEqual({
      status: "deprecated",
      since: "2026-11-23",
      ends: { kind: "routed", on: "2027-01-10", to: "b" },
      replacement: undefined,
    });
    // An end announced with no deprecation date still marks the model.
    expect(modelLifecycleAt({ retired: "2027-01-22" }, day("2026-12-18"))).toMatchObject({
      status: "deprecated",
      since: undefined,
      ends: { kind: "retired", on: "2027-01-22" },
    });
  });

  it("takes effect at the start of the scheduled UTC day", () => {
    const entry = { routed: { on: "2026-12-15", to: "b" }, retired: "2027-03-01" };
    expect(modelLifecycleAt(entry, new Date("2026-12-14T23:59:59Z")).status).toBe("deprecated");
    expect(modelLifecycleAt(entry, new Date("2026-12-15T00:00:00Z"))).toEqual({
      status: "routed",
      since: "2026-12-15",
      servedBy: "b",
      retires: "2027-03-01",
      replacement: undefined,
    });
    expect(modelLifecycleAt(entry, day("2027-03-01"))).toEqual({
      status: "retired",
      since: "2027-03-01",
      replacement: undefined,
    });
  });
});

describe("makeModelLifecycleResolver", () => {
  const resolve = makeModelLifecycleResolver(
    { "model-a": { retired: "2026-01-01", replacement: "model-b" } },
    (id) =>
      id
        .trim()
        .toLowerCase()
        .replace(/^vendor\//, "")
  );

  it("finds an entry under every spelling the normalizer maps", () => {
    expect(resolve(" Vendor/Model-A ", day("2026-12-18")).status).toBe("retired");
    expect(
      modelConfigLifecycle(resolve, { provider_config: { model_name: "model-a" } } as never).status
    ).toBe("retired");
  });

  it("answers active for an id the table does not name", () => {
    expect(resolve("model-b")).toEqual({ status: "active" });
    expect(resolve(undefined)).toEqual({ status: "active" });
  });
});

describe("lifecycle predicates", () => {
  it("suggests only active models, and refuses only retired ones", () => {
    const states = [
      modelLifecycleAt(undefined),
      modelLifecycleAt({ deprecated: "2026-01-01" }, day("2026-12-18")),
      modelLifecycleAt({ routed: { on: "2026-01-01", to: "b" } }, day("2026-12-18")),
      modelLifecycleAt({ retired: "2026-01-01" }, day("2026-12-18")),
    ];
    expect(states.map(isModelLifecycleSuggestable)).toEqual([true, false, false, false]);
    expect(states.map(isModelLifecycleUsable)).toEqual([true, true, true, false]);
  });

  it("accepts only real YYYY-MM-DD days", () => {
    expect(isModelLifecycleDay("2026-12-15")).toBe(true);
    expect(isModelLifecycleDay("2026-02-30")).toBe(false);
    expect(isModelLifecycleDay("2026-1-5")).toBe(false);
    expect(isModelLifecycleDay("December 15, 2026")).toBe(false);
  });
});

describe("applyModelLifecycleToSearchResults", () => {
  const item = (id: string): ModelSearchResultItem => ({
    id,
    label: id,
    description: "",
    record: {},
    raw: undefined,
  });
  const resolve = makeModelLifecycleResolver(
    {
      gone: { retired: "2026-01-01" },
      moved: { routed: { on: "2026-01-01", to: "new" } },
    },
    (id) => id
  );

  it("drops retired models and marks the rest that are not active", () => {
    const results = applyModelLifecycleToSearchResults(
      [item("new"), item("gone"), item("moved")],
      resolve,
      day("2026-12-18")
    );
    expect(results.map((r) => [r.id, r.lifecycle?.status])).toEqual([
      ["new", undefined],
      ["moved", "routed"],
    ]);
    expect(Object.hasOwn(results[0]!, "lifecycle")).toBe(false);
  });
});
