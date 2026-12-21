import "server-only";

import type { AnyColumn, SQL } from "drizzle-orm";
import { inBranches } from "@/lib/accounting/books-db";
import { NotFoundError } from "@/lib/api/errors";
import { canAccessLocation, scopeOf, type LocationScope } from "@/lib/access/scope";
import { sales } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import type { PosOperator } from "@/lib/pos/operator";
import { readSale, type SaleRecord } from "@/lib/sales/sale-record";

/**
 * Which sales a person may read: the ones at the branches in their scope
 * (BRIEF §6: scope is a required argument of every list and read, never
 * built from a request body). A sale outside it answers 404, so a till learns
 * nothing about another branch's sales by asking.
 */

export interface SaleViewer {
  userId: string;
  scope: LocationScope;
  permissions: readonly string[];
}

interface SessionUserLike {
  id: string;
  isOwner?: boolean | null;
  permissions: readonly string[];
  locationIds?: readonly string[] | null;
  registerIds?: readonly string[] | null;
}

export function saleViewerOf(user: SessionUserLike): SaleViewer {
  return {
    userId: user.id,
    scope: scopeOf({ isOwner: user.isOwner === true, locationIds: user.locationIds ?? [], registerIds: user.registerIds ?? [] }),
    permissions: user.permissions,
  };
}

/** The operator as a viewer: THEIR branches, not the signed-in account's. */
export function saleViewerOfOperator(operator: PosOperator): SaleViewer {
  return {
    userId: operator.id,
    scope: scopeOf({ isOwner: operator.isOwner, locationIds: operator.locationIds, registerIds: operator.registerIds }),
    permissions: operator.permissions,
  };
}

/** The condition every sale list adds: the viewer's branches (none for someone who sees them all). */
export function saleScopeCondition(scope: LocationScope, column: AnyColumn = sales.locationId): SQL | undefined {
  return inBranches(scope, column);
}

/** A sale the viewer may read, or 404. */
export async function loadAccessibleSale(id: string, scope: LocationScope, executor?: Executor): Promise<SaleRecord> {
  const sale = await readSale(id, executor);
  if (!sale || !canAccessLocation(scope, String(sale.locationId))) throw new NotFoundError("Sale");
  return sale;
}
