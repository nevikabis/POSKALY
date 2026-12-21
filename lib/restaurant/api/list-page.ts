import * as z from "zod";
import { ValidationError } from "@/lib/api/errors";

/**
 * The list convention's server half (R2.3, R-13, D-101): a list answers
 * `{ items, nextCursor }` for `?limit=&cursor=`. A cursor is the last row's
 * key, base64url JSON, opaque to clients; each list decodes it with the
 * schema of its own key, so a cursor from another list (or a forged one) is
 * a 400 on `cursor`, never a query.
 */

export function encodeCursor(key: unknown): string {
  return Buffer.from(JSON.stringify(key), "utf8").toString("base64url");
}

/** The key a cursor carries, or null without one. */
export function decodeCursor<T>(raw: string | undefined, schema: z.ZodType<T>): T | null {
  if (raw === undefined) return null;
  try {
    const parsed = schema.safeParse(JSON.parse(Buffer.from(raw, "base64url").toString("utf8")));
    if (parsed.success) return parsed.data;
  } catch {
    // Falls through to the refusal.
  }
  throw new ValidationError({ cursor: ["Not a cursor of this list: pass the nextCursor the previous page gave"] });
}

/** A page read with `limit + 1` rows: the first `limit`, and the cursor of the last while more follow. */
export function pageOf<Row, Item>(rows: readonly Row[], limit: number, keyOf: (row: Row) => unknown, toItem: (row: Row) => Item): { items: Item[]; nextCursor: string | null } {
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { items: page.map(toItem), nextCursor: rows.length > limit && last !== undefined ? encodeCursor(keyOf(last)) : null };
}

/**
 * A bounded list held in memory (a register's operators, the plans) paged by
 * a key the list is sorted on: the items after `after`, `limit` of them.
 */
export function pageInMemory<Item>(items: readonly Item[], limit: number, after: string | null, keyOf: (item: Item) => string): { items: Item[]; nextCursor: string | null } {
  const sorted = [...items].sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : keyOf(a) > keyOf(b) ? 1 : 0));
  const rest = after === null ? sorted : sorted.filter((item) => keyOf(item) > after);
  return pageOf(rest, limit, keyOf, (item) => item);
}

/** A cursor that is one string key. */
export const StringKey = z.string().min(1).max(400);
