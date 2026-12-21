import { asc, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { ctrEventSessions, ctrPackages, ctrSessionMenuLines, products, sales } from "@/lib/pg/schema";
import type { TenderKind } from "@/lib/settings/sections/tenders";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { ConflictError, ValidationError } from "@/lib/api/errors";
import { CHARGE_CODES, type ChargeCode } from "@/lib/invoice-charges/charge-rules";
import { createSale, type SaleActor } from "@/lib/sales/create-sale";
import { quoteSaleTotal } from "@/lib/sales/sale-quote";
import { getSettingsLean } from "@/lib/settings/settings-store";
import type { CateringActor } from "../catering-actor";
import { readCateringSettings } from "../catering-settings";
import { packageQty } from "../events/event-rules";
import { equipmentChargesForEvent } from "../logistics/equipment-charges";
import { cateringDrawerOf, type CateringDrawerInput } from "../payments/catering-drawer";
import { CATERING_MONEY_KEYS, eventInScope, requireKey, shopClock, textOrNull, type CateringEventRecord } from "../payments/payment-access";
import { CATERING_ADVANCE_TENDER, CATERING_EVENT_SOURCE, eventAdvanceHeld, pendingCloses } from "./catering-advance-tender";
import { eventSaleLines } from "./event-product";

/**
 * Catering C2 (D-806; 19-catering.md §৫ "শেষ bill", Q2): an event's one final bill.
 *
 * - **When**: once every session that was not cancelled is served (the event `served`), from that day on; never before. The
 *   invoice is dated the day it is closed (the sale's own business day), so a late close moves the income by those days.
 * - **What**: one back-office sale (Posify's `createSale`, source `catering_event`) to the event's customer, at its branch,
 *   every line a line of the "Catering event charge" service product (./event-product.ts, no stock), so nothing leaves stock again (the dishes left with production, C3): per session, its package at
 *   the guests billed × the package's price a guest, each dish chosen at an extra price × the guests billed, each extra at its
 *   own quantity; then the equipment charged (C4's `equipmentChargesForEvent`, a typed charge `other`) and the charges the
 *   closer adds (`invoice_charges` through `charge`), the service charge if asked, VAT as the shop's service tax says.
 *   The guests billed follow Settings → Catering `billGuests`: `max` (the larger of guaranteed and served, the expected
 *   count only when neither is known), `guaranteed`, or `served`. A package line bills at least the package's fewest guests
 *   (`packageQty`, as the quotation and the contract do; posmic D-817).
 * - **The advance pays first**: the module tender `catering_advance` (./catering-advance-tender.ts) applies what the event's
 *   receipts still hold in the sale's transaction, oldest first, and each row's `applied_amount` grows. The tenders typed at the close pay the rest; what is still left goes on the customer's account
 *   only when the closer says so (`onAccount`), and the credit hold and limit ask only that part.
 * - **Closed with it**: the catering sale hook closes the event (C1's `setEventStatusInTx`) and names the sale (`sale_id`,
 *   `close_key`) in the same transaction. Catering port: posmic's typed charges (`invoice_charges`) and its service charge are
 *   lines of the event product here (Posify's sale takes no custom lines); there are no pay links to call off. A retry answers the same sale (`clientRequestId` `catering_event_<id>`).
 */

export const CLOSE_KEY_PREFIX = "catering_event_";
export const closeKeyOf = (eventId: string) => `${CLOSE_KEY_PREFIX}${eventId}`;

export type BillGuestsMode = "max" | "guaranteed" | "served";

/** The guests a session is billed for (pure). */
export function billedGuests(session: { guestsExpected: number | null; guestsGuaranteed: number | null; guestsServed: number | null }, mode: BillGuestsMode): number {
  const expected = Math.max(0, Number(session.guestsExpected ?? 0));
  const guaranteed = session.guestsGuaranteed === null || session.guestsGuaranteed === undefined ? null : Math.max(0, Number(session.guestsGuaranteed));
  const served = session.guestsServed === null || session.guestsServed === undefined ? null : Math.max(0, Number(session.guestsServed));
  if (mode === "served") return served ?? guaranteed ?? expected;
  if (mode === "guaranteed") return guaranteed ?? expected;
  // Posmic D-817 (QA C1): "the larger of guaranteed and served", as Settings → Catering says; expected only when neither is known.
  if (guaranteed === null && served === null) return expected;
  return Math.max(guaranteed ?? 0, served ?? 0);
}

export interface EventBillLine {
  label: string;
  qty: number;
  price: number;
  amount: number;
  sessionId: string | null;
  charge: ChargeCode | null;
}

export interface EventBillCharge {
  code: ChargeCode;
  label?: string | null;
  amount: number;
}

export interface EventBillPreview {
  eventId: string;
  number: string;
  status: string;
  closable: boolean;
  why: string | null;
  lines: EventBillLine[];
  /** The lines before the service charge and tax (the sale works those out). */
  subtotal: number;
  /** What the event's advance still holds (applied first). */
  advanceHeld: number;
  /**
   * Posmic D-817 (C11): the VAT on the lines as the sale will charge it (the event product's tax at this branch, this
   * customer's exemption), its rate on the subtotal, and whether prices include it; the dialog works the service charge, the
   * total and what is left after the advance from these.
   */
  tax: number;
  taxRate: number;
  pricesIncludeTax: boolean;
  currency: string;
  saleId: string | null;
}

interface BillParts {
  event: CateringEventRecord;
  lines: EventBillLine[];
  closable: boolean;
  why: string | null;
}

/** The event's bill lines, read (see the file's comment). */
async function billPartsOf(event: CateringEventRecord, executor: Tx | typeof db, q: (value: number) => number): Promise<BillParts> {
  const settings = await readCateringSettings(executor);
  const mode: BillGuestsMode = settings.billGuests === "guaranteed" || settings.billGuests === "served" ? settings.billGuests : "max";
  const sessions = await executor.select().from(ctrEventSessions).where(eq(ctrEventSessions.eventId, event._id)).orderBy(asc(ctrEventSessions.serveDate), asc(ctrEventSessions.sortOrder));
  const live = sessions.filter((session) => session.status !== "cancelled");
  let why: string | null = null;
  if (event.status === "closed") why = "This event is closed already";
  else if (event.status === "cancelled") why = "This event was cancelled";
  else if (!live.length) why = "This event has no session to bill";
  else if (live.some((session) => session.status !== "served")) why = "Close the event once its last session is served";
  const menu = live.length
    ? await executor.select().from(ctrSessionMenuLines).where(inArray(ctrSessionMenuLines.sessionId, live.map((session) => session._id)))
    : [];
  const packageIds = [...new Set(menu.map((line) => line.packageId).filter((id): id is string => Boolean(id)))];
  const productIds = [...new Set(menu.map((line) => line.productId).filter((id): id is string => Boolean(id)))];
  const packageRows = packageIds.length
    ? await executor.select({ id: ctrPackages._id, name: ctrPackages.name, minGuests: ctrPackages.minGuests }).from(ctrPackages).where(inArray(ctrPackages._id, packageIds))
    : [];
  const packageNames = new Map(packageRows.map((row) => [row.id, row.name]));
  const packageMins = new Map(packageRows.map((row) => [row.id, Number(row.minGuests ?? 1)]));
  const productNames = new Map(
    (productIds.length ? await executor.select({ id: products._id, name: products.name }).from(products).where(inArray(products._id, productIds)) : []).map((row) => [String(row.id), row.name]),
  );
  const lines: EventBillLine[] = [];
  const push = (line: Omit<EventBillLine, "amount">) => {
    if (!(line.qty > 0) || !(line.price > 0)) return;
    lines.push({ ...line, label: line.label.slice(0, 200), amount: q(line.qty * line.price) });
  };
  for (const session of live) {
    const guests = billedGuests(session, mode);
    const own = menu.filter((line) => line.sessionId === session._id);
    for (const line of own) {
      const price = q(Number(line.unitPrice ?? 0));
      if (line.kind === "package") {
        // Posmic D-817: a package bills at least its fewest guests.
        const qty = packageQty(guests, packageMins.get(line.packageId ?? "") ?? 1);
        const counted = qty > guests ? `${guests} guests, billed at the package's ${qty}` : `${guests} guests`;
        push({ label: `${session.name}: ${packageNames.get(line.packageId ?? "") ?? "Package"} (${counted})`, qty, price, sessionId: session._id, charge: null });
      } else if (line.kind === "dish") {
        push({ label: `${session.name}: ${productNames.get(line.productId ?? "") ?? "Dish"} (extra)`, qty: guests, price, sessionId: session._id, charge: null });
      } else {
        const qty = Number(line.qty ?? 0) > 0 ? Number(line.qty) : guests;
        push({ label: `${session.name}: ${productNames.get(line.productId ?? "") ?? "Extra"}`, qty, price, sessionId: session._id, charge: null });
      }
    }
  }
  const equipment = executor === db
    ? await withTransaction("catering.close.equipment", (tx) => equipmentChargesForEvent(tx, event._id))
    : await equipmentChargesForEvent(executor as Tx, event._id);
  for (const charge of equipment) push({ label: charge.description || "Equipment", qty: 1, price: q(Number(charge.amount)), sessionId: null, charge: "other" });
  return { event, lines, closable: why === null, why };
}

/** Posmic D-817 (C11): the lines' VAT, as createSale charges the event product's lines (Posify's own sale preview). */
async function billTaxOf(lines: readonly EventBillLine[], where: { locationId: string; customerId: string | null }): Promise<{ tax: number; pricesIncludeTax: boolean }> {
  const pricesIncludeTax = Boolean((await getSettingsLean()).general?.pricesIncludeTax);
  if (!lines.length) return { tax: 0, pricesIncludeTax };
  const sale = await eventSaleLines(lines.map((line) => ({ label: line.label, qty: line.qty, price: line.price })));
  const quote = await quoteSaleTotal({ locationId: where.locationId, customerId: where.customerId, lines: sale.lines, permissions: ["pos.price_override"] });
  return { tax: Number(quote.tax ?? 0), pricesIncludeTax };
}

/** What the close dialog shows: the lines, what the advance holds, whether it may close now. */
export async function previewEventBill(eventId: string, actor: CateringActor): Promise<EventBillPreview> {
  requireKey(actor, CATERING_MONEY_KEYS.view, "You cannot see catering events");
  const event = await eventInScope(eventId, actor);
  const clock = await shopClock();
  const parts = await billPartsOf(event, db, clock.q);
  const subtotal = clock.q(parts.lines.reduce((sum, line) => sum + line.amount, 0));
  const vat = await billTaxOf(parts.lines, { locationId: event.locationId, customerId: event.customerId ?? null });
  return {
    eventId: event._id,
    number: event.number,
    status: event.status,
    closable: parts.closable,
    why: parts.why,
    lines: parts.lines,
    subtotal,
    advanceHeld: clock.q(await eventAdvanceHeld(event._id)),
    tax: clock.q(vat.tax),
    taxRate: subtotal > 0 ? Math.round(((vat.pricesIncludeTax ? vat.tax / Math.max(0.0001, subtotal - vat.tax) : vat.tax / subtotal) * 100) * 10_000) / 10_000 : 0,
    pricesIncludeTax: vat.pricesIncludeTax,
    currency: clock.currency,
    saleId: event.saleId ?? null,
  };
}

export interface CloseEventInput extends CateringDrawerInput {
  /** Charges the closer adds (transport, loading, other), each a typed charge line. */
  charges?: EventBillCharge[] | null;
  /** A service charge on the bill, before tax (its tax on top when `taxed`). */
  serviceCharge?: { percent: number; taxed?: boolean } | null;
  /** What the customer pays at the close, by the shop's tenders. */
  payments?: Array<{ kind: string; amount: number; reference?: string | null }> | null;
  /** What is still left goes on the customer's account (else the payments must cover it). */
  onAccount?: boolean;
  note?: string | null;
}

export interface CloseEventResult {
  eventId: string;
  saleId: string;
  saleNumber: string;
  total: number;
  advanceApplied: number;
  due: number;
  replayed: boolean;
}

function chargeProblems(charges: readonly EventBillCharge[]): Record<string, string[]> {
  const problems: Record<string, string[]> = {};
  charges.forEach((charge, index) => {
    if (!CHARGE_CODES.includes(charge.code)) problems[`charges.${index}.code`] = ["Transport, loading, cutting or other"];
    if (!(Number(charge.amount) > 0)) problems[`charges.${index}.amount`] = ["An amount above 0"];
  });
  return problems;
}

/**
 * Makes the event's final bill and closes it (see the file's comment). `sale` is the sale path's actor of the same person (the
 * API builds both from the request, as the hotel's folio does).
 */
export async function closeEvent(eventId: string, input: CloseEventInput, actor: CateringActor, sale: SaleActor): Promise<CloseEventResult> {
  requireKey(actor, CATERING_MONEY_KEYS.close, "Only someone allowed to close catering events can make the final bill");
  const event = await eventInScope(eventId, actor);
  if (event.status === "closed" && event.saleId) {
    const [billed] = await db.select({ number: sales.number, total: sales.total, due: sales.due }).from(sales).where(eq(sales._id, event.saleId)).limit(1);
    return { eventId: event._id, saleId: event.saleId, saleNumber: billed?.number ?? "", total: Number(billed?.total ?? 0), advanceApplied: 0, due: Number(billed?.due ?? 0), replayed: true };
  }
  const charges = (input.charges ?? []).slice(0, 20);
  const issues = chargeProblems(charges);
  if (input.serviceCharge && !(Number(input.serviceCharge.percent) >= 0 && Number(input.serviceCharge.percent) <= 50)) issues["serviceCharge.percent"] = ["From 0 to 50"];
  for (const [index, payment] of (input.payments ?? []).entries()) {
    if (!(Number(payment.amount) > 0)) issues[`payments.${index}.amount`] = ["An amount above 0"];
    if (!String(payment.kind ?? "").trim()) issues[`payments.${index}.kind`] = ["How it is paid"];
  }
  if (Object.keys(issues).length) throw new ValidationError(issues);
  if (!event.customerId) throw new ConflictError(`Event ${event.number} has no customer: name one before it is billed`);
  const clock = await shopClock();
  const parts = await billPartsOf(event, db, clock.q);
  if (!parts.closable) throw new ConflictError(parts.why ?? "This event cannot be closed now");
  // Posmic D-817 (C6): the tenders typed at the close go into the person's open drawer at the event's branch (the sale's
  // tenders name the session), so its cash counts in that drawer's expected cash.
  const drawer = (input.payments ?? []).length ? await cateringDrawerOf(input, event.locationId) : null;
  // Catering port: every bill line, typed charge and the service charge is a line of the event product, its price trusted.
  const billLines: Array<{ label: string; qty: number; price: number }> = [
    ...parts.lines.map((line) => ({ label: line.label, qty: line.qty, price: line.price })),
    ...charges.map((charge) => ({ label: textOrNull(charge.label, 120) ?? chargeWords(charge.code), qty: 1, price: clock.q(Number(charge.amount)) })),
  ];
  const percent = input.serviceCharge ? Number(input.serviceCharge.percent) : 0;
  if (percent > 0) {
    const base = billLines.reduce((sum, line) => sum + line.qty * line.price, 0);
    const amount = clock.q((base * percent) / 100);
    if (amount > 0) billLines.push({ label: `Service charge (${percent}%)`, qty: 1, price: amount });
  }
  if (!billLines.length) throw new ConflictError(`Event ${event.number} has nothing to bill`);
  const saleLines = await eventSaleLines(billLines);
  const held = clock.q(await eventAdvanceHeld(event._id));
  const payments = (input.payments ?? []).map((payment) => ({ kind: payment.kind as TenderKind, amount: clock.q(Number(payment.amount)), ...(payment.reference ? { reference: String(payment.reference).slice(0, 120) } : {}) }));
  const tenders = [...(held > 0 ? [{ kind: CATERING_ADVANCE_TENDER, amount: held, meta: { eventId: event._id } }] : []), ...payments];
  const key = closeKeyOf(event._id);
  pendingCloses.set(key, { eventId: event._id, actor });
  let made: Awaited<ReturnType<typeof createSale>>;
  try {
    made = await createSale(
      {
        channel: "backoffice",
        source: CATERING_EVENT_SOURCE,
        locationId: event.locationId,
        customerId: event.customerId,
        lines: saleLines.lines,
        tenders,
        onCredit: input.onAccount === true,
        note: [`Catering event ${event.number}`, textOrNull(input.note, 400)].filter(Boolean).join(" · "),
        clientRequestId: key,
        ...(drawer ? { registerSessionId: drawer.registerSessionId } : {}),
      },
      sale,
      // The event's prices (packages, dishes, extras, equipment and the closer's charges under catering.close), as the folio's.
      { trustedPrices: saleLines.trustedPrices },
    );
  } finally {
    pendingCloses.delete(key);
  }
  const record = made.sale as { _id: unknown; number: string; total: number; due: number; tenders?: Array<{ method: string; amount: number }> };
  const applied = clock.q((record.tenders ?? []).filter((tender) => tender.method === CATERING_ADVANCE_TENDER).reduce((sum, tender) => sum + Number(tender.amount), 0));
  return { eventId: event._id, saleId: String(record._id), saleNumber: record.number, total: Number(record.total), advanceApplied: applied, due: Number(record.due ?? 0), replayed: made.replayed };
}

const CHARGE_WORDS: Record<string, string> = { transport: "Transport", loading: "Loading", cutting: "Cutting", other: "Other charge" };
const chargeWords = (code: ChargeCode): string => CHARGE_WORDS[code] ?? "Charge";
