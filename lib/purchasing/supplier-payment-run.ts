import "server-only";

import { createHash } from "node:crypto";
import { ApiError, AuthorizationError, publicErrorMessage, ValidationError } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";
import { assertLocationAccess } from "@/lib/access/scope";
import { inArray } from "drizzle-orm";
import { quantizeToCurrency } from "@/lib/intl/money";
import { checkCashCovers } from "@/lib/accounting/cash-guard";
import { requireMoneyAccount } from "@/lib/accounting/money-accounts";
import { idOf } from "@/lib/inventory/stock-db";
import { payablesAging } from "@/lib/payables/statements";
import { db } from "@/lib/pg/client";
import { supplierPayments } from "@/lib/pg/schema";
import type { PurchasingActor } from "@/lib/purchasing/purchasing-actor";
import { purchasingSettings, requireBranch } from "@/lib/purchasing/purchasing-context";
import type { SupplierPaymentRunInput } from "@/lib/purchasing/purchasing-schemas";
import { recordSupplierPayment } from "@/lib/purchasing/supplier-payments";

/**
 * Money review gap 3: a payment run from Accounting → Payables. Several
 * suppliers paid at once from one account, on one day, the same way: one
 * ordinary supplier payment each (`recordSupplierPayment`, spread over its
 * open bills oldest due first), so every rule of a single payment holds —
 * `purchasing.pay`, the branch it leaves from being the payer's, another
 * branch's cash refused, the cash guard, the cash line at its own branch.
 *
 * - Each amount is at most what the business owes that supplier now, net of
 *   their advances and return credits, as the payer's branches see it
 *   (Payables' "Net owed"): a run settles debts, it does not pay ahead.
 * - The cash guard asks once, up front, for the run's total: a short cash
 *   account refuses the whole run (409 `CASH_SHORT`) before anything is paid,
 *   and "record anyway" (`allowOverdraw`) carries to every payment.
 * - Each payment is keyed by the run's key and its supplier, so the same run
 *   sent again pays nobody twice (the route's Idempotency-Key answers a
 *   finished run; these keys cover one that died part way).
 * - One supplier's failure (a bill paid meanwhile, a race) does not stop the
 *   others: the answer says, per supplier, what was paid or why not.
 */

export type SupplierPaymentRunResult =
  | { supplierId: string; supplierName: string; ok: true; payment: { id: string; number: string; amount: number } }
  | { supplierId: string; supplierName: string; ok: false; code: string; message: string };

export interface SupplierPaymentRun {
  results: SupplierPaymentRunResult[];
  paid: number;
  failed: number;
  /** What the payments that went through came to. */
  total: number;
  currency: string;
}

/** A payment's own key within a run: the run's (already the caller's) and the supplier, short enough to store. */
export function runPaymentKey(runKey: string, supplierId: string): string {
  return `run:${createHash("sha256").update(runKey).digest("hex").slice(0, 32)}:${supplierId.toLowerCase()}`;
}

function failureOf(error: unknown): { code: string; message: string } {
  if (error instanceof ValidationError) {
    const first = Object.values(error.errors).flat()[0];
    return { code: error.code, message: first ?? error.message };
  }
  if (error instanceof ApiError) return { code: error.code, message: error.message };
  return { code: "INTERNAL_ERROR", message: publicErrorMessage(error, "The payment was not recorded") };
}

export async function runSupplierPayments(
  input: SupplierPaymentRunInput & { requestKey?: string },
  actor: PurchasingActor,
): Promise<SupplierPaymentRun> {
  if (!hasPermission(actor.permissions, "purchasing.pay")) throw new AuthorizationError("You cannot pay suppliers");
  try {
    assertLocationAccess(actor.scope, input.locationId);
  } catch {
    throw new AuthorizationError("You can only pay from a branch you work at");
  }
  const [settings] = await Promise.all([purchasingSettings(), requireBranch(input.locationId)]);
  const q = (value: number) => quantizeToCurrency(value, settings.currency);
  // The account is checked once (exists, holds money, is not another branch's cash) and named on every payment.
  const account = await requireMoneyAccount(input.accountId, { scope: actor.scope, withTransit: true });

  // The same run sent again (its first try died part way): what it paid already is its answer, not checked again.
  const results = new Map<string, SupplierPaymentRunResult>();
  if (input.requestKey) {
    const keys = input.payments.map((row) => runPaymentKey(input.requestKey!, row.supplierId));
    const earlier = await db
      .select({
        _id: supplierPayments._id,
        supplierId: supplierPayments.supplierId,
        supplierName: supplierPayments.supplierName,
        number: supplierPayments.number,
        amount: supplierPayments.amount,
      })
      .from(supplierPayments)
      .where(inArray(supplierPayments.requestKey, keys));
    for (const doc of earlier) {
      const id = String(doc.supplierId).toLowerCase();
      results.set(id, { supplierId: id, supplierName: doc.supplierName, ok: true, payment: { id: String(doc._id), number: doc.number, amount: doc.amount } });
    }
  }

  // What each supplier is owed now, net, across the payer's branches.
  const aging = await payablesAging(actor, {});
  const owed = new Map(aging.rows.map((row) => [row.supplier.id.toLowerCase(), row]));
  const toPay: Array<{ supplierId: string; supplierName: string; amount: number }> = [];
  for (const row of input.payments) {
    const id = row.supplierId.toLowerCase();
    if (results.has(id)) continue;
    const known = owed.get(id);
    const supplierName = known?.supplier.name ?? "";
    const amount = q(row.amount);
    const net = q(known?.net ?? 0);
    if (!(amount > 0)) {
      results.set(id, { supplierId: id, supplierName, ok: false, code: "VALIDATION_ERROR", message: "A payment pays something" });
    } else if (!(net > 0)) {
      results.set(id, { supplierId: id, supplierName, ok: false, code: "NOTHING_OWED", message: "Nothing is owed to this supplier" });
    } else if (amount > net) {
      results.set(id, { supplierId: id, supplierName, ok: false, code: "OVER_OWED", message: `At most ${net} is owed to this supplier` });
    } else {
      toPay.push({ supplierId: id, supplierName, amount });
    }
  }

  // The cash guard, once for the whole run: a short account refuses it before anyone is paid.
  const total = q(toPay.reduce((sum, row) => sum + row.amount, 0));
  if (toPay.length > 0) {
    await checkCashCovers(account, total, { permissions: actor.permissions, currency: settings.currency, allowOverdraw: input.allowOverdraw });
  }

  // One after the other: each payment claims its bills in its own transaction.
  for (const row of toPay) {
    try {
      const payment = await recordSupplierPayment(
        {
          supplierId: row.supplierId,
          locationId: input.locationId,
          ...(input.paidAt ? { paidAt: input.paidAt } : {}),
          amount: row.amount,
          ...(input.method ? { method: input.method } : {}),
          accountId: idOf(account._id),
          ...(input.reference ? { reference: input.reference } : {}),
          ...(input.note ? { note: input.note } : {}),
          allocations: [],
          autoAllocate: true,
          ...(input.allowOverdraw ? { allowOverdraw: true } : {}),
          ...(input.requestKey ? { requestKey: runPaymentKey(input.requestKey, row.supplierId) } : {}),
        },
        actor,
      );
      results.set(row.supplierId, {
        supplierId: row.supplierId,
        supplierName: payment.supplier.name,
        ok: true,
        payment: { id: payment.id, number: payment.number, amount: payment.amount },
      });
    } catch (error) {
      results.set(row.supplierId, { supplierId: row.supplierId, supplierName: row.supplierName, ok: false, ...failureOf(error) });
    }
  }

  // In the order they were asked for.
  const ordered = input.payments.map((row) => results.get(row.supplierId.toLowerCase())!);
  const done = ordered.filter((row): row is Extract<SupplierPaymentRunResult, { ok: true }> => row.ok);
  return {
    results: ordered,
    paid: done.length,
    failed: ordered.length - done.length,
    total: q(done.reduce((sum, row) => sum + row.payment.amount, 0)),
    currency: settings.currency,
  };
}
