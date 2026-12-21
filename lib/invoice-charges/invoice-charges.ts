import { and, asc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { cutJobs, invoiceCharges, quotations, saleLines, sales, salesOrders, type InvoiceChargeDocKind } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { canAccessLocation, type LocationScope } from "@/lib/access/scope";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { resolveTimeZone } from "@/lib/dates/business-time";
import { isValidId, newId } from "@/lib/ids";
import { normalizeInventorySettings } from "@/lib/settings/sections/inventory";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { orderChargesBilled } from "./order-invoice-charges";
import { CHARGE_CODES, CHARGE_LABELS, chargeTaxOf, isChargeCode, MAX_DOC_CHARGES, plannedChargeProblems, saleChargeState, type ChargeCode, type ChargeState } from "./charge-rules";

/**
 * BT Lane H Hardware (D-776; 00-shared-foundations.md "Typed invoice charges", this lane's shared row): a document's typed
 * charges, a shared feature any shop may switch on (Settings → Inventory "Invoice charges"; hardware starts with it on;
 * wholesale uses it on its quotations and sales orders).
 *
 *   a till sale     the charge is the sale's own custom line (`charge: { code }` on the cart line), recorded here in the sale's
 *                   transaction (`recordSaleCharges`, called by the sale writer): its price, tax and rounding are the
 *                   sale's, it prints as a line, it is reversed by the line's return or the sale's void (worked out when
 *                   read). A product line may not carry a charge.
 *   a quotation,    the document's planned charges, typed here (`addPlannedCharge`): amount, tax at a rate, printed with
 *   a sales order   the document; voided while the document is open (`voidPlannedCharge`). The till adds them as lines when
 *                   it sells the document.
 *
 * Posting: a sale charge posts with the sale (income, as the custom line's), never as landed cost; a purchase's freight is
 * the goods receipt's landed cost and goes into stock cost (purchasing/landed-costs.ts). Reads always answer; a write while
 * the switch is off is 400 (a till's sale is recorded whatever the switch says: an offline replay must stand).
 */

export const CHARGES_OFF_MESSAGE = "Invoice charges are switched off in Settings → Inventory";

export interface InvoiceChargeView {
  id: string;
  docKind: InvoiceChargeDocKind;
  docId: string;
  saleLineId: string | null;
  code: ChargeCode;
  label: string;
  amount: number;
  taxRate: number | null;
  tax: number;
  total: number;
  cutJobId: string | null;
  state: ChargeState;
  /** A sale charge's share given back by returns (0 for a planned charge). */
  reversedTotal: number;
  note: string | null;
  createdAt: string;
}

export async function invoiceChargesOn(): Promise<boolean> {
  const settings = await getSettingsLean();
  return normalizeInventorySettings((settings as { inventory?: unknown }).inventory).invoiceCharges === true;
}

async function assertChargesOn(): Promise<void> {
  if (!(await invoiceChargesOn())) throw new ValidationError(CHARGES_OFF_MESSAGE);
}

const round2 = (value: number) => Math.round(value * 100) / 100;

/** The document the charge belongs to, at a branch the caller works at. */
async function docOf(docKind: InvoiceChargeDocKind, docId: string, scope: LocationScope, executor: Executor = db): Promise<{ id: string; status: string; locationId: string }> {
  if (!isValidId(docId)) throw new NotFoundError("Document not found");
  const id = docId.toLowerCase();
  const rows =
    docKind === "sale"
      ? await executor.select({ id: sales._id, status: sales.status, locationId: sales.locationId }).from(sales).where(eq(sales._id, id)).limit(1)
      : docKind === "quotation"
        ? await executor.select({ id: quotations._id, status: quotations.status, locationId: quotations.locationId }).from(quotations).where(eq(quotations._id, id)).limit(1)
        : await executor.select({ id: salesOrders._id, status: salesOrders.status, locationId: salesOrders.locationId }).from(salesOrders).where(eq(salesOrders._id, id)).limit(1);
  const row = rows[0];
  if (!row || !canAccessLocation(scope, String(row.locationId))) throw new NotFoundError("Document not found");
  return { id: String(row.id), status: String(row.status), locationId: String(row.locationId) };
}

/** A document's charges, with each sale charge's state from its line's returns and the sale's void. */
export async function listDocCharges(docKind: InvoiceChargeDocKind, docId: string, viewer: { scope: LocationScope }, executor: Executor = db): Promise<InvoiceChargeView[]> {
  const doc = await docOf(docKind, docId, viewer.scope, executor);
  const rows = await executor
    .select({
      charge: invoiceCharges,
      qty: saleLines.qty,
      returnedQty: saleLines.returnedQty,
      saleStatus: sales.status,
    })
    .from(invoiceCharges)
    .leftJoin(saleLines, eq(saleLines._id, invoiceCharges.saleLineId))
    .leftJoin(sales, and(eq(invoiceCharges.docKind, "sale"), eq(sales._id, invoiceCharges.docId)))
    .where(and(eq(invoiceCharges.docKind, docKind), eq(invoiceCharges.docId, doc.id)))
    .orderBy(asc(invoiceCharges.createdAt), asc(invoiceCharges._id));
  return rows.map(({ charge, qty, returnedQty, saleStatus }) => {
    const state =
      charge.docKind === "sale"
        ? saleChargeState({ status: charge.status, saleStatus: String(saleStatus ?? "completed"), qty: Number(qty ?? 1), returnedQty: Number(returnedQty ?? 0) })
        : charge.status === "void"
          ? "void"
          : "active";
    const share = charge.docKind === "sale" && Number(qty ?? 0) > 0 ? Math.min(Number(returnedQty ?? 0) / Number(qty), 1) : 0;
    const reversedTotal = state === "reversed" ? Number(charge.total) : round2(Number(charge.total) * share);
    return {
      id: String(charge._id),
      docKind: charge.docKind,
      docId: String(charge.docId),
      saleLineId: charge.saleLineId ? String(charge.saleLineId) : null,
      code: charge.code,
      label: charge.label,
      amount: Number(charge.amount),
      taxRate: charge.taxRate === null || charge.taxRate === undefined ? null : Number(charge.taxRate),
      tax: Number(charge.tax),
      total: Number(charge.total),
      cutJobId: charge.cutJobId ? String(charge.cutJobId) : null,
      state,
      reversedTotal,
      note: charge.note ?? null,
      createdAt: charge.createdAt.toISOString(),
    };
  });
}

export interface PlannedChargeInput {
  docKind: "quotation" | "sales_order";
  docId: string;
  code: ChargeCode;
  amount: number;
  taxRate?: number | null;
  label?: string | null;
  note?: string | null;
}

const OPEN_DOC_STATUSES: Record<"quotation" | "sales_order", readonly string[]> = {
  quotation: ["draft", "sent", "accepted"],
  sales_order: ["draft", "confirmed", "partly_delivered"],
};

/** Add a planned charge to a quotation or a sales order still open. */
export async function addPlannedCharge(input: PlannedChargeInput, actor: { userId: string; scope: LocationScope }): Promise<InvoiceChargeView[]> {
  await assertChargesOn();
  if (input.docKind !== "quotation" && input.docKind !== "sales_order") throw new ValidationError({ docKind: ["A quotation's or a sales order's"] });
  const problems = plannedChargeProblems(input);
  if (Object.keys(problems).length > 0) throw new ValidationError(problems);
  return withTransaction("invoiceCharges.add", async (tx: Tx) => {
    const doc = await docOf(input.docKind, input.docId, actor.scope, tx);
    if (!OPEN_DOC_STATUSES[input.docKind].includes(doc.status)) throw new ConflictError("The document is no longer open");
    // BT HF (D-761): the order's first invoice took its planned charges; one added after would never be billed.
    if (input.docKind === "sales_order" && (await orderChargesBilled(doc.id, null, tx))) throw new ConflictError("The order's invoice already took its charges");
    const [{ count } = { count: 0 }] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(invoiceCharges)
      .where(and(eq(invoiceCharges.docKind, input.docKind), eq(invoiceCharges.docId, doc.id), eq(invoiceCharges.status, "active")));
    if (Number(count) >= MAX_DOC_CHARGES) throw new ValidationError(`At most ${MAX_DOC_CHARGES} charges on a document`);
    const amount = round2(Number(input.amount));
    const taxRate = input.taxRate === undefined || input.taxRate === null ? null : Number(input.taxRate);
    const tax = chargeTaxOf(amount, taxRate);
    await tx.insert(invoiceCharges).values({
      _id: newId(),
      docKind: input.docKind,
      docId: doc.id,
      code: input.code,
      label: (input.label?.trim() || CHARGE_LABELS[input.code]).slice(0, 200),
      amount,
      taxRate,
      tax,
      total: round2(amount + tax),
      note: input.note?.trim().slice(0, 500) || null,
      createdBy: actor.userId,
    });
    return listDocCharges(input.docKind, doc.id, actor, tx);
  });
}

/** Void a planned charge (a sale's charge is reversed by returning its line instead). */
export async function voidPlannedCharge(chargeId: string, actor: { userId: string; scope: LocationScope }): Promise<InvoiceChargeView[]> {
  if (!isValidId(chargeId)) throw new NotFoundError("Charge not found");
  return withTransaction("invoiceCharges.void", async (tx: Tx) => {
    const [charge] = await tx.select().from(invoiceCharges).where(eq(invoiceCharges._id, chargeId.toLowerCase())).for("update").limit(1);
    if (!charge) throw new NotFoundError("Charge not found");
    if (charge.docKind === "sale") throw new ConflictError("A sale's charge is reversed by returning its line");
    const doc = await docOf(charge.docKind, String(charge.docId), actor.scope, tx);
    if (charge.status !== "void") {
      await tx.update(invoiceCharges).set({ status: "void", voidedAt: new Date(), voidedBy: actor.userId, updatedAt: new Date() }).where(eq(invoiceCharges._id, String(charge._id)));
    }
    return listDocCharges(charge.docKind, doc.id, actor, tx);
  });
}

/** A sale line as the sale writer stored it (the parts this ledger reads). */
export interface SaleChargeLine {
  cartLine: unknown;
  record: { _id: string; lineKind?: string; label?: string; name: string; amount: number; tax?: { rate: number; taxable: number; tax: number } | null };
}

/** The cart line's charge, if it names one (`charge: { code, cutJobId? }`). */
export function chargeOfCartLine(line: unknown): { code: ChargeCode; cutJobId: string | null } | null {
  const raw = (line as { charge?: unknown } | null)?.charge;
  if (raw === undefined || raw === null) return null;
  const code = (raw as { code?: unknown }).code;
  if (!isChargeCode(code)) throw new ValidationError({ charge: [`A charge is one of ${CHARGE_CODES.join(", ")}`] });
  const cutJobId = (raw as { cutJobId?: unknown }).cutJobId;
  return { code, cutJobId: typeof cutJobId === "string" && isValidId(cutJobId) ? cutJobId.toLowerCase() : null };
}

/**
 * In the sale's transaction: each custom line that names a charge is kept in the charge ledger with its code (its amount
 * before tax, its tax, its total as the sale worked them out). A cutting charge may name its cut job, which is then the
 * sale's. Recorded whatever the switch says (an offline replay must stand).
 */
export async function recordSaleCharges(tx: Tx, input: { saleId: string; userId?: string | null; lines: readonly SaleChargeLine[] }): Promise<number> {
  const rows: Array<typeof invoiceCharges.$inferInsert> = [];
  for (const { cartLine, record } of input.lines) {
    const charge = chargeOfCartLine(cartLine);
    if (!charge) continue;
    if (record.lineKind !== "custom") throw new ValidationError({ charge: ["A charge is a custom line of its own, not a product's"] });
    const amount = record.tax ? Number(record.tax.taxable) : Number(record.amount);
    const tax = record.tax ? Number(record.tax.tax) : 0;
    if (charge.cutJobId) {
      const [job] = await tx.select({ id: cutJobs._id, saleId: cutJobs.saleId }).from(cutJobs).where(eq(cutJobs._id, charge.cutJobId)).limit(1);
      if (!job) throw new ValidationError({ charge: ["The cut was not found"] });
      if (job.saleId && String(job.saleId) !== input.saleId) throw new ConflictError("The cut was charged on another sale");
      if (!job.saleId) await tx.update(cutJobs).set({ saleId: input.saleId, updatedAt: new Date() }).where(eq(cutJobs._id, String(job.id)));
    }
    rows.push({
      _id: newId(),
      docKind: "sale",
      docId: input.saleId,
      saleLineId: String(record._id),
      code: charge.code,
      label: String(record.label ?? record.name).slice(0, 200),
      amount: round2(amount),
      taxRate: record.tax ? Number(record.tax.rate) : null,
      tax: round2(tax),
      total: round2(amount + tax),
      cutJobId: charge.code === "cutting" ? charge.cutJobId : null,
      createdBy: input.userId ?? null,
    });
  }
  if (rows.length > 0) await tx.insert(invoiceCharges).values(rows);
  return rows.length;
}

export interface ChargeSummaryRow {
  code: ChargeCode;
  count: number;
  amount: number;
  tax: number;
  total: number;
  reversedTotal: number;
  net: number;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The sales' charges by code over business days `fromDay` to `toDay` (both in, the business's time zone). */
export async function chargeSummaryByDays(query: { fromDay: string; toDay: string }, viewer: { scope: LocationScope }): Promise<ChargeSummaryRow[]> {
  if (!DAY.test(query.fromDay) || !DAY.test(query.toDay) || query.toDay < query.fromDay) throw new ValidationError({ toDay: ["From a day to the same day or a later one"] });
  const timeZone = resolveTimeZone((await getSettingsLean()).general?.timezone);
  return chargeSummary(sql`(${sales.soldAt} at time zone ${timeZone})::date between ${query.fromDay}::date and ${query.toDay}::date`, viewer);
}

/** The sales' charges by code within `period` (a condition on the sale), net of returns and voids. */
export async function chargeSummary(period: SQL, viewer: { scope: LocationScope }): Promise<ChargeSummaryRow[]> {
  const where: SQL[] = [eq(invoiceCharges.docKind, "sale"), eq(invoiceCharges.status, "active"), period];
  if (viewer.scope.locationIds !== null) {
    if (viewer.scope.locationIds.length === 0) return [];
    where.push(inArray(sales.locationId, [...viewer.scope.locationIds]));
  }
  const rows = await db
    .select({ code: invoiceCharges.code, amount: invoiceCharges.amount, tax: invoiceCharges.tax, total: invoiceCharges.total, qty: saleLines.qty, returnedQty: saleLines.returnedQty, saleStatus: sales.status })
    .from(invoiceCharges)
    .innerJoin(sales, eq(sales._id, invoiceCharges.docId))
    .leftJoin(saleLines, eq(saleLines._id, invoiceCharges.saleLineId))
    .where(and(...where));
  const byCode = new Map<ChargeCode, ChargeSummaryRow>();
  for (const code of CHARGE_CODES) byCode.set(code, { code, count: 0, amount: 0, tax: 0, total: 0, reversedTotal: 0, net: 0 });
  for (const row of rows) {
    const entry = byCode.get(row.code)!;
    const share = row.saleStatus === "voided" ? 1 : Number(row.qty ?? 0) > 0 ? Math.min(Number(row.returnedQty ?? 0) / Number(row.qty), 1) : 0;
    entry.count += 1;
    entry.amount = round2(entry.amount + Number(row.amount));
    entry.tax = round2(entry.tax + Number(row.tax));
    entry.total = round2(entry.total + Number(row.total));
    entry.reversedTotal = round2(entry.reversedTotal + Number(row.total) * share);
    entry.net = round2(entry.total - entry.reversedTotal);
  }
  return [...byCode.values()];
}
