import { ApiError } from "@/lib/api/errors";

/**
 * Optimistic concurrency for the catalogue's records — categories, brands,
 * units and option templates. An edit form sends the `updatedAt` (ms) it read
 * as `version`; when the record was saved since, nothing is written and the
 * answer is 412: never a silent last-writer-wins between two screens. A flag
 * flipped from a list (bulk activate, a reorder) sends none and is not pinned.
 * Products pin the same way (lib/products/product-service.ts).
 *
 * `updatedAt` only moves on an edit: the product counts a category or brand
 * keeps are refreshed with `updated_at` left as it is. The write itself is
 * pinned with `pinnedRow` (lib/catalog/db-helpers.ts).
 */

/** The answer to a pinned change that meets a record saved since it was read. */
export function changedSinceReadError(record: string): ApiError {
  return new ApiError(`This ${record} changed since it was read. Reload it before changing it.`, 412, "PRECONDITION_FAILED");
}

/** Refuses the change when `expected` is given and the stored record has moved past it. */
export function assertEditVersion(record: string, stored: Date | string | undefined, expected: number | undefined): void {
  if (expected === undefined) return;
  if (!stored || new Date(stored).getTime() !== expected) throw changedSinceReadError(record);
}
