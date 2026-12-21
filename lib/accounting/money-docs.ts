import "server-only";

import { createHash } from "node:crypto";
import { inArray, sql, eq, type AnyColumn, type SQL } from "drizzle-orm";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import type { LocationScope } from "@/lib/access/scope";
import { getDb } from "@/lib/pg/client";
import { ledgerAccounts, locations } from "@/lib/pg/schema";
import { businessDay, dayEnd, dayStart, isDay } from "@/lib/dates/business-time";
import type { SystemAccountKey } from "@/lib/accounting/system-accounts";
import { idOf, idsOf, inBranches, isDuplicateKeyError } from "@/lib/accounting/books-db";

/**
 * What G2's money documents (receipts, payments, expenses, transfers,
 * opening balances) share: who did it, which branches a viewer may see, the
 * names a view shows, and the business day a document is dated on.
 */

export const OBJECT_ID = /^[0-9a-f]{24}$/i;

/** A branch money moves at: it exists and is switched on. */
export async function requireOpenBranch(locationId: string, field = "locationId"): Promise<{ id: string; name: string }> {
  const [branch] = OBJECT_ID.test(locationId)
    ? await getDb().select({ _id: locations._id, name: locations.name, isActive: locations.isActive }).from(locations).where(eq(locations._id, idOf(locationId))).limit(1)
    : [];
  if (!branch) throw new ValidationError({ [field]: ["Unknown branch"] });
  if (branch.isActive === false) throw new ValidationError({ [field]: ["This branch is switched off"] });
  return { id: branch._id, name: branch.name };
}

/** Not found unless the viewer may see this branch (a business-wide document: only the whole-business viewer). */
export function assertVisible(scope: LocationScope, locationId: unknown, what: string): void {
  const ids = scope.locationIds;
  if (ids === null) return;
  if (!locationId || !ids.includes(String(locationId))) throw new NotFoundError(what);
}

/**
 * A list's branch condition on `column` for the viewer, narrowed to one
 * branch when asked (out of scope: nothing).
 * Undefined when nothing narrows it.
 */
export function branchCondition(scope: LocationScope, location: string | null | undefined, column: AnyColumn): SQL | undefined {
  const ids = scope.locationIds;
  if (location) {
    if (!OBJECT_ID.test(location) || (ids !== null && !ids.includes(location))) return sql`false`;
    return eq(column, idOf(location));
  }
  return inBranches(scope, column);
}

/** Branch names by id, for views and lists. */
export async function locationNames(ids: readonly unknown[]): Promise<Map<string, string>> {
  const unique = idsOf(ids);
  if (unique.length === 0) return new Map();
  const rows = await getDb().select({ _id: locations._id, name: locations.name }).from(locations).where(inArray(locations._id, unique));
  return new Map(rows.map((row) => [row._id, row.name]));
}

/** An account as a view names it; the system key lets a screen show a system account's name in the viewer's language. */
export interface AccountLabel {
  id: string;
  code: string;
  name: string;
  systemKey: SystemAccountKey | null;
}

/** Accounts by id, for views and lists. */
export async function accountLabels(ids: readonly unknown[]): Promise<Map<string, Omit<AccountLabel, "id">>> {
  const unique = idsOf(ids);
  if (unique.length === 0) return new Map();
  const rows = await getDb()
    .select({ _id: ledgerAccounts._id, code: ledgerAccounts.code, name: ledgerAccounts.name, systemKey: ledgerAccounts.systemKey })
    .from(ledgerAccounts)
    .where(inArray(ledgerAccounts._id, unique));
  return new Map(rows.map((row) => [row._id, { code: row.code, name: row.name, systemKey: row.systemKey ?? null }]));
}

/** An account's label by id (an unknown id reads with empty words). */
export function labelOf(labels: Map<string, Omit<AccountLabel, "id">>, id: unknown): AccountLabel {
  return { id: String(id), ...(labels.get(String(id)) ?? { code: "", name: "", systemKey: null }) };
}

/** A duplicate-key error (a racing retry of the same request key). */
export function isDuplicateKey(error: unknown): boolean {
  return isDuplicateKeyError(error);
}

/**
 * The instant a document dated on a business day is recorded at: now when
 * the day is today (so its order among today's documents is real), else the
 * end of that day for a past day (it happened that day, after whatever else
 * did). A day after today is refused: money moves when it moves.
 */
export function documentInstant(
  day: string | null | undefined,
  timezone: string,
  now = new Date(),
  field = "day",
): { date: Date; day: string } {
  const today = businessDay(now, timezone);
  if (!day) return { date: now, day: today };
  if (!isDay(day)) throw new ValidationError({ [field]: ["Choose a date"] });
  if (day > today) throw new ValidationError({ [field]: ["A date in the future cannot be used"] });
  if (day === today) return { date: now, day };
  return { date: dayEnd(day, timezone), day };
}

/** The start of a business day: the date an expense or an opening balance is booked on. */
export function dayStartOf(day: string, timezone: string, today: string, field = "day"): Date {
  if (!isDay(day)) throw new ValidationError({ [field]: ["Choose a date"] });
  if (day > today) throw new ValidationError({ [field]: ["A date in the future cannot be used"] });
  return dayStart(day, timezone);
}

/**
 * The batch a later allocation (a receipt's advance applied, a supplier
 * payment's advance allocated) is filed under when the caller sent a key: a
 * digest of it, never the key itself. The batch is part of the journal's key,
 * and a key ending like a rebuild's suffix (`…:r1`) would read as a rebuild
 * to the reconcile, which would then reverse a journal that belongs.
 */
export function allocationBatchOf(requestKey: string): string {
  return createHash("sha256").update(requestKey).digest("hex").slice(0, 24);
}

/** The caller's key for a create: `<userId>:<Idempotency-Key>` (or none). */
export function requestKeyOf(userId: string, key: string | null | undefined): string | undefined {
  const value = key?.trim();
  return value ? `${userId}:${value}`.slice(0, 200) : undefined;
}
