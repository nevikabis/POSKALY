import { and, desc, eq } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { hotelBillCorrections, hotelFolioLines, hotelFolios, type HotelBillCorrectionKind, type HotelFolioRow } from "@/lib/pg/schema";
import type { TenderKind } from "@/lib/settings/sections/tenders";
import { canAccessLocation } from "../../access/scope";
import { hasPermission } from "../../access/permissions";
import { AuthorizationError, ConflictError, NotFoundError, uniqueViolationConstraint, ValidationError } from "../../api/errors";
import { audit } from "../../audit";
import { createSale } from "../../sales/create-sale";
import { remainingHotelCredit, returnSale } from "../../sales/return-sale";
import { readSale } from "../../sales/sale-record";
import { quantizeToCurrency } from "../../intl/money";
import { CLIENT_REQUEST_ID_PATTERN, isRefundMethod, type RefundMethod } from "../../sales/sale-types";
import { actorIdOf, FRONT_DESK_KEYS, requireDesk, type HotelActor } from "../front-desk/front-desk-access";
import { clean, idOrNotFound, isId, moneyOk, round4, type HotelViewer } from "../hotel-access";
import { isDeskTender } from "../money/hotel-money-postings";
import { readHotelBilling, taxGroupOfKind } from "./billing-settings";
import { DESK_CHARGE_KINDS, type DeskChargeKind } from "./folio-charges";
import { quoteCustomLines } from "./folio-bill";
import { folioSaleLines } from "./folio-product";
import { HOTEL_FOLIO_SOURCE } from "./room-charge-tender";

/**
 * HC lane B (D-811, HC-34, Q14): a guest's bill corrected after it was made. The folio is never opened again; each
 * correction is a document of the sale path, linked to the bill, with `hotel.bill_corrections`, a reason and the Activity log:
 *
 * - **A credit note** for a line charged wrongly or too much: a return of the sale that billed it (the sale path's
 *   `returnSale`, back office): the folio's final sale (a hotel charge, a custom line returned by amount, tax kept in the
 *   sale's split), or the POS sale charged to the room (`room_charge` lines' `source_sale_id`: its own lines, by quantity
 *   or amount). The return reverses the revenue and the tax once, gives the money back by the method chosen (cash out of the
 *   drawer named, as any return), and moves stock back where its lines held stock.
 * - **A supplemental invoice** for a charge found later (a minibar missed at check-out): a new sale of its own (its number,
 *   tax by the folio tax map, journal) to the folio's payer, linked to the final bill in its note and here, paid now by the
 *   desk's tenders (cash into the drawer named) or put on the payer's account.
 *
 * Each correction is kept in `hotel_bill_corrections` (the folio's summary shows them) once per request key: a retry answers
 * the correction made.
 */

export const BILL_CORRECTIONS_KEY = "hotel.bill_corrections";

export interface BillCorrectionView {
  id: string;
  kind: HotelBillCorrectionKind;
  folioId: string;
  originalSaleId: string;
  originalSaleNumber: string | null;
  documentId: string;
  documentNumber: string | null;
  amount: number;
  reason: string;
  createdAt: string;
}

const viewOf = (row: typeof hotelBillCorrections.$inferSelect): BillCorrectionView => ({
  id: row._id,
  kind: row.kind,
  folioId: row.folioId,
  originalSaleId: row.originalSaleId,
  originalSaleNumber: row.originalSaleNumber ?? null,
  documentId: row.documentId,
  documentNumber: row.documentNumber ?? null,
  amount: row.amount,
  reason: row.reason,
  createdAt: row.createdAt.toISOString(),
});

/** A folio's corrections, newest first (whoever reads the folio). */
export async function folioCorrections(folioId: string): Promise<BillCorrectionView[]> {
  if (!isId(folioId)) return [];
  const rows = await db.select().from(hotelBillCorrections).where(eq(hotelBillCorrections.folioId, folioId.toLowerCase())).orderBy(desc(hotelBillCorrections.createdAt));
  return rows.map(viewOf);
}

function requireCorrections(viewer: HotelViewer): void {
  requireDesk(viewer, FRONT_DESK_KEYS.folio);
  if (!hasPermission([...viewer.permissions], BILL_CORRECTIONS_KEY)) throw new AuthorizationError("Correcting a bill after it is made needs the right to correct guests' bills");
}

async function billedFolio(folioId: string, viewer: HotelViewer): Promise<HotelFolioRow> {
  const id = idOrNotFound(folioId, "Folio not found");
  const [folio] = await db.select().from(hotelFolios).where(eq(hotelFolios._id, id)).limit(1);
  if (!folio || !canAccessLocation(viewer.scope, folio.locationId)) throw new NotFoundError("Folio not found");
  if (folio.status === "open" || !folio.finalSaleId) throw new ConflictError(`Folio ${folio.number} is not billed yet: take the line off or post the charge on the folio itself`);
  return folio;
}

async function correctionByKey(key: string): Promise<BillCorrectionView | null> {
  const [row] = await db.select().from(hotelBillCorrections).where(eq(hotelBillCorrections.requestKey, key)).limit(1);
  return row ? viewOf(row) : null;
}

async function recordCorrection(values: typeof hotelBillCorrections.$inferInsert, actor: HotelActor): Promise<BillCorrectionView> {
  try {
    const [row] = await db.insert(hotelBillCorrections).values(values).returning();
    await audit(actor.audit, {
      action: "CREATE",
      resource: "hotelBillCorrection",
      resourceId: row!._id,
      resourceName: values.documentNumber ?? values.kind,
      metadata: { kind: values.kind, folioId: values.folioId, originalSale: values.originalSaleNumber ?? values.originalSaleId, document: values.documentNumber ?? values.documentId, amount: values.amount, reason: values.reason },
    });
    return viewOf(row!);
  } catch (error) {
    if (uniqueViolationConstraint(error) === "hotel_bill_corrections_request_key") {
      const made = await correctionByKey(values.requestKey);
      if (made) return made;
    }
    throw error;
  }
}

const keyProblem = (key: unknown): string | null => (typeof key === "string" && CLIENT_REQUEST_ID_PATTERN.test(key) ? null : "A request key of 8 to 64 letters, digits, - or _");

export interface CreditNoteInput {
  /** The sale corrected: the folio's final sale, or a POS sale charged to the folio's room. */
  saleId: string;
  /** Its lines, each back by `amount` (tax included; a hotel charge's custom line) or by `qty` (a POS sale's item). */
  lines?: Array<{ saleLineId: string; qty?: number | null; amount?: number | null }> | null;
  /** Or an amount (tax included) taken off the sale's custom lines in order, as much of each as is left of it. */
  amount?: number | null;
  reason: string;
  refundMethod: string;
  refundReference?: string | null;
  /** The drawer a cash refund comes out of (the desk's open register session). */
  registerSessionId?: string | null;
  requestKey: string;
}

/** A credit note against a billed folio's sale (see the module comment). */
export async function issueCreditNote(folioId: string, input: CreditNoteInput, actor: HotelActor): Promise<BillCorrectionView> {
  requireCorrections(actor.viewer);
  const reason = clean(input.reason);
  const problems: Record<string, string[]> = {};
  if (!isId(input.saleId)) problems.saleId = ["The sale to correct"];
  const byLines = Array.isArray(input.lines) && input.lines.length > 0;
  if (byLines && input.lines!.length > 100) problems.lines = ["At most 100 lines"];
  if (!byLines && !(moneyOk(input.amount) && (input.amount ?? 0) > 0)) problems.amount = ["The amount to credit, or the lines to give back"];
  if (!reason) problems.reason = ["Say why the bill is corrected"];
  else if (reason.length > 300) problems.reason = ["At most 300 characters"];
  if (!isRefundMethod(input.refundMethod)) problems.refundMethod = ["How the money goes back"];
  // HC merge QA: cash goes back out of the desk's open drawer, as at the till (returnSale takes cash only on its POS path).
  const cashBack = input.refundMethod === "cash";
  if (cashBack && !(input.registerSessionId && isId(input.registerSessionId))) problems.refundMethod = ["Cash goes back out of an open drawer: open the drawer at the POS first, or give it back another way"];
  const keyIssue = keyProblem(input.requestKey);
  if (keyIssue) problems.requestKey = [keyIssue];
  if (Object.keys(problems).length) throw new ValidationError(problems);
  const folio = await billedFolio(folioId, actor.viewer);
  const made = await correctionByKey(input.requestKey);
  if (made) {
    if (made.folioId !== folio._id) throw new ConflictError("That request key belongs to another folio");
    return made;
  }
  const saleId = input.saleId.toLowerCase();
  let originalNumber: string | null = null;
  if (saleId === folio.finalSaleId) originalNumber = folio.finalSaleNumber ?? null;
  else {
    const [charged] = await db
      .select({ number: hotelFolioLines.sourceSaleNumber })
      .from(hotelFolioLines)
      .where(and(eq(hotelFolioLines.folioId, folio._id), eq(hotelFolioLines.sourceSaleId, saleId), eq(hotelFolioLines.kind, "room_charge")))
      .limit(1);
    if (!charged) throw new ValidationError({ saleId: ["Neither this folio's final bill nor a sale charged to its room"] });
    originalNumber = charged.number ?? null;
  }
  const lines = byLines ? input.lines!.map((line) => ({ saleLineId: line.saleLineId, ...(line.qty ? { qty: line.qty } : {}), ...(line.amount ? { amount: line.amount } : {}) })) : await creditByAmount(saleId, round4(input.amount ?? 0));
  const result = await returnSale(
    {
      saleId,
      lines,
      reason: `Bill correction: ${reason}`.slice(0, 300),
      note: `Credit note on folio ${folio.number}`,
      refundMethod: input.refundMethod as RefundMethod,
      refundReference: input.refundReference ?? null,
      requestId: input.requestKey,
      registerSessionId: input.registerSessionId ?? null,
      channel: cashBack ? "pos" : "backoffice",
    },
    { operator: actor.sale.operator, audit: actor.audit },
    { hotelCorrection: true },
  );
  const saleReturn = result.saleReturn as { _id: unknown; number?: string | null; total?: number; refund?: { amount?: number } };
  const amount = round4(Number(saleReturn.total ?? saleReturn.refund?.amount ?? 0));
  return recordCorrection(
    {
      kind: "credit_note",
      folioId: folio._id,
      originalSaleId: saleId,
      originalSaleNumber: originalNumber,
      documentId: String(saleReturn._id),
      documentNumber: saleReturn.number ?? null,
      amount: amount > 0 ? amount : 0.0001,
      reason,
      requestKey: input.requestKey,
      createdBy: actorIdOf(actor.viewer),
    },
    actor,
  );
}

/**
 * An amount (tax included) as the sale's custom lines to return, in order, each by as much as is left of it (return-sale.ts
 * `returnLineMoney`). A POS sale's items come back by quantity: name its lines instead.
 */
async function creditByAmount(saleId: string, amount: number): Promise<Array<{ saleLineId: string; amount: number }>> {
  const sale = await readSale(saleId);
  if (!sale) throw new NotFoundError("Sale not found");
  const currency = sale.currency;
  let left = quantizeToCurrency(amount, currency);
  const out: Array<{ saleLineId: string; amount: number }> = [];
  for (const { line, gross } of await remainingHotelCredit(sale)) {
    if (left <= 0) break;
    if (!(gross > 0)) continue;
    const take = quantizeToCurrency(Math.min(left, gross), currency);
    out.push({ saleLineId: String(line._id), amount: take });
    left = quantizeToCurrency(left - take, currency);
  }
  if (left > 0) throw new ValidationError({ amount: [out.length ? `At most ${quantizeToCurrency(amount - left, currency)} is left to credit on this bill` : "This sale's items come back by quantity: give them back from Sales, or name its lines"] });
  return out;
}

export interface SupplementalInput {
  lines: Array<{ kind: DeskChargeKind; description: string; quantity?: number; unitPrice: number }>;
  reason: string;
  /** Paid now at the desk (several ways together), whole by one way (`payMethod`: the server works out the total, tax included), or put on the payer's account (`onAccount`). */
  payments?: Array<{ method: string; amount: number; reference?: string | null }>;
  payMethod?: string | null;
  onAccount?: boolean;
  /** The desk's open register session (a cash payment goes into it). */
  registerSessionId?: string | null;
  registerId?: string | null;
  requestKey: string;
}

/** A supplemental invoice linked to a billed folio's final bill (see the module comment). */
export async function issueSupplementalInvoice(folioId: string, input: SupplementalInput, actor: HotelActor): Promise<BillCorrectionView> {
  requireCorrections(actor.viewer);
  const reason = clean(input.reason);
  const problems: Record<string, string[]> = {};
  const add = (field: string, message: string) => (problems[field] ??= []).push(message);
  if (!Array.isArray(input.lines) || input.lines.length === 0 || input.lines.length > 50) add("lines", "One charge or more");
  else
    input.lines.forEach((line, index) => {
      if (!DESK_CHARGE_KINDS.includes(line?.kind)) add(`lines.${index}.kind`, "An extra, food and drink, damages or an adjustment");
      const description = clean(line?.description);
      if (!description || description.length > 200) add(`lines.${index}.description`, "What is charged, at most 200 characters");
      const quantity = line?.quantity ?? 1;
      if (typeof quantity !== "number" || !Number.isFinite(quantity) || quantity <= 0 || quantity > 100_000) add(`lines.${index}.quantity`, "A quantity above 0");
      if (!moneyOk(line?.unitPrice) || !(line.unitPrice > 0)) add(`lines.${index}.unitPrice`, "A price above 0");
    });
  if (!reason) add("reason", "Say why the charge is billed after the bill");
  else if (reason.length > 300) add("reason", "At most 300 characters");
  const payments = input.payments ?? [];
  if (payments.length > 10) add("payments", "At most 10 payments");
  payments.forEach((payment, index) => {
    if (!isDeskTender(payment?.method) || payment.method === "rocket") add(`payments.${index}.method`, "A way to pay: cash, card, bank, bKash, Nagad or other");
    if (!moneyOk(payment?.amount) || !(payment.amount > 0)) add(`payments.${index}.amount`, "An amount above 0");
  });
  if (input.payMethod !== undefined && input.payMethod !== null && (!isDeskTender(input.payMethod) || input.payMethod === "rocket")) add("payMethod", "A way to pay: cash, card, bank, bKash, Nagad or other");
  const ways = [input.onAccount === true, payments.length > 0, Boolean(input.payMethod)].filter(Boolean).length;
  if (ways > 1) add("payments", "Paid now one way, several ways, or on the account: one of them");
  if (ways === 0) add("payments", "Take the payment, or put it on the payer's account");
  const keyIssue = keyProblem(input.requestKey);
  if (keyIssue) add("requestKey", keyIssue);
  if (Object.keys(problems).length) throw new ValidationError(problems);
  const made = await correctionByKey(input.requestKey);
  if (made) return made;
  const folio = await billedFolio(folioId, actor.viewer);
  if (input.onAccount && !folio.payerCustomerId) throw new ValidationError({ onAccount: ["This folio's payer has no customer account: take the payment"] });
  const billing = await readHotelBilling();
  const saleLines = input.lines.map((line) => ({ productId: "" as const, label: clean(line.description).slice(0, 200), qty: line.quantity ?? 1, price: line.unitPrice, customTaxGroup: taxGroupOfKind(billing, line.kind) }));
  // Paid whole by one way: the total the sale path will charge (tax included), worked out as it does.
  const tenders = input.payMethod
    ? [{ kind: input.payMethod as TenderKind, amount: await quoteCustomLines(saleLines, { locationId: folio.locationId, payerCustomerId: folio.payerCustomerId ?? null }) }]
    : payments.map((payment) => ({ kind: payment.method as TenderKind, amount: round4(payment.amount), ...(payment.reference ? { reference: clean(payment.reference).slice(0, 120) } : {}) }));
  const folioLines = await folioSaleLines(saleLines);
  const sale = await createSale(
    {
      channel: "backoffice",
      source: HOTEL_FOLIO_SOURCE,
      locationId: folio.locationId,
      customerId: folio.payerCustomerId ?? null,
      ...(input.registerId && isId(input.registerId) ? { registerId: input.registerId.toLowerCase() } : {}),
      ...(input.registerSessionId && isId(input.registerSessionId) ? { registerSessionId: input.registerSessionId.toLowerCase() } : {}),
      lines: folioLines.lines,
      tenders,
      ...(input.onAccount ? { onCredit: true } : {}),
      note: `Supplemental to ${folio.finalSaleNumber ?? "the final bill"} · folio ${folio.number} · ${reason}`.slice(0, 500),
      clientRequestId: `hotel_supp_${input.requestKey}`.slice(0, 64),
    },
    actor.sale,
    // A charge the desk types under hotel.folio, sold as a custom line in its kind's tax group (the folio tax map), as the final bill's.
    { trustedPrices: folioLines.trustedPrices, lineTaxGroups: true },
  );
  const made2 = sale.sale as { _id: unknown; number: string; total: number };
  return recordCorrection(
    {
      kind: "supplemental",
      folioId: folio._id,
      originalSaleId: folio.finalSaleId!,
      originalSaleNumber: folio.finalSaleNumber ?? null,
      documentId: String(made2._id),
      documentNumber: made2.number,
      amount: round4(Number(made2.total)),
      reason,
      requestKey: input.requestKey,
      createdBy: actorIdOf(actor.viewer),
    },
    actor,
  );
}
