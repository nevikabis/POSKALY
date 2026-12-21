import "server-only";

// The return hooks (loyalty's reversal among them) register here, not through whichever route imports sale-read.
import "@/lib/sales/tender-modules";
import { and, eq, inArray, lte, sql } from "drizzle-orm";
import { postSaleReturnSafely } from "@/lib/accounting/post-events";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";
import { audit, type AuditContext } from "@/lib/audit";
import { adjustCustomerDue } from "@/lib/customers/customer-balances";
import { findCustomerForSale } from "@/lib/customers/customers";
import { newId } from "@/lib/ids";
import { applyStockMovements } from "@/lib/inventory/stock-ledger";
import { documentSerials, returnSerials } from "@/lib/inventory/serials";
import { QUANTITY_EPSILON, roundQuantity } from "@/lib/inventory/stock-math";
import type { StockLineInput } from "@/lib/inventory/stock-types";
import { quantizeToCurrency } from "@/lib/intl/money";
import { db } from "@/lib/pg/client";
import { kioskOrders, locations, registerSessions, saleCombos, saleLines, saleReturnLineBatches, saleReturnLines, saleReturns, sales } from "@/lib/pg/schema";
import { inStockTransaction } from "@/lib/pg/transaction";
import { assertOperatorAt, type PosOperator } from "@/lib/pos/operator";
import { returnApprovalNeeds } from "@/lib/access/role-limits";
import { approvalMetadata, approvalNote, requireManagerApproval, tillSeatAt, type ManagerApprovalInput } from "@/lib/pos/manager-approval";
import { normalizePosSettings } from "@/lib/settings/sections/pos";
import { stockLocationOf } from "@/lib/locations/stock-source";
import { addCashEvent, loadSession } from "@/lib/pos/register-session";
import { productTracksStock } from "@/lib/products/stock-policy";
import { comboReturnMoney, wholeCombosOf, type ComboPartLeft } from "@/lib/sales/combo-return";
import { loadAccessibleSale, saleViewerOfOperator } from "@/lib/sales/sale-access";
import { runReturnHooksAfterCommit, runReturnHooksInTransaction } from "@/lib/sales/sale-hooks";
import { releaseCouponUse } from "@/lib/marketing/coupons/coupons";
import {
  insertBalanceRefunds,
  insertSaleReturn,
  readSale,
  readSaleReturn,
  readSaleReturnByRequestId,
  setReturnRefund,
  type SaleBatchRecord,
  type SaleLineRecord,
  type SaleRecord,
  type SaleReturnLineRecord,
  type SaleReturnRecord,
  type SaleReturnRefundRecord,
} from "@/lib/sales/sale-record";
import {
  CLIENT_REQUEST_ID_PATTERN,
  isRefundMethod,
  isReturnCondition,
  type RefundMethod,
  type ReturnCondition,
} from "@/lib/sales/sale-types";
import { nextDocumentNumberFor } from "@/lib/settings/document-numbers";
import { normalizeTenderSettings } from "@/lib/settings/sections/tenders";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { storeCreditRefundProblem } from "@/lib/store-credit/refund-to-credit";
import { issueStoreCreditForReturn } from "@/lib/store-credit/till";
import { balanceRefundShares, planBalanceRefund, restoreBalancesForReturn } from "@/lib/loyalty/refund-to-balances";
import { noncashTradeInTenders } from "../trade-ins/trade-in-refunds";

/**
 * Returns against a sale (main-app F6's flow on the ERP's own service, not
 * the biz return core): the counter takes goods back against one of its
 * sales, puts the sellable units back on its shelf and gives the money back.
 *
 * - **Lines.** Each line names a sale line and a quantity up to what has not
 *   come back yet. Its refund is the line's net price × qty less the same
 *   share of the sale discount, plus the tax that was charged on it — the
 *   customer gets back exactly what they paid for those units.
 * - **Combos** (docs/COMBO_PLAN.md §4.6, D2) come back whole: all their parts,
 *   k combos' worth each, or none of them; each part has its own condition
 *   (P10). k combos refund their share of what is left on them, the last
 *   return all of it (lib/sales/combo-return.ts).
 * - **Credit first.** On a sale with a due, the refund first reduces the due
 *   (the customer owes less); only the rest is paid out.
 * - **The refund** goes out as cash (a `refund` event on the open register
 *   session, D-E13: online only), by card/bank/manual (recorded), as store
 *   credit (M3's `refundToStoreCredit`, L1's seam for the expiry), or as an
 *   `exchange` — nothing is paid out and the refund becomes a tender on the
 *   next sale (`createSale`: `tenders[].meta.exchangeReturnId`).
 * - **Stock** goes back through the ledger as `sale_return` at the sale
 *   line's cost snapshot; damaged units and untracked products stay off it.
 * - Idempotent on `requestId`; one transaction with the stock and the
 *   customer's balance. The return's row is written before what names it
 *   (the balances given back, the store credit, the drawer's refund event),
 *   so their keys to it hold.
 *
 * Accounting: `// accounting: sale_return` marks where G1 posts.
 */

export interface ReturnLineInput {
  saleLineId: string;
  qty?: number;
  /** A hotel correction may credit a money amount on a folio service line. */
  amount?: number;
  condition?: ReturnCondition;
  /** CRM 2 P35: the serial numbers of the units coming back, of a sale line that sold them. */
  serials?: string[];
}

export interface ReturnSaleInput {
  saleId: string;
  lines: ReturnLineInput[];
  reason: string;
  note?: string | null;
  refundMethod: RefundMethod;
  refundReference?: string | null;
  giftReceipt?: boolean;
  requestId: string;
  /** The till's open session, for a cash refund out of its drawer. */
  registerSessionId?: string | null;
  registerSessionKey?: string | null;
  channel: "pos" | "backoffice";
  /** Roles review 10: a colleague's PIN approving a return this seat may not take alone; the till only. */
  approval?: ManagerApprovalInput | null;
}

export interface ReturnSaleResult {
  saleReturn: SaleReturnRecord;
  sale: SaleRecord;
  replayed: boolean;
}

/** What one returned unit of a line is worth: its net amount and its tax, pro rata. */
export function returnLineMoney(
  line: Pick<SaleLineRecord, "qty" | "amount" | "saleDiscount"> & { tax: { taxable: number; tax: number } | null },
  qty: number,
  currency: string,
): { amount: number; tax: number } {
  // The line's taxable base when it carries tax: on a tax-inclusive sale `saleDiscount` still
  // includes tax while `amount` does not, so `amount - saleDiscount` refunded too little (G1 RV).
  const lineNet = line.tax ? line.tax.taxable : line.amount - (line.saleDiscount || 0);
  const perUnitNet = line.qty > 0 ? lineNet / line.qty : 0;
  const perUnitTax = line.qty > 0 && line.tax ? line.tax.tax / line.qty : 0;
  return {
    amount: quantizeToCurrency(Math.max(0, perUnitNet * qty), currency),
    tax: quantizeToCurrency(Math.max(0, perUnitTax * qty), currency),
  };
}

/** The line's net (its taxable base when it carries tax) and tax: what refunding all of it gives back. */
function lineMoney(line: Pick<SaleLineRecord, "amount" | "saleDiscount" | "tax">): { net: number; tax: number } {
  return { net: line.tax ? line.tax.taxable : line.amount - (line.saleDiscount || 0), tax: line.tax?.tax ?? 0 };
}

/** What earlier returns refunded of each of these sale lines (net and tax). */
async function refundedOf(saleLineIds: readonly string[]): Promise<Map<string, { amount: number; tax: number }>> {
  if (saleLineIds.length === 0) return new Map();
  const rows = await db
    .select({ saleLineId: saleReturnLines.saleLineId, amount: sql<string>`sum(${saleReturnLines.amount})`, tax: sql<string>`sum(${saleReturnLines.tax})` })
    .from(saleReturnLines)
    .where(inArray(saleReturnLines.saleLineId, [...saleLineIds]))
    .groupBy(saleReturnLines.saleLineId);
  return new Map(rows.map((row) => [String(row.saleLineId), { amount: Number(row.amount), tax: Number(row.tax) }]));
}

/** A combo's parts on its sale, with what is left to refund of each. */
async function remainingHotelCreditFor(sale: SaleRecord, serviceLines: SaleLineRecord[]) {
  const refunded = await refundedOf(serviceLines.map((line) => String(line._id)));
  return serviceLines.map((line) => {
    const current = lineMoney(line);
    const back = refunded.get(String(line._id));
    const tax = quantizeToCurrency(current.tax - (back?.tax ?? 0), sale.currency);
    const gross = quantizeToCurrency(current.net - (back?.amount ?? 0) + tax, sale.currency);
    return { line, tax, gross };
  }).filter(({ line, gross }) => gross > 0 && line.qty > line.returnedQty);
}

export async function remainingHotelCredit(sale: SaleRecord) {
  return remainingHotelCreditFor(sale, sale.lines.filter((line) => line.kind === "service" && line.sku === "HTL-FOLIO" && !line.comboId));
}

function comboPartsLeft(sale: SaleRecord, comboId: string, refunded: ReadonlyMap<string, { amount: number; tax: number }>): Array<{ line: SaleLineRecord; left: ComboPartLeft }> {
  return sale.lines
    .filter((line) => line.comboId && String(line.comboId) === comboId)
    .map((line) => {
      const money = lineMoney(line);
      const back = refunded.get(String(line._id));
      return { line, left: { saleLineId: String(line._id), net: money.net - (back?.amount ?? 0), tax: money.tax - (back?.tax ?? 0) } };
    });
}

/** The lines a sale still has to give back, as the return dialog offers them; a combo's parts come back with it (`returnableCombos`). */
export function returnableLines(sale: SaleRecord) {
  return sale.lines.filter((line) => !line.comboId).map((line) => ({
    saleLineId: String(line._id),
    productId: String(line.productId),
    variantId: line.variantId ? String(line.variantId) : null,
    name: line.name,
    sku: line.sku,
    image: line.image,
    unit: { symbol: line.unit.symbol, decimals: line.unit.decimals },
    qty: line.qty,
    returnedQty: line.returnedQty,
    returnable: roundQuantity(line.qty - line.returnedQty),
    unitRefund: returnLineMoney(line, 1, sale.currency),
    kind: line.kind,
    // Posmic CG-37 (D-490): sold in a pack: the dialog counts it back in packs (its units: packs × factor).
    ...(line.pack ? { pack: { name: line.pack.name, symbol: line.pack.symbol, factor: line.pack.factor } } : {}),
  }));
}

/**
 * The combos a sale still has to give back (D2: whole combos only): how many
 * are still out, what is left to refund on them (`comboRefundTotal` previews
 * a return of some of them), and their parts, each `qtyEach` a combo.
 */
export async function returnableCombos(sale: SaleRecord) {
  const combos = sale.combos ?? [];
  if (combos.length === 0) return [];
  const refunded = await refundedOf(sale.lines.filter((line) => line.comboId).map((line) => String(line._id)));
  return combos.map((combo) => {
    const parts = comboPartsLeft(sale, String(combo._id), refunded);
    const returnable = Math.max(0, combo.qty - combo.returnedQty);
    return {
      comboId: String(combo._id),
      productId: String(combo.productId),
      name: combo.name,
      sku: combo.sku,
      qty: combo.qty,
      returnedQty: combo.returnedQty,
      returnable,
      refundLeft: returnable > 0 ? quantizeToCurrency(parts.reduce((sum, part) => sum + Math.max(0, part.left.net) + Math.max(0, part.left.tax), 0), sale.currency) : 0,
      parts: parts.map(({ line }) => ({
        saleLineId: String(line._id),
        name: line.name,
        sku: line.sku,
        unit: { symbol: line.unit.symbol, decimals: line.unit.decimals },
        qtyEach: line.comboQtyEach ?? 0,
        kind: line.kind,
      })),
    };
  });
}

/** Trade-ins for walk-ins or archived customers stay available as exchange credit. */
export async function serialReturnOptions(sale: SaleRecord) {
  const ref = { type: "sale" as const, id: String(sale._id) };
  const [sold, available] = await Promise.all([
    documentSerials(db, ref),
    documentSerials(db, ref, undefined, true),
  ]);
  const forLine = (saleLineId: string) => ({
    trackSerials: sold.has(saleLineId),
    soldSerials: (available.get(saleLineId) ?? []).map((unit) => ({ serial: unit.serialDisplay ?? unit.serial, serial2: unit.serial2Display ?? unit.serial2 })),
  });
  return {
    lines: returnableLines(sale).map((line) => ({ ...line, ...forLine(line.saleLineId) })),
    combos: (await returnableCombos(sale)).map((combo) => ({
      ...combo, parts: combo.parts.map((part) => ({ ...part, ...forLine(part.saleLineId) })),
    })),
  };
}

export async function returnNeedsTradeInExchange(sale: SaleRecord): Promise<boolean> {
  if ((await noncashTradeInTenders(sale)).size === 0) return false;
  const customer = sale.customerId ? await findCustomerForSale(String(sale.customerId)) : null;
  return Boolean(storeCreditRefundProblem(customer));
}

/** What the sale's balance tenders can still take back (the dialog's preview of "balances first"). */
export async function balanceRefundableFor(sale: SaleRecord): Promise<Array<{ method: string; amount: number; tradeIn?: true }>> {
  const customer = sale.customerId ? await findCustomerForSale(String(sale.customerId)) : null;
  return (await balanceRefundShares(sale, { tradeInCredit: !storeCreditRefundProblem(customer) })).map(({ method, amount, tradeIn }) => ({ method, amount, tradeIn }));
}

/** The ways this sale's refund can go out, for the dialog. */
export async function refundMethodsFor(sale: SaleRecord, operator: PosOperator, channel: "pos" | "backoffice"): Promise<RefundMethod[]> {
  const settings = await getSettingsLean();
  const enabled = new Set(normalizeTenderSettings(settings.tenders).enabled);
  const methods: RefundMethod[] = [];
  const paidWith = new Set(sale.tenders.map((tender) => tender.method));
  if (channel === "pos" && enabled.has("cash")) methods.push("cash");
  if (paidWith.has("card") && enabled.has("card")) methods.push("card");
  if (paidWith.has("bank") && enabled.has("bank")) methods.push("bank");
  if (enabled.has("manual")) methods.push("manual");
  const customer = sale.customerId ? await findCustomerForSale(String(sale.customerId)) : null;
  if (storeCreditRefundProblem(customer) && (await noncashTradeInTenders(sale)).size > 0) return ["exchange"];
  if (!storeCreditRefundProblem(customer)) methods.push("store_credit");
  if (channel === "pos") methods.push("exchange");
  return methods;
}

export async function returnSale(input: ReturnSaleInput, actor: { operator: PosOperator; audit: AuditContext }, options: { now?: Date; hotelCorrection?: boolean } = {}): Promise<ReturnSaleResult> {
  const { operator } = actor;
  const now = options.now ?? new Date();
  const hotelCorrection = options.hotelCorrection === true && hasPermission(operator.permissions, "hotel.bill_corrections");
  const requestId = String(input.requestId ?? "").trim();
  if (!CLIENT_REQUEST_ID_PATTERN.test(requestId)) throw new ValidationError("The request key is missing or malformed");

  const viewer = saleViewerOfOperator(operator);
  const existing = await readSaleReturnByRequestId(requestId);
  if (existing) {
    const sale = await loadAccessibleSale(String(existing.saleId), viewer.scope);
    return { saleReturn: existing, sale, replayed: true };
  }

  // At the till the right is read once the sale's register is known (G6: its branch's till role), below.
  if (input.channel !== "pos" && !hotelCorrection && !hasPermission(operator.permissions, "sales.edit")) throw new AuthorizationError("You cannot take a return");
  if (!input.lines?.length) throw new ValidationError("Choose what is coming back");
  if (new Set(input.lines.map((line) => line.saleLineId)).size !== input.lines.length) throw new ValidationError("Choose each line once");
  const reason = String(input.reason ?? "").trim().slice(0, 200);
  if (!reason) throw new ValidationError("Choose a reason for the return");
  if (!isRefundMethod(input.refundMethod)) throw new ValidationError("Choose how the money goes back");
  if (input.giftReceipt && input.refundMethod !== "exchange") throw new ValidationError("A gift receipt is eligible for an exchange");

  const sale = await loadAccessibleSale(input.saleId, viewer.scope);
  if (sale.status === "voided") throw new ConflictError("This sale was voided");
  if (input.channel === "pos") {
    // G6: `pos.return` as the sale's branch's till role has it (the main role's for a sale with no
    // register), asked for with the refund limit once the refund is known (roles review 10/11).
    if (sale.registerId) assertOperatorAt(operator, { locationId: String(sale.locationId), registerId: String(sale.registerId) });
  }
  const [branch] = await db
    .select({ acceptsReturns: locations.acceptsReturns, isActive: locations.isActive })
    .from(locations)
    .where(eq(locations._id, sale.locationId))
    .limit(1);
  if (!branch || branch.isActive === false) throw new NotFoundError("Branch");
  if (input.channel === "pos" && branch.acceptsReturns === false) throw new ValidationError("This branch does not take returns at the POS");
  const methods = await refundMethodsFor(sale, operator, input.channel);
  if (!methods.includes(input.refundMethod)) {
    throw new ValidationError(
      input.refundMethod === "store_credit"
        ? "Store credit needs the sale's customer"
        : "This sale cannot be refunded that way",
    );
  }
  const currency = sale.currency;
  const customer = sale.customerId ? await findCustomerForSale(String(sale.customerId)) : null;

  // The lines coming back, priced from the sale.
  const byId = new Map(sale.lines.map((line) => [String(line._id), line]));
  // D2: a combo comes back whole — every part, k combos' worth of each — or not at all; k combos
  // refund their share of what is left on them, the last return all of it.
  const combos = new Map((sale.combos ?? []).map((combo) => [String(combo._id), combo]));
  const chosen = new Map(input.lines.map((entry) => [String(entry.saleLineId), entry]));
  for (const entry of input.lines) {
    const line = byId.get(String(entry.saleLineId));
    if (line?.comboId && !combos.has(String(line.comboId))) throw new ValidationError(`${line.name}: a combo can only come back whole`);
  }
  const comboTakes = new Map<string, number>();
  for (const [comboId, combo] of combos) {
    const parts = sale.lines.filter((line) => line.comboId && String(line.comboId) === comboId);
    const entries = parts.map((part) => chosen.get(String(part._id)));
    if (entries.every((entry) => !entry)) continue;
    const counts = entries.map((entry, index) => (entry ? wholeCombosOf(Number(entry.qty), parts[index]!.comboQtyEach ?? 0) : null));
    const take = counts[0] ?? null;
    if (take === null || counts.some((count) => count !== take)) throw new ValidationError(`${combo.name}: a combo can only come back whole, with all its items`);
    const left = combo.qty - combo.returnedQty;
    if (take > left) throw new ValidationError(`${combo.name}: only ${left} can still come back`);
    comboTakes.set(comboId, take);
  }
  const comboMoney = new Map<string, { amount: number; tax: number }>();
  if (comboTakes.size > 0) {
    const refunded = await refundedOf(sale.lines.filter((line) => line.comboId && comboTakes.has(String(line.comboId))).map((line) => String(line._id)));
    for (const [comboId, take] of comboTakes) {
      const combo = combos.get(comboId)!;
      const parts = comboPartsLeft(sale, comboId, refunded).map((part) => part.left);
      for (const money of comboReturnMoney(parts, take, combo.qty - combo.returnedQty, currency)) comboMoney.set(money.saleLineId, money);
    }
  }
  const creditAmounts = new Map((hotelCorrection && input.lines.some((entry) => entry.amount !== undefined) ? await remainingHotelCredit(sale) : []).map((entry) => [String(entry.line._id), entry]));
  const lines: SaleReturnLineRecord[] = input.lines.map((entry) => {
    const line = byId.get(String(entry.saleLineId));
    if (!line) throw new ValidationError("A chosen line is not on this sale");
    const credit = entry.amount === undefined ? undefined : creditAmounts.get(String(entry.saleLineId));
    const amount = entry.amount === undefined ? null : quantizeToCurrency(entry.amount, currency);
    if (amount !== null && (!credit || !(amount > 0) || amount > credit.gross)) throw new ValidationError("Choose an amount still available on the hotel bill line");
    const left = roundQuantity(line.qty - line.returnedQty);
    const qty = credit && amount !== null ? (amount === credit.gross ? left : Math.max(0.000001, roundQuantity(left * amount / credit.gross))) : Number(entry.qty);
    const scale = 10 ** line.unit.decimals;
    if (!Number.isFinite(qty) || qty <= 0 || (!credit && Math.abs(qty * scale - Math.round(qty * scale)) > 1e-9)) {
      throw new ValidationError(`${line.name}: enter a quantity in ${line.unit.symbol}`);
    }
    if (qty > left + 1e-9) throw new ValidationError(`${line.name}: only ${left} ${line.unit.symbol} can still come back`);
    const condition: ReturnCondition = isReturnCondition(entry.condition) ? entry.condition : "sellable";
    const creditedTax = credit && amount !== null ? Math.min(credit.tax, quantizeToCurrency(credit.tax * amount / credit.gross, currency)) : 0;
    const money = amount !== null ? { amount: quantizeToCurrency(amount - creditedTax, currency), tax: creditedTax } : comboMoney.get(String(line._id)) ?? returnLineMoney(line, qty, currency);
    return {
      _id: newId(),
      saleLineId: line._id,
      productId: line.productId,
      variantId: line.variantId,
      kind: line.kind,
      name: line.name,
      ...(line.sku ? { sku: line.sku } : {}),
      qty,
      unitPrice: line.unitPrice,
      ...(line.unitCost !== undefined ? { unitCost: line.unitCost } : {}),
      amount: money.amount,
      tax: money.tax,
      condition,
      restocked: condition === "sellable" && productTracksStock({ kind: line.kind }),
    };
  });
  const subtotal = quantizeToCurrency(lines.reduce((sum, line) => sum + line.amount, 0), currency);
  const tax = quantizeToCurrency(lines.reduce((sum, line) => sum + line.tax, 0), currency);
  const total = quantizeToCurrency(subtotal + tax, currency);
  const room = quantizeToCurrency(sale.total - sale.returnedTotal, currency);
  if (total > room + 0.000001) throw new ValidationError(`At most ${room} ${currency} can still be refunded on ${sale.number}`);
  // Roles review 10/11: the right to take it back at the till, and what one return may give back under the
  // role's limit (its till role's at this branch). Past either, a colleague approves at the till with their
  // PIN; the back office keeps its own key (`sales.edit`, above) and the limit alone, with nobody to approve.
  const pos = normalizePosSettings((await getSettingsLean()).pos);
  const seat = await tillSeatAt(operator, String(sale.locationId), pos);
  const approval = await requireManagerApproval({
    needs: returnApprovalNeeds(input.channel === "pos" && !hotelCorrection ? seat : { ...seat, permissions: [...seat.permissions, "pos.return"] }, { total, currency }),
    approval: input.approval,
    operator,
    place: { locationId: String(sale.locationId), registerId: sale.registerId ? String(sale.registerId) : null },
    canApprove: input.channel === "pos",
    defaults: pos,
    now,
  });
  // Credit first: what the customer still owes on this sale comes off before any money goes out.
  const dueReduced = quantizeToCurrency(Math.min(sale.due, total), currency);
  const afterDue = quantizeToCurrency(total - dueReduced, currency);
  // Balances next (L1, owner 2026-10-12): what the sale took from store credit, a gift card or
  // points goes back there before any money goes out; points and card value never leave as cash
  // (R5: not even off a card that has expired since — it gets more days; only a void card's share does).
  const tradeInCredit = !input.giftReceipt && !storeCreditRefundProblem(customer);
  const balancePlan = await planBalanceRefund(sale, afterDue, { tradeInCredit });
  const toBalances = quantizeToCurrency(balancePlan.reduce((sum, share) => sum + share.amount, 0), currency);
  const paidOut = quantizeToCurrency(afterDue - toBalances, currency);

  let sessionId: string | null = null;
  let refundRegisterId: string | null = null;
  const cashRefund = input.refundMethod === "cash";
  const terminalRefund = input.channel === "pos" && (input.refundMethod === "card" || input.refundMethod === "bank") && (input.registerSessionId || input.registerSessionKey);
  if (paidOut > 0 && (cashRefund || terminalRefund)) {
    if (input.channel !== "pos") throw new ValidationError("Cash refunds are made at the POS");
    const open = await loadSession({ sessionId: input.registerSessionId, sessionKey: input.registerSessionKey }, viewer.scope);
    if (open.status !== "open") throw new ConflictError("Open the register before recording the refund at it");
    if (cashRefund && !hotelCorrection && sale.registerId && String(open.registerId) !== String(sale.registerId)) {
      throw new ValidationError("Cash goes back out of this register's drawer: open its session first");
    }
    // A back-office invoice has no register: its cash still leaves a drawer at its own branch,
    // whose books the return posts to (as a balance does, lib/sales/collect-balance.ts).
    if (String(open.locationId) !== String(sale.locationId)) {
      throw new ValidationError(cashRefund ? "Cash goes back out of a drawer at the sale's branch: open one there first" : "Choose a register session at the sale's branch");
    }
    sessionId = open._id;
    refundRegisterId = open.registerId;
  }
  if (input.refundMethod === "store_credit") {
    const problem = storeCreditRefundProblem(customer);
    if (problem) throw new ValidationError(problem);
  }

  const number = await nextDocumentNumberFor("return", { seedFrom: { column: saleReturns.number }, locationId: String(sale.locationId) });
  const returnId = newId();
  const stockKey = `return:${requestId}`;
  let afterCommit: (() => Promise<void>) | null = null;

  const written = await inStockTransaction("sale.return", async (tx) => {
    afterCommit = null;
    // Kiosk order before sale locks the pre-handover return guard to the
    // status that applies to this very refund. Once handed over, ordinary
    // return rules continue unchanged.
    if (sale.kioskOrderId) {
      const [kioskOrder] = await tx.select().from(kioskOrders).where(eq(kioskOrders._id, sale.kioskOrderId)).for("update").limit(1);
      if (kioskOrder && ["paid", "ready"].includes(kioskOrder.status)) {
        throw new ConflictError("Hand over this kiosk order before taking a return");
      }
    }
    // The lines start from the input each run: a retried run must not see the batches the last one chose.
    const back: SaleReturnLineRecord[] = lines.map((line) => ({ ...line }));
    // The sale's lines move first: a concurrent return of the same units loses here.
    for (const line of back) {
      const sold = byId.get(String(line.saleLineId))!;
      const claimed = await tx
        .update(saleLines)
        .set({ returnedQty: sql`${saleLines.returnedQty} + ${line.qty}` })
        .where(
          and(
            eq(saleLines._id, line.saleLineId),
            eq(saleLines.saleId, sale._id),
            ...(creditAmounts.has(String(line.saleLineId)) ? [eq(saleLines.returnedQty, sold.returnedQty)] : []),
            // Compared at the quantity scale with room for residue: the last 0.3 kg of a 0.6 kg line must still fit.
            lte(saleLines.returnedQty, roundQuantity(sold.qty - line.qty) + QUANTITY_EPSILON),
            sql`exists (select 1 from ${sales} where ${sales._id} = ${sale._id} and ${sales.status} <> 'voided')`,
          ),
        )
        .returning({ id: saleLines._id });
      if (claimed.length !== 1) throw new ConflictError(`${line.name}: those units were returned a moment ago`);
    }
    // A combo's count moves only from what was read: its money was worked out from the returns before this one.
    for (const [comboId, take] of comboTakes) {
      const combo = combos.get(comboId)!;
      const claimed = await tx
        .update(saleCombos)
        .set({ returnedQty: sql`${saleCombos.returnedQty} + ${take}` })
        .where(and(eq(saleCombos._id, comboId), eq(saleCombos.saleId, sale._id), eq(saleCombos.returnedQty, combo.returnedQty)))
        .returning({ id: saleCombos._id });
      if (claimed.length !== 1) throw new ConflictError(`${combo.name}: those combos were returned a moment ago`);
    }
    const allBack = sale.lines.every((line) => {
      const entry = back.find((item) => String(item.saleLineId) === String(line._id));
      return roundQuantity(line.returnedQty + (entry?.qty ?? 0)) >= line.qty - QUANTITY_EPSILON;
    });
    // The due was read before this transaction: a receipt (G2) that paid it since must not be
    // taken off twice, so the due comes off only if it is still what was read.
    const settled = await tx
      .update(sales)
      .set({
        returnedTotal: sql`${sales.returnedTotal} + ${total}`,
        ...(dueReduced > 0 ? { due: sql`${sales.due} - ${dueReduced}` } : {}),
        status: allBack ? "returned" : "partially_returned",
        ...(dueReduced > 0 && dueReduced >= sale.due ? { dueKind: null, paymentStatus: "paid" as const } : {}),
      })
      .where(and(eq(sales._id, sale._id), ...(hotelCorrection ? [eq(sales.returnedTotal, sale.returnedTotal)] : []), ...(dueReduced > 0 ? [eq(sales.due, sale.due)] : [])))
      .returning({ id: sales._id });
    if (settled.length !== 1) throw new ConflictError(`${sale.number} was paid meanwhile. Look the sale up again.`);
    if (tradeInCredit && (await noncashTradeInTenders(sale, tx)).size > 0) {
      const currentPlan = await planBalanceRefund(sale, afterDue, { tx, tradeInCredit });
      if (JSON.stringify(currentPlan) !== JSON.stringify(balancePlan)) {
        throw new ConflictError("The sale's refund split changed. Look the sale up again.");
      }
    }
    // CRM §4.10: the last units back give a coupon's use back; a part return keeps it (the money is pro rata as ever).
    if (allBack) await releaseCouponUse(tx, String(sale._id), "return", now);
    if (dueReduced > 0 && sale.customerId) await adjustCustomerDue(sale.customerId, -dueReduced, { tx, currency });

    // G11: restocked units go back into the batches the sale line took them from, less earlier returns.
    if (back.some((line) => line.restocked && (byId.get(String(line.saleLineId))?.batches?.length ?? 0) > 0)) {
      const earlier = await tx
        .select({ saleLineId: saleReturnLines.saleLineId, number: saleReturnLineBatches.number, qty: saleReturnLineBatches.qty })
        .from(saleReturnLineBatches)
        .innerJoin(saleReturnLines, eq(saleReturnLines._id, saleReturnLineBatches.returnLineId))
        .where(inArray(saleReturnLines.returnId, tx.select({ id: saleReturns._id }).from(saleReturns).where(eq(saleReturns.saleId, sale._id))));
      const already = new Map<string, number>();
      for (const row of earlier) already.set(`${row.saleLineId}|${row.number}`, (already.get(`${row.saleLineId}|${row.number}`) ?? 0) + row.qty);
      for (const line of back) {
        const sold = line.restocked ? byId.get(String(line.saleLineId))?.batches : undefined;
        if (!sold || sold.length === 0) continue;
        let need = line.qty;
        const portions: SaleBatchRecord[] = [];
        for (const portion of [...sold].reverse()) {
          if (need <= 0) break;
          const key = `${line.saleLineId}|${portion.number}`;
          const left = roundQuantity(portion.qty - (already.get(key) ?? 0));
          const qty = roundQuantity(Math.min(left, need));
          if (qty <= 0) continue;
          portions.push({ number: portion.number, expiry: portion.expiry, qty });
          already.set(key, (already.get(key) ?? 0) + qty);
          need = roundQuantity(need - qty);
        }
        if (portions.length > 0) line.batches = portions;
      }
    }

    // Kiosk mode: restocked onto the shelves the sale took them from.
    const stockAt = await stockLocationOf(String(sale.locationId), tx);
    const stockLines: StockLineInput[] = back
      .filter((line) => line.restocked)
      .map((line) => ({
        productId: String(line.productId),
        variantId: line.variantId ? String(line.variantId) : null,
        locationId: stockAt,
        qty: line.qty,
        kind: "sale_return",
        ...(line.unitCost !== undefined ? { unitCost: line.unitCost } : {}),
        ref: String(line._id),
        source: { kind: "sale_return", id: String(returnId), number },
        reason,
        ...(line.batches ? { batches: line.batches } : {}),
      }));
    if (stockLines.length > 0) {
      const ledger = await applyStockMovements(stockLines, {
        key: stockKey,
        actor: { userId: operator.id, name: operator.name },
        channel: input.channel,
        tx,
      });
      afterCommit = ledger.afterCommit;
    }
    // CRM 2 P35: the units with serial numbers come back: on the shelf when restocked, written off when not.
    await returnSerials(tx, {
      saleId: String(sale._id),
      returnId: String(returnId),
      locationId: stockAt,
      userId: operator.id,
      lines: back.map((line) => ({
        saleLineId: String(line.saleLineId),
        refLineId: String(line._id),
        productId: String(line.productId),
        qty: line.qty,
        restocked: line.restocked === true,
        serials: input.lines.filter((entry) => String(entry.saleLineId) === String(line.saleLineId)).flatMap((entry) => entry.serials ?? []),
      })),
    });

    const refund: SaleReturnRefundRecord = {
      method: input.refundMethod,
      amount: paidOut,
      ...(input.refundReference?.trim() ? { reference: input.refundReference.trim().slice(0, 120) } : {}),
    };
    if (sessionId && !cashRefund) {
      const [open] = await tx.update(registerSessions).set({ updatedAt: new Date() })
        .where(and(eq(registerSessions._id, sessionId), eq(registerSessions.status, "open"))).returning({ id: registerSessions._id });
      if (!open) throw new ConflictError("Open the register before recording the refund at it");
    }
    await insertSaleReturn(tx, {
      _id: returnId,
      number,
      saleId: sale._id,
      saleNumber: sale.number,
      locationId: sale.locationId,
      registerId: input.channel === "pos" ? refundRegisterId ?? sale.registerId : null,
      registerSessionId: sessionId,
      cashierId: operator.id,
      salespersonId: sale.salespersonId ?? null,
      customerId: sale.customerId,
      currency,
      lines: back,
      reason,
      ...(input.note?.trim() ? { note: input.note.trim().slice(0, 1000) } : {}),
      subtotal,
      tax,
      total,
      refund,
      ...(approval ? { approval } : {}),
      exchangeSaleId: null,
      requestId,
      ...(stockLines.length > 0 ? { stockKey } : {}),
      returnedAt: now,
    });

    const balances = balancePlan.length
      ? await restoreBalancesForReturn({ sale, saleReturn: { _id: returnId, number }, plan: balancePlan, tx, actor: { id: operator.id, name: operator.name }, now })
      : [];
    const restored = quantizeToCurrency(balances.reduce((sum, entry) => sum + entry.amount, 0), currency);
    if (Math.abs(restored - toBalances) > 0.000001) throw new ConflictError("The sale changed while this return was being taken: look it up again");
    await insertBalanceRefunds(tx, returnId, balances);
    if (input.refundMethod === "store_credit" && paidOut > 0 && customer) {
      const lot = await issueStoreCreditForReturn({
        customerId: customer.id,
        amount: paidOut,
        saleId: sale._id,
        returnId,
        locationId: sale.locationId,
        reason: `Return ${number} of ${sale.number}`,
        actor: { id: operator.id, name: operator.name },
        idempotencyKey: `return:${requestId}:store-credit`,
        currency,
        tx,
        now,
      });
      await setReturnRefund(tx, returnId, { requestId: `return:${requestId}:store-credit`, storeCreditTransactionId: String(lot.id) });
    }
    if (input.refundMethod === "cash" && paidOut > 0 && sessionId) {
      const eventKey = `refund-${requestId}`.slice(0, 64);
      await addCashEvent({
        sessionId,
        kind: "refund",
        amount: paidOut,
        reason: number,
        operator,
        requestId: eventKey,
        saleId: sale._id,
        returnId,
        returnNumber: number,
        now,
        tx,
      });
      await setReturnRefund(tx, returnId, { requestId: eventKey });
    }

    const doc = (await readSaleReturn(returnId, tx))!;
    const updatedSale = (await readSale(sale._id, tx))!;
    await runReturnHooksInTransaction({ sale: updatedSale, saleReturn: doc, operator, tx, now, input });
    return { saleReturn: doc, sale: updatedSale };
  });

  // accounting: sale_return (lines at unitPrice/unitCost, tax; refund.method/amount; refund.balances each to its liability — L1's markers; dueReduced = total − refund.amount − Σ refund.balances)
  if (afterCommit) await (afterCommit as () => Promise<void>)();
  await runReturnHooksAfterCommit({ sale: written.sale, saleReturn: written.saleReturn, operator, now });
  await postSaleReturnSafely(written.saleReturn._id);
  await audit(actor.audit, {
    action: "REFUND",
    resource: "saleReturn",
    resourceId: String(written.saleReturn._id),
    resourceName: written.saleReturn.number,
    changes: {
      summary: `Return ${number} of ${sale.number}: ${total} ${currency} (${paidOut} ${currency} by ${input.refundMethod}${dueReduced > 0 ? `, ${dueReduced} ${currency} off the account` : ""}${toBalances > 0 ? `, ${toBalances} ${currency} back to ${balancePlan.map((share) => share.method).join("/")}` : ""})${approvalNote(approval)}`,
    },
    metadata: { saleId: String(sale._id), lines: lines.map((line) => ({ name: line.name, qty: line.qty, condition: line.condition })), refund: written.saleReturn.refund, ...approvalMetadata(approval) },
  });
  return { saleReturn: written.saleReturn, sale: written.sale, replayed: false };
}
