import "server-only";

import "@/lib/sales/tender-modules";
import { and, eq, inArray, sql } from "drizzle-orm";
import { postSaleVoidSafely } from "@/lib/accounting/post-events";
import { AuthorizationError, ConflictError, ValidationError } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";
import type { LocationScope } from "@/lib/access/scope";
import { audit, type AuditContext } from "@/lib/audit";
import { adjustCustomerDue } from "@/lib/customers/customer-balances";
import { applyStockMovements } from "@/lib/inventory/stock-ledger";
import { voidSerials } from "@/lib/inventory/serials";
import type { StockLineInput } from "@/lib/inventory/stock-types";
import { quantizeToCurrency } from "@/lib/intl/money";
import { db } from "@/lib/pg/client";
import { kioskOrders, registerSessions, sales } from "@/lib/pg/schema";
import { inStockTransaction } from "@/lib/pg/transaction";
import { assertOperatorAt, type PosOperator } from "@/lib/pos/operator";
import { voidApprovalNeeds } from "@/lib/access/role-limits";
import { approvalMetadata, approvalNote, requireManagerApproval, type ManagerApprovalInput } from "@/lib/pos/manager-approval";
import { stockLocationOf } from "@/lib/locations/stock-source";
import { addCashEvent, loadSession } from "@/lib/pos/register-session";
import { openDrawersAt, type OpenDrawer } from "@/lib/sales/exchange-credit";
import { loadAccessibleSale, saleViewerOfOperator } from "@/lib/sales/sale-access";
import { runVoidHooksAfterCommit, runVoidHooksInTransaction } from "@/lib/sales/sale-hooks";
import { approvalJson, readSale, type ManagerApprovalRecord, type SaleRecord } from "@/lib/sales/sale-record";
import { auditQuotationReopened, reopenQuotationInVoid } from "@/lib/sales/quotations/quotation-convert";
import { getTenderKind, reverseSaleTenders } from "@/lib/sales/tenders";
import { releaseCouponUse } from "@/lib/marketing/coupons/coupons";

/** Where a back-office void's cash comes from (see `voidSale`). */
export interface BackofficeVoidCash {
  /** The cash the sale's tenders put into drawers. */
  amount: number;
  /**
   * A drawer still open with the sale's cash in it: the void waits for its
   * close. `till` when it is the session the sale was rung up in, so the
   * till can void it there instead.
   */
  openDrawer: { sessionId: string; number: string; till: boolean } | null;
  /** The open drawers at the sale's branch the cash can go back out of (none while `openDrawer`). */
  drawers: OpenDrawer[];
}

export async function backofficeVoidCash(
  sale: Pick<SaleRecord, "channel" | "tenders" | "locationId" | "registerSessionId" | "currency">,
  scope: LocationScope,
): Promise<BackofficeVoidCash> {
  const inDrawers = sale.tenders.filter((tender) => getTenderKind(tender.method)?.cash && tender.sessionId);
  const amount = quantizeToCurrency(inDrawers.reduce((sum, tender) => sum + tender.amount, 0), sale.currency);
  if (!(amount > 0)) return { amount: 0, openDrawer: null, drawers: [] };
  const [open] = await db
    .select({ _id: registerSessions._id, number: registerSessions.number })
    .from(registerSessions)
    .where(and(inArray(registerSessions._id, [...new Set(inDrawers.map((tender) => String(tender.sessionId)))]), eq(registerSessions.status, "open")))
    .limit(1);
  if (open) {
    const till = sale.channel === "pos" && String(open._id) === String(sale.registerSessionId ?? "");
    return { amount, openDrawer: { sessionId: String(open._id), number: open.number, till }, drawers: [] };
  }
  return { amount, openDrawer: null, drawers: await openDrawersAt([String(sale.locationId)], scope) };
}

/**
 * Voiding a sale: the sale is struck out as if it had not happened — the
 * goods go back on the shelf (through the ledger, at the lines' cost
 * snapshots), every tender is given back (cash out of the drawer, the
 * registry's `reverse` for the kinds that hold a balance), the customer's
 * due comes off their account.
 *
 * At the till a void needs `pos.void` and the SAME open register session
 * the sale was rung up in (a mistake caught in the shift; anything later is
 * a return). In the back office, `sales.edit` voids an invoice that has no
 * returns yet. A sale that was part-returned cannot be voided.
 *
 * Cash a till took went into a drawer, so a back-office void gives it back
 * out of one (`backofficeVoidCash`): never while a drawer still holding it is
 * open (its count still expects that cash), and once they are all closed, out
 * of an open drawer at the sale's branch, as a `refund` on that drawer.
 *
 * Accounting: `// accounting: sale_void` marks where G1 posts the reversal.
 */
export async function voidSale(params: {
  saleId: string;
  reason: string;
  operator: PosOperator;
  /** The till's open session (a till void), or the open drawer a back-office void pays its cash out of. */
  registerSessionId?: string | null;
  registerSessionKey?: string | null;
  channel: "pos" | "backoffice";
  audit: AuditContext;
  /** Roles review 10: a colleague's PIN approving a till void the operator may not make alone. */
  approval?: ManagerApprovalInput | null;
  now?: Date;
}): Promise<{ sale: SaleRecord; replayed: boolean }> {
  const { operator } = params;
  const now = params.now ?? new Date();
  const reason = String(params.reason ?? "").trim().slice(0, 500);
  if (!reason) throw new ValidationError("Say why the sale is voided");
  const viewer = saleViewerOfOperator(operator);
  const sale = await loadAccessibleSale(params.saleId, viewer.scope);
  if (sale.status === "voided") return { sale, replayed: true };
  if (sale.returnedTotal > 0 || sale.status !== "completed") {
    throw new ConflictError("A sale with returns cannot be voided; take the rest back as a return");
  }
  // At the till the right is read once the register's branch is known (G6: its till role), below.
  if (params.channel !== "pos" && !hasPermission(operator.permissions, "sales.edit")) throw new AuthorizationError("You cannot void this sale");

  let sessionId: string | null = null;
  let approval: ManagerApprovalRecord | null = null;
  if (params.channel === "pos") {
    if (!sale.registerId) throw new ValidationError("This sale was not rung up at a register");
    assertOperatorAt(operator, { locationId: String(sale.locationId), registerId: String(sale.registerId) });
    // G6: the right as this branch's till role has it; without it, a colleague's PIN approves this one void (roles review 10).
    approval = await requireManagerApproval({
      needs: voidApprovalNeeds(operator),
      approval: params.approval,
      operator,
      place: { locationId: String(sale.locationId), registerId: String(sale.registerId) },
      canApprove: true,
      defaults: { discountCapPercent: 100 },
      now,
    });
    // Only in the register session the sale was taken in: a sale with no
    // session, or one from an earlier shift, is a return, not a void.
    if (!sale.registerSessionId || (!params.registerSessionId && !params.registerSessionKey)) {
      throw new ConflictError("A sale can only be voided in the register session it was taken in; take it back as a return instead");
    }
    const open = await loadSession({ sessionId: params.registerSessionId, sessionKey: params.registerSessionKey }, viewer.scope);
    if (open.status !== "open" || String(open._id) !== String(sale.registerSessionId)) {
      throw new ConflictError("A sale can only be voided in the register session it was taken in; take it back as a return instead");
    }
    sessionId = open._id;
  }
  const currency = sale.currency;
  const cashBack = quantizeToCurrency(
    sale.tenders.filter((tender) => getTenderKind(tender.method)?.cash).reduce((sum, tender) => sum + tender.amount, 0),
    currency,
  );

  // A back-office void used to strike out a till's cash sale with no drawer giving the cash back:
  // the open drawer's count lost it (an "over" at the close), a closed one's books did.
  let payout: { sessionId: string; number: string; amount: number } | null = null;
  if (params.channel === "backoffice") {
    const cash = await backofficeVoidCash(sale, viewer.scope);
    if (cash.openDrawer) {
      throw new ConflictError(
        cash.openDrawer.till
          ? `${sale.number} was rung up in drawer ${cash.openDrawer.number}, which is still open: void it at the till, in that session`
          : `${sale.number}'s cash is in drawer ${cash.openDrawer.number}, which is still open: void it here once that drawer is closed`,
      );
    }
    if (cash.amount > 0) {
      const drawer = params.registerSessionId ? await loadSession({ sessionId: params.registerSessionId }, viewer.scope).catch(() => null) : null;
      if (!drawer || drawer.status !== "open") throw new ValidationError(`Choose the open drawer the ${cash.amount} ${currency} in cash goes back out of`);
      if (String(drawer.locationId) !== String(sale.locationId)) throw new ValidationError("The cash goes back out of a drawer at the sale's branch");
      payout = { sessionId: drawer._id, number: drawer.number, amount: cash.amount };
    }
  }

  let afterCommit: (() => Promise<void>) | null = null;
  let reopened: { _id: string; number: string } | null = null;
  const written = await inStockTransaction("sale.void", async (tx) => {
    afterCommit = null;
    reopened = null;
    // Kiosk order before sale is the shared lock order with kiosk checkout.
    // A paid/ready order follows the void atomically; handed-over history is
    // deliberately left intact for the normal return flow.
    let kioskOrder: typeof kioskOrders.$inferSelect | null = null;
    if (sale.kioskOrderId) {
      const [locked] = await tx.select().from(kioskOrders).where(eq(kioskOrders._id, sale.kioskOrderId)).for("update").limit(1);
      kioskOrder = locked ?? null;
    }
    const claimedRows = await tx
      .update(sales)
      .set({
        status: "voided",
        voidedAt: now,
        voidedBy: operator.id,
        voidReason: reason,
        ...(approval ? { approvals: sql`coalesce(${sales.approvals}, '[]'::jsonb) || ${JSON.stringify([approvalJson(approval)])}::jsonb` } : {}),
      })
      .where(and(eq(sales._id, sale._id), eq(sales.status, "completed"), eq(sales.returnedTotal, 0)))
      .returning({ id: sales._id });
    if (claimedRows.length !== 1) throw new ConflictError("This sale changed while it was being voided");
    const claimed = (await readSale(sale._id, tx))!;
    if (kioskOrder && ["paid", "ready"].includes(kioskOrder.status)) {
      const cancelled = await tx
        .update(kioskOrders)
        .set({ status: "cancelled", cancelledAt: now, cancelledBy: operator.id, cancelReason: "sale voided" })
        .where(and(eq(kioskOrders._id, kioskOrder._id), eq(kioskOrders.saleId, claimed._id), inArray(kioskOrders.status, ["paid", "ready"])))
        .returning({ id: kioskOrders._id });
      if (cancelled.length !== 1) throw new ConflictError("The linked kiosk order changed while this sale was being voided");
    }

    // Kiosk mode: back onto the shelves the sale took them from.
    const stockAt = await stockLocationOf(String(claimed.locationId), tx);
    const stockLines: StockLineInput[] = claimed.lines.map((line) => ({
      productId: String(line.productId),
      variantId: line.variantId ? String(line.variantId) : null,
      locationId: stockAt,
      qty: line.qty,
      kind: "sale_return",
      ...(line.unitCost !== undefined ? { unitCost: line.unitCost } : {}),
      ref: String(line._id),
      source: { kind: "sale_return", id: String(claimed._id), number: claimed.number },
      reason: `void: ${reason}`,
      // G11: back into the batches they came from.
      ...(line.batches && line.batches.length > 0 ? { batches: line.batches.map((portion) => ({ number: portion.number, expiry: portion.expiry, qty: portion.qty })) } : {}),
    }));
    const ledger = await applyStockMovements(stockLines, {
      key: `void:${String(claimed._id)}`,
      actor: { userId: operator.id, name: operator.name },
      channel: params.channel,
      tx,
    });
    afterCommit = ledger.afterCommit;
    // CRM 2 P35: its units with serial numbers go back on the shelf they left.
    await voidSerials(tx, { saleId: String(claimed._id), locationId: stockAt, userId: operator.id, reason });

    if (claimed.due > 0 && claimed.customerId) {
      await adjustCustomerDue(claimed.customerId, -claimed.due, { tx, currency });
    }
    await reverseSaleTenders(claimed, { tx, operator, currency, now, reason: "void" });
    // CRM §4.10: a coupon's use comes back with the void.
    await releaseCouponUse(tx, String(claimed._id), "void", now);
    if (cashBack > 0 && sessionId) {
      await addCashEvent({
        sessionId,
        kind: "refund",
        amount: cashBack,
        reason: `Void ${claimed.number}`,
        operator,
        requestId: `void-${String(claimed._id)}`,
        saleId: claimed._id,
        now,
        tx,
      });
    }
    if (payout) {
      await addCashEvent({
        sessionId: payout.sessionId,
        kind: "refund",
        amount: payout.amount,
        reason: `Void ${claimed.number}`,
        operator,
        requestId: `void-${String(claimed._id)}`,
        saleId: claimed._id,
        now,
        tx,
      });
    }
    await runVoidHooksInTransaction({ sale: claimed, operator, tx, now });
    // P12: the quotation it was made from is accepted again (docs/QUOTATION_PLAN.md §4.4 step 6).
    reopened = await reopenQuotationInVoid(tx, claimed, { userId: operator.id, name: operator.name }, reason, now);
    return claimed;
  });

  // accounting: sale_void (reverse the sale's posting; cash refund event on the session when cashBack > 0)
  if (afterCommit) await (afterCommit as () => Promise<void>)();
  await runVoidHooksAfterCommit({ sale: written, operator, now });
  await postSaleVoidSafely(written._id);
  await audit(params.audit, {
    action: "STATUS_CHANGE",
    resource: "sale",
    resourceId: String(written._id),
    resourceName: written.number,
    changes: {
      before: { status: "completed" },
      after: { status: "voided" },
      summary: `Voided ${written.number}: ${reason}${payout ? ` (${payout.amount} ${currency} in cash out of drawer ${payout.number})` : ""}${approvalNote(approval)}`,
    },
    metadata: { cashBack, channel: params.channel, ...(payout ? { drawer: { sessionId: String(payout.sessionId), number: payout.number, amount: payout.amount } } : {}), ...approvalMetadata(approval) },
  });
  const reopenedQuotation = reopened as { _id: string; number: string } | null;
  if (reopenedQuotation) await auditQuotationReopened(params.audit, reopenedQuotation, written);
  return { sale: written, replayed: false };
}
