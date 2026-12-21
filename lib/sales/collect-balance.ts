import "server-only";

import "@/lib/sales/tender-modules";
import { and, eq, ne, sql } from "drizzle-orm";
import { postSaleBalanceSafely } from "@/lib/accounting/post-events";
import { AuthorizationError, ValidationError } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";
import { assertLocationAccess } from "@/lib/access/scope";
import { audit, type AuditContext } from "@/lib/audit";
import { adjustCustomerDue } from "@/lib/customers/customer-balances";
import { findCustomerForSale } from "@/lib/customers/customers";
import { isValidId, newId } from "@/lib/ids";
import { quantizeToCurrency } from "@/lib/intl/money";
import { db } from "@/lib/pg/client";
import { registerSessions, sales, saleTenders } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import type { PosOperator } from "@/lib/pos/operator";
import { assertOperatorAt } from "@/lib/pos/operator";
import { resolveSaleSession } from "@/lib/pos/register-session";
import { saleViewerOfOperator } from "@/lib/sales/sale-access";
import { runBalanceHooksInTransaction } from "@/lib/sales/sale-hooks";
import { appendSaleTenders, readSale, setTenderSettlements, type SaleRecord, type SaleTenderRecord } from "@/lib/sales/sale-record";
import { CLIENT_REQUEST_ID_PATTERN, type TenderInput } from "@/lib/sales/sale-types";
import { checkSaleTenders, settleSaleTenders } from "@/lib/sales/tenders";
import { normalizePosSettings } from "@/lib/settings/sections/pos";
import { normalizeTenderSettings } from "@/lib/settings/sections/tenders";
import { getSettingsLean } from "@/lib/settings/settings-store";
import type { ISettingsData } from "@/lib/settings/settings-types";

/**
 * Paying off a deposit sale at the till (main-app F3's `collectPOSBalance`).
 *
 * A deposit sale (`dueKind: "deposit"`, `due > 0`) holds its goods and owes
 * the rest. Each payment toward it is a tender appended to the sale with its
 * own request key, so a retried request adds nothing twice; the write is
 * conditional on the due it was priced against, so two tills collecting the
 * same balance at once cannot both succeed. The customer's due cache moves
 * with it in the same transaction, and each tender settles (L1's kinds).
 *
 * A credit sale's due (`dueKind: "credit"`) is NOT collected here: that is
 * G2's customer receipt (D-E19), which calls `applyDuePayment` below.
 *
 * Accounting: `// accounting: sale` (the balance's tenders; G1 posts them
 * as money in against the sale's due).
 */

export interface CollectBalanceResult {
  sale: SaleRecord;
  /** This payment completed the sale. */
  completed: boolean;
  /** The request had already been applied: nothing new happened. */
  replayed: boolean;
}

/** No tender on the sale carries this request key yet (Mongo's `"tenders.requestId": { $ne }`). */
function noTenderWith(requestId: string) {
  return sql`not exists (select 1 from ${saleTenders} where ${saleTenders.saleId} = ${sales._id} and ${saleTenders.requestId} = ${requestId})`;
}

export async function collectBalance(params: {
  saleId: string;
  tenders: TenderInput[];
  requestId: string;
  operator: PosOperator;
  registerSessionId?: string | null;
  registerSessionKey?: string | null;
  audit: AuditContext;
  settings?: ISettingsData;
  now?: Date;
}): Promise<CollectBalanceResult> {
  const requestId = String(params.requestId ?? "").trim();
  if (!CLIENT_REQUEST_ID_PATTERN.test(requestId)) throw new ValidationError("A payment needs its request key");
  if (!isValidId(params.saleId)) throw new ValidationError("This sale has nothing left to pay");
  const { operator } = params;
  if (!hasPermission(operator.permissions, "sales.create")) throw new AuthorizationError("You cannot take a payment");

  const sale = await readSale(params.saleId);
  if (!sale) throw new ValidationError("This sale has nothing left to pay");
  // Already applied: the tender with this key is on the sale.
  if (sale.tenders.some((tender) => tender.requestId === requestId)) {
    return { sale, completed: !(sale.due > 0), replayed: true };
  }
  if (sale.status === "voided" || sale.dueKind !== "deposit" || !(sale.due > 0)) {
    throw new ValidationError("This sale has nothing left to pay at the POS");
  }
  if (sale.registerId) assertOperatorAt(operator, { locationId: String(sale.locationId), registerId: String(sale.registerId) });

  const settings = params.settings ?? (await getSettingsLean());
  const pos = normalizePosSettings(settings.pos);
  const currency = sale.currency || settings.general?.defaultCurrency || "USD";
  const customer = sale.customerId ? await findCustomerForSale(String(sale.customerId)) : null;
  const now = params.now ?? new Date();

  const sessionId = await resolveSaleSession({
    registerId: sale.registerId ? String(sale.registerId) : null,
    registerSessionId: params.registerSessionId,
    registerSessionKey: params.registerSessionKey,
    required: pos.requireOpenRegister,
    isReplay: false,
  });
  if (sessionId && !sale.registerId) {
    // A back-office deposit has no register, so `resolveSaleSession` matched
    // the session to nothing: it must be a drawer at the sale's branch that
    // this cashier works (Q1: any branch's session id was taken, and the
    // money landed in a drawer the sale's books never see).
    const [drawer] = await db
      .select({ registerId: registerSessions.registerId, locationId: registerSessions.locationId })
      .from(registerSessions)
      .where(eq(registerSessions._id, sessionId))
      .limit(1);
    if (!drawer || String(drawer.locationId) !== String(sale.locationId)) {
      throw new ValidationError("This register session was not found");
    }
    assertOperatorAt(operator, { locationId: String(drawer.locationId), registerId: String(drawer.registerId) });
  }
  // A back-office deposit has no register for `assertOperatorAt` to check, and with no drawer
  // named nothing above checked its branch: the route reads the sale in the operator's scope,
  // and the service holds the same line for any other caller.
  if (!sale.registerId) assertLocationAccess(saleViewerOfOperator(operator).scope, String(sale.locationId));
  const checked = await checkSaleTenders({
    tenders: params.tenders,
    allowPartial: true,
    context: {
      total: sale.due,
      currency,
      channel: sale.channel,
      phase: "balance",
      customer,
      operator,
      offlineReplay: false,
      clientRequestId: requestId,
      settings: { tenders: normalizeTenderSettings(settings.tenders) },
    },
  });
  if (checked.paid <= 0) throw new ValidationError("Payment method is required");
  const appended: SaleTenderRecord[] = checked.tenders.map((tender) => ({
    ...tender,
    kind: "balance",
    collectedAt: now,
    collectedBy: operator.id,
    requestId,
    ...(sessionId ? { sessionId } : {}),
  }));
  const remaining = quantizeToCurrency(sale.due - checked.paid, currency);
  const completed = !(remaining > 0);

  const updated = await withTransaction("sale.collect-balance", async (tx) => {
    const claimed = await tx
      .update(sales)
      .set({
        due: remaining,
        paidAmount: quantizeToCurrency(sale.paidAmount + checked.paid, currency),
        paymentStatus: completed ? "paid" : "partially_paid",
        ...(completed ? { paidAt: now, dueKind: null } : {}),
      })
      .where(and(eq(sales._id, sale._id), ne(sales.status, "voided"), eq(sales.dueKind, "deposit"), eq(sales.due, sale.due), noTenderWith(requestId)))
      .returning({ id: sales._id });
    if (claimed.length !== 1) return null;
    await appendSaleTenders(tx, sale._id, appended);
    if (sale.customerId) await adjustCustomerDue(sale.customerId, -checked.paid, { tx, currency });
    const written = (await readSale(sale._id, tx))!;
    const settlements = await settleSaleTenders(written, { tx, operator, currency, now });
    if (settlements.size > 0) {
      await setTenderSettlements(tx, sale._id, settlements);
      for (const [index, settlement] of settlements) written.tenders[index]!.settlement = settlement;
    }
    await runBalanceHooksInTransaction({ sale: written, tx, now, key: `balance:${String(sale._id)}:${requestId}`, operator });
    return written;
  });

  if (!updated) {
    const fresh = await readSale(sale._id);
    if (fresh?.tenders.some((tender) => tender.requestId === requestId)) {
      return { sale: fresh, completed: !(fresh.due > 0), replayed: true };
    }
    throw new ValidationError("The balance changed while this payment was being taken. Look the sale up again.");
  }
  // accounting: sale (balance collected: the appended tenders, kind "balance", against the sale's due)
  await postSaleBalanceSafely(updated._id);
  await audit(params.audit, {
    action: "PAYMENT",
    resource: "sale",
    resourceId: String(updated._id),
    resourceName: updated.number,
    changes: { summary: `Balance of ${checked.paid} ${currency} taken on ${updated.number}${completed ? "; paid in full" : `; ${remaining} ${currency} left`}` },
    metadata: { amount: checked.paid, remaining, tenders: appended.map((tender) => ({ method: tender.method, amount: tender.amount })) },
  });
  return { sale: updated, completed, replayed: false };
}

/**
 * G2's seam: a customer receipt paid `amount` toward a credit sale's due.
 * Moves `Sale.due` only (the receipt moves the customer's cache itself);
 * refuses more than is owed, a voided sale, and a deposit's balance (the
 * till collects that). Call inside the receipt's transaction (`tx`); the
 * balance hooks run in it.
 */
export async function applyDuePayment(
  saleId: string,
  amount: number,
  options: { tx?: Tx | null; currency?: string; now?: Date } = {},
): Promise<SaleRecord> {
  const executor: Executor = options.tx ?? db;
  const sale = await readSale(saleId, executor);
  if (!sale) throw new ValidationError("Sale not found");
  if (sale.status === "voided" || sale.dueKind !== "credit") throw new ValidationError(`${sale.number} has no credit due to pay`);
  const currency = options.currency ?? sale.currency;
  const value = quantizeToCurrency(Number(amount), currency);
  if (!(value > 0)) throw new ValidationError("Enter an amount more than zero");
  if (value > sale.due + 0.000001) throw new ValidationError(`${sale.number} owes only ${sale.due} ${currency}`);
  const remaining = quantizeToCurrency(sale.due - value, currency);
  const moved = await executor
    .update(sales)
    .set({
      due: remaining,
      paidAmount: quantizeToCurrency(sale.paidAmount + value, currency),
      paymentStatus: remaining > 0 ? "partially_paid" : "paid",
      ...(remaining > 0 ? {} : { paidAt: options.now ?? new Date(), dueKind: null }),
    })
    .where(and(eq(sales._id, sale._id), eq(sales.due, sale.due), ne(sales.status, "voided"), eq(sales.dueKind, "credit")))
    .returning({ id: sales._id });
  if (moved.length !== 1) throw new ValidationError("The sale's due changed; try again");
  const updated = (await readSale(sale._id, executor))!;
  if (options.tx) {
    await runBalanceHooksInTransaction({
      sale: updated,
      tx: options.tx,
      now: options.now ?? new Date(),
      key: `due:${String(sale._id)}:${newId()}`,
      operator: null,
    });
  }
  return updated;
}

/**
 * G2's seam: a customer receipt that paid `amount` toward this credit sale was
 * reversed (a bounced cheque, a receipt taken by mistake): the amount is owed
 * again. The twin of `applyDuePayment`; call inside the reversal's transaction.
 * The sale stays on credit even when a return since took its goods back: the
 * money the receipt said came in never did.
 */
export async function restoreDuePayment(
  saleId: string,
  amount: number,
  options: { tx?: Tx | null; currency?: string } = {},
): Promise<SaleRecord> {
  const executor: Executor = options.tx ?? db;
  const sale = await readSale(saleId, executor);
  if (!sale) throw new ValidationError("Sale not found");
  const currency = options.currency ?? sale.currency;
  const value = quantizeToCurrency(Number(amount), currency);
  if (!(value > 0)) throw new ValidationError("Enter an amount more than zero");
  if (value > sale.paidAmount + 0.000001) throw new ValidationError(`${sale.number} was paid only ${sale.paidAmount} ${currency}`);
  const due = quantizeToCurrency(sale.due + value, currency);
  const paidAmount = quantizeToCurrency(sale.paidAmount - value, currency);
  const moved = await executor
    .update(sales)
    .set({ due, paidAmount, dueKind: "credit", paymentStatus: paidAmount > 0 ? "partially_paid" : "unpaid", paidAt: null })
    .where(and(eq(sales._id, sale._id), eq(sales.due, sale.due), eq(sales.paidAmount, sale.paidAmount)))
    .returning({ id: sales._id });
  if (moved.length !== 1) throw new ValidationError("The sale's due changed; try again");
  const updated = (await readSale(sale._id, executor))!;
  if (options.tx) {
    await runBalanceHooksInTransaction({
      sale: updated,
      tx: options.tx,
      now: new Date(),
      key: `due-back:${String(sale._id)}:${newId()}`,
      operator: null,
    });
  }
  return updated;
}
