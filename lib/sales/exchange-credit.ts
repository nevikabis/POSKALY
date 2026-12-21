import "server-only";

import { and, desc, eq, inArray, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import { idOf, inBranches } from "@/lib/accounting/books-db";
import { postSaleReturnSafely } from "@/lib/accounting/post-events";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";
import { canAccessLocation, canAccessRegister, type LocationScope } from "@/lib/access/scope";
import { audit, type AuditContext } from "@/lib/audit";
import { findCustomerForSale } from "@/lib/customers/customers";
import { isValidId, newId } from "@/lib/ids";
import { quantizeToCurrency } from "@/lib/intl/money";
import { db } from "@/lib/pg/client";
import { customers, locations, registers, registerSessions, saleReturns, sales } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { sessionOperator, type SessionUserLike } from "@/lib/pos/operator";
import { addCashEvent, loadSession } from "@/lib/pos/register-session";
import { appendExchangeSettlement, salesOf, type ExchangeSettlementKind, type ExchangeSettlementRecord, type SaleRecord } from "@/lib/sales/sale-record";
import { readSale } from "./sale-record";
import { noncashTradeInTenders } from "../trade-ins/trade-in-refunds";
import { issueStoreCredit } from "@/lib/store-credit/store-credit";

/**
 * Exchange credit no sale spent (Q1, the owner's decision on open question 5:
 * the 1.0 stopgap). A return refunded as an exchange puts its refund in
 * `customer_advances` for the next sale to spend. When the exchange is
 * dismissed, its sale voided, or the new goods cost less, the rest stayed
 * owed with nothing in the app to pay it out — and a cashier who handed over
 * cash instead left the drawer short. This lists that credit and settles it
 * by hand: the customer's store credit (a named customer), or cash out of an
 * open drawer at the return's branch. v1.1 settles it at the till instead.
 *
 * What is left: the refund, less what the exchange sale (unless voided)
 * spent, less what was settled. The books' customer_advances check
 * (lib/accounting/reliability.ts) counts it the same way.
 */

export interface ExchangeCreditRow {
  returnId: string;
  number: string;
  returnedAt: string;
  saleId: string;
  saleNumber: string;
  locationId: string;
  locationName: string;
  /** Null: a walk-in, paid out in cash only. */
  customer: { id: string; name: string } | null;
  currency: string;
  refunded: number;
  spent: number;
  settled: number;
  unspent: number;
  exchangeSaleNumber: string | null;
  exchangeSaleVoided: boolean;
}

export interface OpenDrawer {
  sessionId: string;
  locationId: string;
  registerName: string;
  number: string;
}

/** What a row of the list is worked out from: the return's own columns. */
interface ReturnDoc {
  _id: string;
  number: string;
  returnedAt: Date;
  saleId: string;
  saleNumber: string;
  locationId: string;
  customerId: string | null;
  currency: string;
  refundMethod: string;
  refundAmount: number;
  exchangeSaleId: string | null;
  exchangeSettled: number | null;
}
type SaleDoc = Pick<SaleRecord, "_id" | "number" | "status" | "tenders" | "customerId">;

const RETURN_COLUMNS = {
  _id: saleReturns._id,
  number: saleReturns.number,
  returnedAt: saleReturns.returnedAt,
  saleId: saleReturns.saleId,
  saleNumber: saleReturns.saleNumber,
  locationId: saleReturns.locationId,
  customerId: saleReturns.customerId,
  currency: saleReturns.currency,
  refundMethod: saleReturns.refundMethod,
  refundAmount: saleReturns.refundAmount,
  exchangeSaleId: saleReturns.exchangeSaleId,
  exchangeSettled: saleReturns.exchangeSettled,
};

/** What the exchange sale spent of this return's credit: nothing without one, or once it was voided. */
function spentBy(returnId: string, exchangeSale: SaleDoc | undefined): number {
  if (!exchangeSale || exchangeSale.status === "voided") return 0;
  return exchangeSale.tenders
    .filter((tender) => tender.meta && String(tender.meta.exchangeReturnId) === returnId)
    .reduce((sum, tender) => sum + Number(tender.amount), 0);
}

async function rowsOf(returns: ReturnDoc[]): Promise<ExchangeCreditRow[]> {
  if (returns.length === 0) return [];
  const saleIds = [...new Set(returns.flatMap((row) => (row.exchangeSaleId ? [row.saleId, row.exchangeSaleId] : [row.saleId])))];
  const saleList = await salesOf(await db.select().from(sales).where(inArray(sales._id, saleIds)));
  const saleById = new Map<string, SaleDoc>(saleList.map((sale) => [String(sale._id), sale]));
  const customerIdOf = (row: ReturnDoc) => row.customerId ?? saleById.get(String(row.saleId))?.customerId ?? null;
  const customerIds = [...new Set(returns.map(customerIdOf).filter(Boolean).map(String))];
  const [branchRows, customerRows] = await Promise.all([
    db
      .select({ _id: locations._id, name: locations.name })
      .from(locations)
      .where(inArray(locations._id, [...new Set(returns.map((row) => String(row.locationId)))])),
    customerIds.length ? db.select({ _id: customers._id, name: customers.name }).from(customers).where(inArray(customers._id, customerIds)) : Promise.resolve([]),
  ]);
  const locationName = new Map(branchRows.map((location) => [String(location._id), location.name]));
  const customerName = new Map(customerRows.map((customer) => [String(customer._id), customer.name]));

  return returns.map((row) => {
    const returnId = String(row._id);
    const exchangeSale = row.exchangeSaleId ? saleById.get(String(row.exchangeSaleId)) : undefined;
    const refunded = quantizeToCurrency(Number(row.refundAmount), row.currency);
    const spent = quantizeToCurrency(spentBy(returnId, exchangeSale), row.currency);
    const settled = quantizeToCurrency(Number(row.exchangeSettled ?? 0), row.currency);
    const customerId = customerIdOf(row);
    return {
      returnId,
      number: row.number,
      returnedAt: new Date(row.returnedAt).toISOString(),
      saleId: String(row.saleId),
      saleNumber: row.saleNumber,
      locationId: String(row.locationId),
      locationName: locationName.get(String(row.locationId)) ?? "",
      customer: customerId ? { id: String(customerId), name: customerName.get(String(customerId)) ?? "" } : null,
      currency: row.currency,
      refunded,
      spent,
      settled,
      unspent: Math.max(0, quantizeToCurrency(refunded - spent - settled, row.currency)),
      exchangeSaleNumber: exchangeSale?.number ?? null,
      exchangeSaleVoided: exchangeSale?.status === "voided",
    };
  });
}

/** Exchange credit not spent nor settled, at the viewer's branches, newest first. */
export async function listUnspentExchangeCredits(scope: LocationScope): Promise<ExchangeCreditRow[]> {
  const returns = await db
    .select(RETURN_COLUMNS)
    .from(saleReturns)
    .where(
      and(
        eq(saleReturns.refundMethod, "exchange"),
        inBranches(scope, saleReturns.locationId),
        // Fully settled ones need no look at their sale.
        sql`coalesce(${saleReturns.exchangeSettled}, 0) < ${saleReturns.refundAmount}`,
      ),
    )
    .orderBy(desc(saleReturns.returnedAt));
  return (await rowsOf(returns)).filter((row) => row.unspent > 0);
}

/** The open drawers the viewer may pay cash out of, at these branches. */
export async function openDrawersAt(locationIds: readonly string[], scope: LocationScope): Promise<OpenDrawer[]> {
  const ids = locationIds.filter((id) => isValidId(id) && canAccessLocation(scope, id));
  if (ids.length === 0) return [];
  const sessions = await db
    .select({ _id: registerSessions._id, registerId: registerSessions.registerId, locationId: registerSessions.locationId, number: registerSessions.number })
    .from(registerSessions)
    .where(and(eq(registerSessions.status, "open"), inArray(registerSessions.locationId, ids.map(idOf))));
  const reachable = sessions.filter((session) => canAccessRegister(scope, String(session.registerId)));
  const registerRows = reachable.length
    ? await db.select({ _id: registers._id, name: registers.name }).from(registers).where(inArray(registers._id, reachable.map((session) => session.registerId)))
    : [];
  const registerName = new Map(registerRows.map((register) => [String(register._id), register.name]));
  return reachable.map((session) => ({
    sessionId: String(session._id),
    locationId: String(session.locationId),
    registerName: registerName.get(String(session.registerId)) ?? "",
    number: session.number,
  }));
}

export interface ExchangeCreditActor {
  user: SessionUserLike;
  scope: LocationScope;
  audit: AuditContext;
}

/**
 * Settles what is left of a return's exchange credit, all of it: the named
 * customer's store credit (`customers.manage_credit`), or cash out of an open
 * drawer at the return's branch (`pos.return`). One transaction: the store
 * credit lot or the drawer's `refund` event, and the settlement on the return,
 * claimed against what was read — an exchange sale or another settlement
 * meanwhile makes this a 409. The return's journal then carries it.
 */
async function assertExchangeCashAllowed(saleId: string): Promise<void> {
  const sale = await readSale(saleId);
  if (sale && (await noncashTradeInTenders(sale)).size > 0) {
    throw new ValidationError("Exchange credit from a trade-in can be used for another purchase");
  }
}

export async function settleExchangeCredit(
  returnId: string,
  input: { kind: ExchangeSettlementKind; registerSessionId?: string | null },
  actor: ExchangeCreditActor,
): Promise<ExchangeCreditRow> {
  if (input.kind === "store_credit" && !hasPermission(actor.user.permissions, "customers.manage_credit")) {
    throw new AuthorizationError("You cannot give store credit");
  }
  if (input.kind === "cash" && !hasPermission(actor.user.permissions, "pos.return")) {
    throw new AuthorizationError("You cannot pay a refund out of a drawer");
  }
  const [saleReturn] = isValidId(returnId) ? await db.select(RETURN_COLUMNS).from(saleReturns).where(eq(saleReturns._id, idOf(returnId))).limit(1) : [];
  if (!saleReturn || saleReturn.refundMethod !== "exchange" || !canAccessLocation(actor.scope, String(saleReturn.locationId))) {
    throw new NotFoundError("Return");
  }
  if (input.kind === "cash") await assertExchangeCashAllowed(saleReturn.saleId);
  const [row] = await rowsOf([saleReturn]);
  const amount = row!.unspent;
  if (!(amount > 0)) throw new ConflictError("Nothing of this exchange credit is left to settle");

  let customerId: string | null = null;
  let drawerId: string | null = null;
  if (input.kind === "store_credit") {
    if (!row!.customer) throw new ValidationError("A walk-in's exchange credit is paid out in cash");
    const customer = await findCustomerForSale(row!.customer.id);
    if (!customer?.isActive) {
      throw new ValidationError("This customer is archived. Restore them to give them store credit, or pay the credit out in cash.");
    }
    customerId = customer.id;
  } else {
    const drawer = input.registerSessionId
      ? await loadSession({ sessionId: input.registerSessionId }, actor.scope).catch(() => null)
      : null;
    if (!drawer || drawer.status !== "open") throw new ValidationError({ registerSessionId: ["Choose an open drawer"] });
    if (String(drawer.locationId) !== String(saleReturn.locationId)) {
      throw new ValidationError({ registerSessionId: ["The cash goes out of a drawer at the return's branch"] });
    }
    drawerId = String(drawer._id);
  }

  const settlementId = newId();
  const requestId = `exchange-${settlementId}`;
  const at = new Date();
  const byName = actor.user.name || actor.user.email || "";
  await withTransaction("sale-return.exchange-settlement", async (tx) => {
    const settlement: ExchangeSettlementRecord = {
      _id: settlementId,
      kind: input.kind,
      amount,
      at,
      by: actor.user.id,
      byName,
      requestId,
    };
    // Claimed against what was read: an exchange sale or another settlement meanwhile matches nothing.
    const unchanged: SQL[] = [
      eq(saleReturns._id, saleReturn._id),
      saleReturn.exchangeSaleId ? eq(saleReturns.exchangeSaleId, saleReturn.exchangeSaleId) : isNull(saleReturns.exchangeSaleId),
      saleReturn.exchangeSettled
        ? eq(saleReturns.exchangeSettled, saleReturn.exchangeSettled)
        : or(isNull(saleReturns.exchangeSettled), lte(saleReturns.exchangeSettled, 0))!,
    ];
    const claimed = await tx
      .update(saleReturns)
      // Added in numeric, exactly: a float `$inc` once left 10.100000000000001 settled.
      .set({ exchangeSettled: sql`coalesce(${saleReturns.exchangeSettled}, 0) + ${amount}` })
      .where(and(...unchanged))
      .returning({ id: saleReturns._id });
    if (claimed.length !== 1) {
      throw new ConflictError("This exchange credit was spent or settled meanwhile. Reload and try again.");
    }
    if (customerId) {
      const lot = await issueStoreCredit({
        customerId,
        amount,
        currency: saleReturn.currency,
        source: "exchange_credit",
        returnId: saleReturn._id,
        locationId: saleReturn.locationId,
        note: `Exchange credit of ${saleReturn.number}`,
        actor: { id: actor.user.id, name: byName },
        idempotencyKey: requestId,
        tx,
        now: at,
      });
      settlement.storeCreditTransactionId = String(lot.id);
    } else {
      await addCashEvent({
        sessionId: drawerId,
        kind: "refund",
        amount,
        reason: saleReturn.number,
        operator: sessionOperator(actor.user),
        requestId,
        saleId: saleReturn.saleId,
        returnId: saleReturn._id,
        returnNumber: saleReturn.number,
        now: at,
        tx,
      });
      settlement.registerSessionId = drawerId!;
    }
    await appendExchangeSettlement(tx, saleReturn._id, settlement);
  });

  await postSaleReturnSafely(saleReturn._id);
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "saleReturn",
    resourceId: String(saleReturn._id),
    resourceName: saleReturn.number,
    changes: {
      summary: `Exchange credit of ${saleReturn.number}: ${amount} ${input.kind === "cash" ? "paid out in cash" : "turned into store credit"}`,
    },
  });
  return { ...row!, settled: quantizeToCurrency(row!.settled + amount, row!.currency), unspent: 0 };
}
