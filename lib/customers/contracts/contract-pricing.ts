import { and, asc, eq, gte, inArray, isNull, lte, or } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { customerContractCustomers, customerContractLines, customerContracts } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import type { ContractPriceLine } from "@/lib/till-core/contract-prices";
import { addDays, businessDay, resolveTimeZone } from "../../dates/business-time";
import { isValidId } from "../../ids";

/** posmic catalog/pricing-context `ContractPricing`: a document's business day and the contract lines in force for it. */
export interface ContractPricing {
  day: string;
  lines: readonly ContractPriceLine[];
}

/**
 * CG-43 (D-496): what pricing reads of a customer's contracts. A line prices a customer's sales while its contract is
 * `active`, the customer is on it (not taken off) and the document's business day is inside the line's dates. The
 * rule that picks among the lines is till-core's (`contractPriceOf`), the same at every till.
 */

const lineColumns = {
  id: customerContractLines._id,
  contractId: customerContractLines.contractId,
  productId: customerContractLines.productId,
  variantId: customerContractLines.variantId,
  packUnitId: customerContractLines.packUnitId,
  price: customerContractLines.price,
  percentOff: customerContractLines.percentOff,
  minQty: customerContractLines.minQty,
  validFrom: customerContractLines.validFrom,
  validTo: customerContractLines.validTo,
};

type LineRow = { [K in keyof typeof lineColumns]: unknown } & { customerId?: string };

function lineOf(row: LineRow): ContractPriceLine {
  const num = (value: unknown) => (value === null || value === undefined ? null : Number(value));
  return {
    id: String(row.id),
    contractId: String(row.contractId),
    productId: String(row.productId),
    variantId: row.variantId ? String(row.variantId) : null,
    packUnitId: row.packUnitId ? String(row.packUnitId) : null,
    price: num(row.price),
    percentOff: num(row.percentOff),
    minQty: num(row.minQty),
    validFrom: String(row.validFrom),
    validTo: row.validTo ? String(row.validTo) : null,
  };
}

/** The business day a document dated `at` falls on, in the business's clock. */
export function contractDayOf(at: Date, timeZone: unknown): string {
  return businessDay(at, resolveTimeZone(timeZone));
}

/**
 * The customer's contract lines in force on `day` (every active contract they are on), for one document; null: no
 * customer, or nothing applies that day. One query.
 */
export async function contractPricingFor(customerId: string | null | undefined, day: string, executor: Executor = getDb()): Promise<ContractPricing | null> {
  const id = customerId ? String(customerId).toLowerCase() : "";
  if (!isValidId(id)) return null;
  const rows = await executor
    .select(lineColumns)
    .from(customerContractLines)
    .innerJoin(customerContracts, and(eq(customerContracts._id, customerContractLines.contractId), eq(customerContracts.status, "active")))
    .innerJoin(
      customerContractCustomers,
      and(eq(customerContractCustomers.contractId, customerContracts._id), eq(customerContractCustomers.customerId, id), isNull(customerContractCustomers.removedAt)),
    )
    .where(and(lte(customerContractLines.validFrom, day), or(isNull(customerContractLines.validTo), gte(customerContractLines.validTo, day))))
    .orderBy(asc(customerContractLines.contractId), asc(customerContractLines.position));
  if (rows.length === 0) return null;
  return { day, lines: rows.map((row) => lineOf(row)) };
}

/** The most contract lines a till's snapshot carries across its customers (D-496): past it a customer carries none. */
export const MAX_SNAPSHOT_CONTRACT_LINES = 20_000;

/**
 * The lines the till prices each customer's sales with, online and offline (D-496): those of the active contracts they
 * are on that have not ended by `today` less a day (the till's own clock may be a day behind the business's), oldest
 * first. A customer's active contracts hold at most `MAX_CUSTOMER_CONTRACT_LINES` (the contract service refuses more).
 * Across the customers asked about at most `budget` lines are carried; a customer past it is answered with
 * `online: true` and no lines: an offline sale for them is priced again on the server, and refused for review when its
 * price differs (as a group price changed meanwhile is).
 */
export async function tillContractPricesOf(
  customerIds: readonly string[],
  options: { today: string; budget?: number; executor?: Executor },
): Promise<Map<string, { lines: ContractPriceLine[]; online: boolean }>> {
  const ids = [...new Set(customerIds.map((id) => String(id).toLowerCase()).filter(isValidId))];
  const out = new Map<string, { lines: ContractPriceLine[]; online: boolean }>();
  if (ids.length === 0) return out;
  const from = addDays(options.today, -1);
  const rows = await (options.executor ?? getDb())
    .select({ ...lineColumns, customerId: customerContractCustomers.customerId })
    .from(customerContractLines)
    .innerJoin(customerContracts, and(eq(customerContracts._id, customerContractLines.contractId), eq(customerContracts.status, "active")))
    .innerJoin(customerContractCustomers, and(eq(customerContractCustomers.contractId, customerContracts._id), isNull(customerContractCustomers.removedAt)))
    .where(and(inArray(customerContractCustomers.customerId, ids), or(isNull(customerContractLines.validTo), gte(customerContractLines.validTo, from))))
    .orderBy(asc(customerContractCustomers.customerId), asc(customerContractLines.contractId), asc(customerContractLines.position));
  const byCustomer = new Map<string, ContractPriceLine[]>();
  for (const row of rows) {
    const list = byCustomer.get(String(row.customerId)) ?? [];
    list.push(lineOf(row));
    byCustomer.set(String(row.customerId), list);
  }
  let room = options.budget ?? MAX_SNAPSHOT_CONTRACT_LINES;
  // In the order asked (the snapshot's most recent customers first), so the budget goes to them.
  for (const id of ids) {
    const lines = byCustomer.get(id);
    if (!lines) continue;
    if (lines.length > room) {
      out.set(id, { lines: [], online: true });
      continue;
    }
    room -= lines.length;
    out.set(id, { lines, online: false });
  }
  return out;
}

/**
 * The rows a till reads, each with its contract lines (`contractPrices`) when it has any, or `contractPricesOnline`
 * when the snapshot had no room for them. A row is keyed by `id` or `_id`.
 */
export async function withTillContractPrices<T extends { id?: string; _id?: string }>(
  rows: readonly T[],
  options: { timeZone: unknown; now?: Date; budget?: number; executor?: Executor },
): Promise<Array<T & { contractPrices?: ContractPriceLine[]; contractPricesOnline?: true }>> {
  const keyOf = (row: T) => String(row._id ?? row.id ?? "");
  const today = contractDayOf(options.now ?? new Date(), options.timeZone);
  const prices = await tillContractPricesOf(rows.map(keyOf), { today, ...(options.budget !== undefined ? { budget: options.budget } : {}), ...(options.executor ? { executor: options.executor } : {}) });
  return rows.map((row) => {
    const found = prices.get(keyOf(row).toLowerCase());
    if (!found) return row;
    return found.online ? { ...row, contractPricesOnline: true as const } : { ...row, contractPrices: found.lines };
  });
}
