/**
 * @license
 * Copyright 2025 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ModelLifecycleResolver } from "../model/ModelLifecycle";
import { isModelLifecycleUsable } from "../model/ModelLifecycle";
import type { ModelSearchResultItem } from "../task/ModelSearchTask";

/**
 * Normalized search string for model search, or undefined when absent or whitespace-only.
 */
export function normalizedModelSearchQuery(query: string | undefined): string | undefined {
  const t = query?.trim();
  return t ? t.toLowerCase() : undefined;
}

/**
 * Filter static/SDK model rows by optional query (substring match on label, value, or description).
 */
export function filterLabeledModelsByQuery<
  T extends { label: string; value: string; description?: string },
>(models: ReadonlyArray<T>, query: string | undefined): T[] {
  const q = normalizedModelSearchQuery(query);
  if (!q) return [...models];
  return models.filter(
    (m) =>
      m.value.toLowerCase().includes(q) ||
      m.label.toLowerCase().includes(q) ||
      m.description?.toLowerCase().includes(q)
  );
}

/**
 * Filter {@link ModelSearchResultItem} rows by optional query.
 */
export function filterModelSearchResultsByQuery(
  results: ModelSearchResultItem[],
  query: string | undefined
): ModelSearchResultItem[] {
  const q = normalizedModelSearchQuery(query);
  if (!q) return results;
  return results.filter(
    (m) =>
      m.id.toLowerCase().includes(q) ||
      m.label.toLowerCase().includes(q) ||
      m.description.toLowerCase().includes(q)
  );
}

/**
 * Applies the provider's lifecycle table to search results: a retired model is
 * dropped, since a request naming it fails, and any other model that is not
 * `active` carries its state on `lifecycle` so a picker can say so. A vendor's
 * live model list goes through this too — vendors keep listing a model they
 * route to another for months.
 */
export function applyModelLifecycleToSearchResults(
  results: readonly ModelSearchResultItem[],
  lifecycle: ModelLifecycleResolver,
  now?: Date | undefined
): ModelSearchResultItem[] {
  const kept: ModelSearchResultItem[] = [];
  for (const item of results) {
    const state = lifecycle(item.id, now);
    if (!isModelLifecycleUsable(state)) continue;
    kept.push(state.status === "active" ? item : { ...item, lifecycle: state });
  }
  return kept;
}
