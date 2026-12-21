import "server-only";

import { inArray, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { accountingContextOf, type AccountingContext } from "@/lib/accounting/accounting-context";
import { isUniqueViolation, NotFoundError, uniqueViolationConstraint, ValidationError } from "@/lib/api/errors";
import { idOf, locationNames as stockLocationNames, readLocations } from "@/lib/inventory/stock-db";
import { PurchaseRuleError } from "@/lib/purchasing/purchase-rule-error";
import type { PurchaseActorRecord } from "@/lib/purchasing/purchase-records";
import type { PurchasingViewer } from "@/lib/purchasing/purchasing-actor";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { findSupplierForPurchase } from "@/lib/suppliers/suppliers";
import type { SupplierPurchaseView } from "@/lib/suppliers/supplier-types";
import type { TaxRoundingMode } from "@/lib/tax/tax-constants";
import { DEFAULT_CURRENCY } from "@/config/branding.config";
import { businessDay } from "@/lib/dates/business-time";
import { db } from "@/lib/pg/client";

/**
 * What every purchasing service reads around the document itself: the
 * business's currency and tax rounding, the branch and the supplier it is
 * for, who did it. Server-only.
 */

export const OBJECT_ID = /^[0-9a-f]{24}$/i;

/** One read of the settings a purchasing write needs. */
export async function purchasingSettings(): Promise<{ currency: string; rounding: TaxRoundingMode }> {
  const settings = await getSettingsLean();
  return {
    currency: (settings.general?.defaultCurrency || DEFAULT_CURRENCY).toUpperCase(),
    rounding: settings.tax?.rounding === "line" ? "line" : "document",
  };
}

/** The business timezone and currency, as accounting reads them (`accountingContext`), from the settings on PostgreSQL. */
export async function businessContext(): Promise<AccountingContext> {
  return accountingContextOf(await getSettingsLean());
}

/** Who did it, as a document stores it: the user id when it is one, and the name. */
export function actorRef(actor: Pick<PurchasingViewer, "userId" | "name">): PurchaseActorRecord {
  return { ...(OBJECT_ID.test(actor.userId) ? { userId: idOf(actor.userId) } : {}), name: actor.name };
}

/** A branch goods can arrive at: it exists, is switched on and holds stock. */
export async function requireStockingBranch(locationId: string, field = "locationId"): Promise<{ id: string; name: string }> {
  const branch = OBJECT_ID.test(locationId) ? ((await readLocations(db, [locationId])).get(idOf(locationId)) ?? null) : null;
  if (!branch) throw new ValidationError({ [field]: ["Unknown branch"] });
  if (branch.isActive === false) throw new ValidationError({ [field]: ["This branch is switched off"] });
  if (branch.stocksInventory === false) throw new ValidationError({ [field]: ["This branch does not hold stock"] });
  return { id: branch._id, name: branch.name };
}

/** A branch money can leave from: it exists and is switched on. */
export async function requireBranch(locationId: string, field = "locationId"): Promise<{ id: string; name: string }> {
  const branch = OBJECT_ID.test(locationId) ? ((await readLocations(db, [locationId])).get(idOf(locationId)) ?? null) : null;
  if (!branch) throw new ValidationError({ [field]: ["Unknown branch"] });
  if (branch.isActive === false) throw new ValidationError({ [field]: ["This branch is switched off"] });
  return { id: branch._id, name: branch.name };
}

/**
 * The supplier a document is for. New business (an order, goods without an
 * order) needs an active one; paperwork for what already happened (a bill, a
 * payment, a return) may name an archived one.
 */
export async function requireSupplier(supplierId: string, options: { active: boolean }): Promise<SupplierPurchaseView> {
  const supplier = OBJECT_ID.test(supplierId) ? await findSupplierForPurchase(idOf(supplierId)) : null;
  if (!supplier) throw new ValidationError({ supplierId: ["Unknown supplier"] });
  if (options.active && !supplier.isActive) throw new ValidationError({ supplierId: ["This supplier is archived"] });
  return supplier;
}

/** Turns a rule's refusal into a 400 on its field; anything else passes through. */
export function asValidationError(error: unknown): unknown {
  return error instanceof PurchaseRuleError ? new ValidationError({ [error.field]: [error.message] }) : error;
}

/** Not found unless the viewer may see this branch. */
export function assertVisible(viewer: Pick<PurchasingViewer, "scope">, locationId: unknown, what: string): void {
  const ids = viewer.scope.locationIds;
  if (ids !== null && !ids.includes(String(locationId))) throw new NotFoundError(what);
}

/**
 * A list's branch condition on `column` for the viewer, narrowed to one
 * branch when asked (out of scope: nothing); undefined: every branch.
 */
export function branchCondition(viewer: Pick<PurchasingViewer, "scope">, column: AnyColumn, location?: string): SQL | undefined {
  const ids = viewer.scope.locationIds;
  if (location) {
    if (ids !== null && !ids.includes(location)) return sql`false`;
    return inArray(column, [idOf(location)]);
  }
  if (ids === null) return undefined;
  return ids.length === 0 ? sql`false` : inArray(column, ids.map(idOf));
}

/** Branch names by id, for views and lists. */
export async function locationNames(ids: readonly unknown[]): Promise<Map<string, string>> {
  return stockLocationNames(ids);
}

/** The day a date field sent ("YYYY-MM-DD" arrives as that day's UTC midnight). */
export const dayOf = (value: Date): string => value.toISOString().slice(0, 10);

/**
 * Stock and money move when they move (as a supplier payment does): a goods
 * receipt, a bill, a return or a refund is never dated after today. Today is
 * the business's, or the UTC day a form that defaulted to it sent, whichever
 * is later.
 */
export async function assertNotFuture(date: Date | null | undefined, field: string): Promise<void> {
  if (!date) return;
  const { timezone } = await businessContext();
  const now = new Date();
  const businessToday = businessDay(now, timezone);
  const today = dayOf(now) > businessToday ? dayOf(now) : businessToday;
  if (dayOf(date) > today) throw new ValidationError({ [field]: ["A date in the future cannot be used"] });
}

/**
 * Is it a duplicate-key error (a racing retry)? With `constraint`, only on
 * that unique index (`goods_receipts_request_key_index`).
 */
export function isDuplicateKey(error: unknown, constraint?: string): boolean {
  if (!isUniqueViolation(error)) return false;
  return constraint === undefined || uniqueViolationConstraint(error) === constraint;
}
