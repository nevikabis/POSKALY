import { eq, inArray } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { hotelDeposits, hotelFolioLines, hotelFolios, hotelReservations, type HotelFolioRow } from "@/lib/pg/schema";
import type { TenderKind } from "@/lib/settings/sections/tenders";
import { withTransaction } from "@/lib/pg/transaction";
import { canAccessLocation } from "../../access/scope";
import { ConflictError, NotFoundError, ValidationError } from "../../api/errors";
import { audit } from "../../audit";
import { quantizeToCurrency } from "../../intl/money";
import { operatorPermissionsAt } from "../../pos/operator";
import { createSale } from "../../sales/create-sale";
import { actorIdOf, FRONT_DESK_KEYS, requireDesk, type HotelActor } from "../front-desk/front-desk-access";
import { clean, idOrNotFound, moneyOk, requireCurrencyAmounts, round4, wholeIn } from "../hotel-access";
import { addHotelMoneyEvent, isDeskTender } from "../money/hotel-money-postings";
import { depositStatusAfter, heldOfDeposit, refundDepositIn } from "../money/deposits";
import { finalSaleLinesOf, folioTotals, onAccountProblem, openLines, refundFromDeposits, settlementPlan, type SettlementPayment } from "./folio-rules";
import { discountProblems, folioBillOf, type FolioDiscountInput } from "./folio-bill";
import { deskDrawerIn, deskDrawerProblems, withoutDrawerNote, type DeskDrawerInput } from "../money/desk-drawer";
import { folioLinesOf, folioMoneyOf, lockFolio, readFolio, requireFolioForNights, type FolioView } from "./folio-store";
import { HOTEL_FOLIO_SOURCE, ROOM_CHARGE_TENDER } from "./room-charge-tender";
import { folioSaleLines } from "./folio-product";

/**
 * BT H2 Hotel (D-784): a folio's final bill and its settlement.
 *
 * - **The final bill, once.** One sale through the sale path (`createSale`: its number, tax, journal and receipt), at the
 *   folio's branch, to the folio's payer, from the back office (`source` `hotel_folio`): each unbilled open line a custom line at
 *   its quantity and unit price (room nights at their posted amounts, never priced again; extras; early/late; damages). The sale
 *   is paid by the `room_charge` tender (`meta.final`), whose settle, in the sale's transaction, marks the lines billed and
 *   writes the sale on the folio (`billed`: `hotel_folios_final_sale_key`, so never twice). Its note shows what the folio
 *   already holds: the sales charged to the room and the deposits. A folio billed or closed refuses a second bill (409); a retry
 *   of the same bill (the sale's key `hotel_folio_<id>`) answers the sale it made.
 * - **The settlement.** Billed (or with nothing to bill), the folio's balance is settled: payments by the till's tenders that
 *   come to it exactly; or, when the deposits are more than the folio, the rest of them refunded (newest first, by the tender each
 *   was taken by unless told). What is left of each deposit pays the folio (`applied`). The folio is closed with its sale's id;
 *   a closed folio refuses to be settled again (409).
 *
 * A balance owed by a company is moved first to its company folio (folio-charges.ts `transferLines`), which is billed and
 * settled the same way when the company pays.
 */

const saleKeyOf = (folioId: string) => `hotel_folio_${folioId}`;

/** BT hotel test fixes (D-796): a discount on the final bill, given as the sale's own discount (`pos.discount`, the role's limit). */
export type { FolioDiscountInput } from "./folio-bill";
export { discountProblems } from "./folio-bill";

/** What a discount takes off charges of this size (pure; an estimate: the bill's preview works the discount out exactly). */
export function discountOf(discount: FolioDiscountInput | null | undefined, charges: number): number {
  if (!discount || !(discount.value > 0)) return 0;
  return round4(Math.min(charges, discount.type === "percent" ? (charges * discount.value) / 100 : discount.value));
}

const amountText = (value: number) => round4(value).toFixed(2);

/** The final sale's note: the folio, its stay, and what it already holds (room charges, deposits). Pure. */
export function finalBillNote(folio: Pick<HotelFolioRow, "number">, reservationNumber: string | null, roomCharges: Array<{ number: string | null; amount: number }>, deposits: number): string {
  const parts = [`Folio ${folio.number}${reservationNumber ? ` · ${reservationNumber}` : ""}`];
  if (roomCharges.length) parts.push(`room charges already billed ${amountText(roomCharges.reduce((sum, charge) => sum + charge.amount, 0))} (${roomCharges.map((charge) => charge.number ?? "sale").join(", ")})`);
  if (deposits > 0) parts.push(`deposit held ${amountText(deposits)}`);
  return parts.join(" · ").slice(0, 500);
}

/** HC lane B (D-811, HC-08): a stale preview's refusal: the folio changed since, here is its new bill to confirm. */
export async function folioChangedError(folio: HotelFolioRow, discount: FolioDiscountInput | null): Promise<ConflictError> {
  const { preview } = await folioBillOf(db, folio, discount);
  return new ConflictError("This folio changed since its bill was previewed: check the new bill and confirm again", { code: "FOLIO_CHANGED", version: folio.version, preview });
}

/** Bills the folio's unbilled lines with one sale (see the module comment). Answers the folio, billed. */
export async function billFolio(folioId: string, input: { version?: number; discount?: FolioDiscountInput | null }, actor: HotelActor): Promise<FolioView> {
  requireDesk(actor.viewer, FRONT_DESK_KEYS.folio);
  const id = idOrNotFound(folioId, "Folio not found");
  if (input.version !== undefined && !wholeIn(input.version, 1, 2_000_000_000)) throw new ValidationError({ version: ["The folio's version"] });
  const [folio] = await db.select().from(hotelFolios).where(eq(hotelFolios._id, id)).limit(1);
  if (!folio || !canAccessLocation(actor.viewer.scope, folio.locationId)) throw new NotFoundError("Folio not found");
  if (folio.status !== "open" || folio.finalSaleId) throw new ConflictError(`Folio ${folio.number} is billed already (sale ${folio.finalSaleNumber ?? ""})`);
  if (input.version !== undefined && input.version !== folio.version) throw await folioChangedError(folio, input.discount ?? null);
  await requireFolioForNights(db, folio);
  await billIn(folio, actor, input.discount ?? null);
  return readFolio(id, actor.viewer);
}

/**
 * POS-157: who gives a bill's discount, with the till rights they have at the bill's branch (G6), whether they work at a paired till
 * or in the browser, where no register has narrowed their main role yet.
 */
function sellerAt(actor: HotelActor, locationId: string): HotelActor["sale"] {
  const { operator } = actor.sale;
  return { ...actor.sale, operator: { ...operator, mainPermissions: operator.mainPermissions ?? operator.permissions, permissions: operatorPermissionsAt(operator, locationId) } };
}

/**
 * Makes the final sale of an open folio (no check of the version: the caller made it). Internal.
 * HC lane B (D-811, HC-05): its lines are the bill's (folio-bill.ts): each in its kind's tax group, the service charge a line of
 * its own, sold with `lineTaxGroups`; its total is the preview's.
 */
async function billIn(folio: HotelFolioRow, actor: HotelActor, discount: FolioDiscountInput | null = null): Promise<void> {
  const { preview, saleLines } = await folioBillOf(db, folio, discount);
  if (!saleLines.length) throw new ConflictError(`Folio ${folio.number} has nothing to bill`);
  const folioLines = await folioSaleLines(saleLines);
  const [reservation] = folio.reservationId ? await db.select({ number: hotelReservations.number }).from(hotelReservations).where(eq(hotelReservations._id, folio.reservationId)).limit(1) : [];
  await createSale(
    {
      channel: "backoffice",
      source: HOTEL_FOLIO_SOURCE,
      locationId: folio.locationId,
      customerId: folio.payerCustomerId ?? null,
      lines: folioLines.lines,
      // `room_charge` is a module's kind outside Settings' catalogue (seam 5); its validate makes the amount the sale's total
      // (tax included).
      tenders: [{ kind: ROOM_CHARGE_TENDER as unknown as TenderKind, amount: preview.total, meta: { folioId: folio._id, final: true, version: preview.version } }],
      ...(discount && discount.value > 0 ? { discount: { type: discount.type, value: discount.value, reason: discount.reason?.trim() || "Folio discount" } } : {}),
      note: finalBillNote(folio, reservation?.number ?? null, preview.roomCharges.map((charge) => ({ number: charge.saleNumber, amount: charge.amount })), preview.deposits),
      clientRequestId: saleKeyOf(folio._id),
    },
    discount && discount.value > 0 ? sellerAt(actor, folio.locationId) : actor.sale,
    // The folio's lines are the hotel's prices (posted room nights, charges the desk typed under hotel.folio), sold as custom
    // lines on a back-office sale, as a job card's labour is; each in the tax group the platform's folio tax map gives it.
    { trustedPrices: folioLines.trustedPrices, lineTaxGroups: true, expectedTotal: preview.total },
  );
}

const accountSaleKeyOf = (folioId: string) => `hotel_folio_account_${folioId}`;

/**
 * BT H6 (D-790): a company folio settled on account. Its final bill is one credit sale to the company customer (`createSale`
 * with `onCredit`, the back office, source `hotel_folio`): the sale's due goes on the customer's account (receivables, the
 * dues), within the customer's credit limit and credit hold as any credit sale (a refusal leaves the folio open); the sale's
 * key `hotel_folio_account_<id>` makes a retry answer the same sale. Then, in one transaction, the folio's unbilled lines are
 * marked billed by it and the folio closed with it (`hotel_folios_final_sale_key`: once). No guest-ledger money moves: the
 * charges were never on it, the company owes the sale. A folio holding money or lines billed by their own sales is settled
 * at the desk instead (`settleFolio`).
 */
export async function settleOnAccount(folioId: string, input: { version?: number }, actor: HotelActor): Promise<FolioView> {
  requireDesk(actor.viewer, FRONT_DESK_KEYS.folio);
  const id = idOrNotFound(folioId, "Folio not found");
  if (input.version !== undefined && !wholeIn(input.version, 1, 2_000_000_000)) throw new ValidationError({ version: ["The folio's version"] });
  const [folio] = await db.select().from(hotelFolios).where(eq(hotelFolios._id, id)).limit(1);
  if (!folio || !canAccessLocation(actor.viewer.scope, folio.locationId)) throw new NotFoundError("Folio not found");
  if (input.version !== undefined && input.version !== folio.version) throw new ConflictError("This folio was changed meanwhile: open it again", { version: folio.version });
  const lines = await folioLinesOf(db, folio._id);
  const open = openLines(lines);
  const money = await folioMoneyOf(db, folio);
  const held = {
    billedLines: open.filter((line) => line.billedSaleId !== null).length,
    money: round4(money.payments - money.refunds + money.deposits.reduce((sum, deposit) => sum + Math.max(0, deposit.amount - deposit.refunded), 0)),
    unbilled: round4(open.filter((line) => line.billedSaleId === null).reduce((sum, line) => sum + line.amount, 0)),
  };
  const problem = onAccountProblem(folio, held);
  if (problem) throw new ConflictError(problem);
  // HC lane B (D-811, HC-05): the company's bill as the desk's: each line in its kind's tax group, the service charge too.
  const { preview, saleLines } = await folioBillOf(db, folio, null);
  const folioLines = await folioSaleLines(saleLines);
  const made = await createSale(
    {
      channel: "backoffice",
      source: HOTEL_FOLIO_SOURCE,
      locationId: folio.locationId,
      customerId: folio.payerCustomerId,
      lines: folioLines.lines,
      tenders: [],
      onCredit: true,
      note: `Folio ${folio.number} · on account`,
      clientRequestId: accountSaleKeyOf(folio._id),
    },
    actor.sale,
    // The folio's lines are the hotel's prices, sold as custom lines on a back-office credit sale, as a job card's labour is.
    { trustedPrices: folioLines.trustedPrices, lineTaxGroups: true, expectedTotal: preview.total },
  );
  const sale = made.sale as { _id: unknown; number: string; total: number };
  const saleId = String(sale._id);
  const billed = new Set(saleLines.map((line) => line.lineId).filter((lineId): lineId is string => lineId !== null));
  await withTransaction("hotel.folio.onAccount", async (tx) => {
    const row = await lockFolio(tx, id, actor.viewer);
    if (row.finalSaleId === saleId && row.status === "closed") return;
    if (row.status !== "open" || row.finalSaleId) throw new ConflictError(`Folio ${row.number} is billed already (sale ${row.finalSaleNumber ?? ""})`);
    const now = new Date();
    const fresh = openLines(await folioLinesOf(tx, row._id)).filter((line) => line.billedSaleId === null);
    if (fresh.some((line) => !billed.has(line._id))) throw new ConflictError(`Folio ${row.number} took a charge meanwhile: sale ${sale.number} is on the company's account; post the new charge on another folio`);
    if (fresh.length) await tx.update(hotelFolioLines).set({ billedSaleId: saleId }).where(inArray(hotelFolioLines._id, fresh.map((line) => line._id)));
    const actorId = actorIdOf(actor.viewer);
    await tx
      .update(hotelFolios)
      .set({ status: "closed", finalSaleId: saleId, finalSaleNumber: sale.number, finalTotal: round4(Number(sale.total)), billedAt: now, closedAt: now, closedBy: actorId, version: row.version + 1, updatedAt: now })
      .where(eq(hotelFolios._id, row._id));
    await audit(actor.audit, { action: "UPDATE", resource: "hotelFolio", resourceId: row._id, resourceName: row.number, metadata: { event: "on_account", sale: sale.number, total: round4(Number(sale.total)), customerId: row.payerCustomerId ?? null } }, { tx });
  });
  return readFolio(id, actor.viewer);
}

export interface SettleInput extends DeskDrawerInput {
  discount?: FolioDiscountInput | null;
  payments?: SettlementPayment[];
  /** How a refund is given when no deposit covers it (a deposit's refund goes back by its own tender unless told). */
  refundMethod?: string | null;
  refundReference?: string | null;
  /** HC lane B (D-811, HC-08): the version the bill's preview was worked on; a folio changed since is refused with a new preview. */
  version?: number;
}

/** The problems of a settlement's input, by field (pure). */
export function settleProblems(input: SettleInput): Record<string, string[]> {
  const problems: Record<string, string[]> = { ...deskDrawerProblems(input) };
  const add = (field: string, message: string) => (problems[field] ??= []).push(message);
  const payments = input.payments ?? [];
  if (!Array.isArray(payments) || payments.length > 10) add("payments", "At most 10 payments");
  else
    payments.forEach((payment, index) => {
      if (!isDeskTender(payment?.method)) add(`payments.${index}.method`, "A way to pay: cash, card, bank, bKash, Nagad or other");
      if (!moneyOk(payment?.amount) || !(payment.amount > 0)) add(`payments.${index}.amount`, "An amount above 0");
      if (clean(payment?.reference).length > 120) add(`payments.${index}.reference`, "At most 120 characters");
    });
  if (input.refundMethod !== undefined && input.refundMethod !== null && !isDeskTender(input.refundMethod)) add("refundMethod", "A way to refund: cash, card, bank, bKash, Nagad or other");
  return problems;
}

/**
 * Confirms the bill and settles the folio (see the module comment).
 *
 * HC lane B (D-811):
 * - **Preview, then confirm (HC-08).** The desk previews the bill (folio-bill.ts `previewFolioBill`: lines, discount, VAT,
 *   service charge, deposits, what is due) and confirms it with the preview's `version`: a folio changed since (a room charge,
 *   a payment, a deposit) is 409 `FOLIO_CHANGED` with the new preview, to be confirmed again. Without a version (an internal
 *   caller: a cancellation's refund, lane C) the bill is worked out now.
 * - **Partial payment (Q12).** The deposits are applied and the payments, several ways together, come to the whole balance;
 *   checked against the bill before the sale is made, so a refused settlement leaves no sale behind.
 * - **The drawer (HC-03).** Money that moves (a payment, a refund) goes into the desk's drawer (desk-drawer.ts), checked
 *   before the bill is made and again, locked, in the settlement's transaction. Deposits applied move no money.
 * - `settleFolio(id, {}, actor)` keeps working for a zero or negative balance (lane C's cancel refunds).
 */
export async function settleFolio(folioId: string, input: SettleInput, actor: HotelActor): Promise<FolioView> {
  requireDesk(actor.viewer, FRONT_DESK_KEYS.folio);
  const problems = settleProblems(input);
  if (Object.keys(problems).length) throw new ValidationError(problems);
  const id = idOrNotFound(folioId, "Folio not found");
  if (input.version !== undefined && !wholeIn(input.version, 1, 2_000_000_000)) throw new ValidationError({ version: ["The folio's version"] });
  const [folio] = await db.select().from(hotelFolios).where(eq(hotelFolios._id, id)).limit(1);
  if (!folio || !canAccessLocation(actor.viewer.scope, folio.locationId)) throw new NotFoundError("Folio not found");
  if (folio.status === "closed") throw new ConflictError(`Folio ${folio.number} is closed${folio.finalSaleNumber ? ` (sale ${folio.finalSaleNumber})` : ""}`);
  const discount = input.discount ?? null;
  if (input.version !== undefined && input.version !== folio.version) throw await folioChangedError(folio, discount);
  await requireFolioForNights(db, folio);
  const payments = (input.payments ?? []).map((payment) => ({ method: payment.method, amount: round4(payment.amount), reference: clean(payment.reference) || null }));
  await requireCurrencyAmounts(Object.fromEntries(payments.map((payment, index) => [`payments.${index}.amount`, payment.amount])));
  // The bill as previewed: the payments must settle it before anything is written.
  const { preview } = await folioBillOf(db, folio, discount);
  const q = (value: number) => quantizeToCurrency(value, preview.currency);
  const before = settlementPlan(preview.balance, payments);
  if ("problem" in before) throw new ValidationError({ payments: [before.problem] });
  if (before.plan.kind === "refund" && preview.balance < 0) {
    // A refund the deposits do not cover needs a way to give it.
    const held = round4(preview.deposits);
    if (q(-preview.balance - held) > 0 && !input.refundMethod) throw new ValidationError({ refundMethod: ["Say how the rest is given back"] });
  }
  const movesMoney = before.plan.kind === "pay" || before.plan.kind === "refund";
  // HC-03: the drawer is checked before the bill is made (a refusal leaves no sale behind), and again in the settlement.
  if (movesMoney) await withTransaction("hotel.folio.settle.drawer", (tx) => deskDrawerIn(tx, input, { locationId: folio.locationId, viewer: actor.viewer }));
  if (folio.status === "open" && preview.lines.length > 0) await billIn(folio, actor, discount);
  const actorId = actorIdOf(actor.viewer);
  await withTransaction("hotel.folio.settle", async (tx) => {
    const row = await lockFolio(tx, id, actor.viewer);
    if (row.status === "closed") throw new ConflictError(`Folio ${row.number} is closed${row.finalSaleNumber ? ` (sale ${row.finalSaleNumber})` : ""}`);
    const lines = await folioLinesOf(tx, row._id);
    if (row.status === "open" && finalSaleLinesOf(lines).length > 0) throw await folioChangedError(row, discount);
    const totals = folioTotals(lines, await folioMoneyOf(tx, row));
    // POS-161: rounded as the preview is. A deposit taken with more decimals than the currency would leave a balance no payment meets.
    const answer = settlementPlan(q(totals.balance), payments);
    if ("problem" in answer) throw new ValidationError({ payments: [answer.problem] });
    const plan = answer.plan;
    const drawer = plan.kind === "pay" || plan.kind === "refund" ? await deskDrawerIn(tx, input, { locationId: row.locationId, viewer: actor.viewer }) : null;
    const registerSessionId = drawer?.registerSessionId ?? null;
    const note = drawer ? withoutDrawerNote(drawer) : null;
    const deposits = await tx.select().from(hotelDeposits).where(eq(hotelDeposits.folioId, row._id)).orderBy(hotelDeposits.createdAt).for("update");
    if (plan.kind === "pay") {
      for (const payment of payments) {
        await addHotelMoneyEvent(tx, { kind: "folio_payment", folioId: row._id, amount: payment.amount, method: payment.method, reference: payment.reference, locationId: row.locationId, customerId: row.payerCustomerId ?? null, registerSessionId, note, actorId });
      }
    } else if (plan.kind === "refund") {
      const held = deposits.filter((deposit) => deposit.status === "held").map((deposit) => ({ id: deposit._id, available: heldOfDeposit(deposit) }));
      const parts = refundFromDeposits(held, plan.amount);
      let refunded = 0;
      for (const part of parts) {
        const deposit = deposits.find((entry) => entry._id === part.id)!;
        await refundDepositIn(tx, deposit, part.amount, { method: input.refundMethod ?? deposit.method, reference: input.refundReference ?? null, registerSessionId, note, actorId });
        Object.assign(deposit, { refundedAmount: round4(deposit.refundedAmount + part.amount) });
        refunded = round4(refunded + part.amount);
      }
      // Less than the currency's smallest step is a rounding's rest, not money to give back.
      const rest = q(plan.amount - refunded);
      if (rest > 0) {
        if (!input.refundMethod) throw new ValidationError({ refundMethod: ["Say how the rest is given back"] });
        await addHotelMoneyEvent(tx, { kind: "folio_refund", folioId: row._id, amount: rest, method: input.refundMethod, reference: input.refundReference ?? null, locationId: row.locationId, customerId: row.payerCustomerId ?? null, registerSessionId, note, actorId });
      }
    }
    // What is left of each deposit pays the folio: applied, no money moves (it never enters a drawer again).
    const now = new Date();
    for (const deposit of deposits) {
      const [fresh] = await tx.select().from(hotelDeposits).where(eq(hotelDeposits._id, deposit._id)).limit(1);
      if (!fresh || fresh.status !== "held") continue;
      const applied = round4(fresh.appliedAmount + heldOfDeposit(fresh));
      const after = depositStatusAfter({ ...fresh, appliedAmount: applied });
      await tx.update(hotelDeposits).set({ appliedAmount: applied, status: after.status, settledAt: after.settled ? now : null, updatedAt: now }).where(eq(hotelDeposits._id, fresh._id));
    }
    await tx.update(hotelFolios).set({ status: "closed", closedAt: now, closedBy: actorId, version: row.version + 1, updatedAt: now }).where(eq(hotelFolios._id, row._id));
    await audit(
      actor.audit,
      {
        action: "UPDATE",
        resource: "hotelFolio",
        resourceId: row._id,
        resourceName: row.number,
        metadata: { event: "settled", sale: row.finalSaleNumber ?? null, balance: totals.balance, plan: plan.kind, payments: payments.length, registerSessionId, ...(drawer?.withoutDrawer ? { withoutDrawer: drawer.withoutDrawer } : {}) },
      },
      { tx },
    );
  });
  return readFolio(id, actor.viewer);
}
