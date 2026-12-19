/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ModelConfig } from "./ModelSchema";
import { readModelName } from "./ModelEffort";

/**
 * A vendor's published schedule for one model, as dates (`YYYY-MM-DD`, UTC).
 * It is a schedule rather than a status so the table ages on its own: a model
 * whose shutdown is announced for March reads as deprecated until then and as
 * retired from that day, with no edit in between.
 */
export interface ModelLifecycleEntry {
  /** The vendor marked the model deprecated or legacy, or announced its end. */
  readonly deprecated?: string | undefined;
  /**
   * From `on`, the vendor answers requests naming this model with `to`, billed
   * at that model's rates. The request still succeeds, which is what keeps a
   * routed model from being noticed: the caller gets another model's answer.
   */
  readonly routed?: { readonly on: string; readonly to: string } | undefined;
  /** From this date, requests naming the model fail. */
  readonly retired?: string | undefined;
  /** What the vendor recommends in its place. */
  readonly replacement?: string | undefined;
}

/** Lifecycle entries keyed by canonical model id, as the provider's profile rows are. */
export type ModelLifecycleTable = Readonly<Record<string, ModelLifecycleEntry>>;

/** What a scheduled end turns a model into. */
export type ModelLifecycleEnd =
  | { readonly kind: "routed"; readonly on: string; readonly to: string }
  | { readonly kind: "retired"; readonly on: string };

/**
 * Where a model stands on a given day.
 *
 * - `active`: nothing announced.
 * - `deprecated`: still served as itself, with an end announced or a
 *   deprecation published; `ends` is the next scheduled change, if any.
 * - `routed`: requests succeed but another model (`servedBy`) answers them.
 * - `retired`: requests fail.
 */
export type ModelLifecycleState =
  | { readonly status: "active" }
  | {
      readonly status: "deprecated";
      readonly since: string | undefined;
      readonly ends: ModelLifecycleEnd | undefined;
      readonly replacement: string | undefined;
    }
  | {
      readonly status: "routed";
      readonly since: string;
      readonly servedBy: string;
      /** The day routing stops and requests start failing, if announced. */
      readonly retires: string | undefined;
      readonly replacement: string | undefined;
    }
  | {
      readonly status: "retired";
      readonly since: string;
      readonly replacement: string | undefined;
    };

export type ModelLifecycleStatus = ModelLifecycleState["status"];

export const MODEL_LIFECYCLE_ACTIVE: ModelLifecycleState = { status: "active" };

/** JSON Schema for {@link ModelLifecycleState}, for a port or record that carries one. */
export const ModelLifecycleStateSchema = {
  type: "object",
  properties: {
    status: { type: "string", enum: ["active", "deprecated", "routed", "retired"] },
    since: { type: "string" },
    ends: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["routed", "retired"] },
        on: { type: "string" },
        to: { type: "string" },
      },
      required: ["kind", "on"],
    },
    servedBy: { type: "string" },
    retires: { type: "string" },
    replacement: { type: "string" },
  },
  required: ["status"],
} as const;

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Whether `day` is a `YYYY-MM-DD` date that names a real calendar day. */
export function isModelLifecycleDay(day: string): boolean {
  if (!ISO_DAY.test(day)) return false;
  const parsed = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day;
}

function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/**
 * The state `entry` describes on the UTC day of `now`. A scheduled date takes
 * effect at the start of its day.
 */
export function modelLifecycleAt(
  entry: ModelLifecycleEntry | undefined,
  now: Date = new Date()
): ModelLifecycleState {
  if (entry === undefined) return MODEL_LIFECYCLE_ACTIVE;
  const today = utcDay(now);
  const reached = (day: string | undefined): day is string => day !== undefined && day <= today;
  const replacement = entry.replacement;

  if (reached(entry.retired)) {
    return { status: "retired", since: entry.retired, replacement };
  }
  if (entry.routed !== undefined && reached(entry.routed.on)) {
    return {
      status: "routed",
      since: entry.routed.on,
      servedBy: entry.routed.to,
      retires: entry.retired,
      replacement,
    };
  }

  const ends: ModelLifecycleEnd[] = [];
  if (entry.routed !== undefined) {
    ends.push({ kind: "routed", on: entry.routed.on, to: entry.routed.to });
  }
  if (entry.retired !== undefined) ends.push({ kind: "retired", on: entry.retired });
  ends.sort((a, b) => a.on.localeCompare(b.on));
  const next = ends[0];

  if (reached(entry.deprecated) || next !== undefined) {
    return {
      status: "deprecated",
      since: reached(entry.deprecated) ? entry.deprecated : undefined,
      ends: next,
      replacement,
    };
  }
  return MODEL_LIFECYCLE_ACTIVE;
}

export type ModelLifecycleResolver = (
  modelName: string | undefined,
  now?: Date | undefined
) => ModelLifecycleState;

/**
 * A provider's lifecycle lookup: `normalize` is the same one its profile
 * resolver uses, so every spelling of an id a gateway sends lands on the same
 * entry. An id the table does not name is `active` — the table records what a
 * vendor announced, and silence is not an announcement.
 */
export function makeModelLifecycleResolver(
  table: ModelLifecycleTable,
  normalize: (id: string) => string
): ModelLifecycleResolver {
  return (modelName, now) => {
    const id = normalize(modelName ?? "");
    return modelLifecycleAt(Object.hasOwn(table, id) ? table[id] : undefined, now);
  };
}

/** The lifecycle of the model a config names, read from its `provider_config.model_name`. */
export function modelConfigLifecycle(
  resolve: ModelLifecycleResolver,
  model: ModelConfig | undefined,
  now?: Date | undefined
): ModelLifecycleState {
  return resolve(readModelName(model), now);
}

/** Whether a request naming the model can still succeed (it may be answered by another model). */
export function isModelLifecycleUsable(state: ModelLifecycleState): boolean {
  return state.status !== "retired";
}

/**
 * Whether a UI should offer the model to someone choosing one now: only an
 * `active` model. A deprecated model still works but is on its way out, and a
 * routed one is a different model under an old name.
 */
export function isModelLifecycleSuggestable(state: ModelLifecycleState): boolean {
  return state.status === "active";
}
