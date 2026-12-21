import "server-only";

import { and, desc, eq, gte, inArray, isNull, lt, sql, type SQL } from "drizzle-orm";
import { canAccessLocation } from "@/lib/access/scope";
import { hasPermission } from "@/lib/access/permissions";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { auditInTransaction } from "@/lib/audit";
import { extendAccountingEvent, postEventSafely, registerAccountingEvent } from "@/lib/accounting/post-events";
import type { JournalDraft, PostingContext } from "@/lib/accounting/postings";
import { newId } from "@/lib/ids";
import { quantizeToCurrency } from "@/lib/intl/money";
import { db } from "@/lib/pg/client";
import { locations, registerSessions, rstTipPayouts, rstTips, saleLines, sales, users } from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { appendCashEvent } from "@/lib/pos/register-session-record";
import type { PosOperator } from "@/lib/pos/operator";
import { registerSaleHooks } from "@/lib/sales/sale-hooks";
import { getSettingsLean } from "@/lib/settings/settings-store";
import type { TabActor } from "./restaurant-actor";
import { uniqueClashOf } from "./restaurant-actor";
import { serviceChargeProductIds } from "./service-charge";
import { isId, scopeOfActor, textOrNull } from "./tab-store";

/**
 * Tips (Posmic RST15, RG-20, D-351), in Posify's terms (rst-t3).
 *
 * A tip is taken with a tab's payment (`POST /api/restaurant/tabs/:id/pay` `tip`, or a part's) on top of the bill: the
 * till's tenders pay the bill and the tip, the sale takes the bill and the tip is kept beside it (`rst_tips`, one per
 * sale), owed to the tab's waiter, else the cashier. A cash tip goes into the drawer as a cash-in (so the closing expects
 * it); its journal is Dr the tender's account (cash: cash in transit, beside the cash-in's own Dr cash / Cr cash in
 * transit) / Cr Tips payable. No revenue, tax, service charge or points come of it.
 *
 * It is paid out by a tip payout (`rst_tip_payouts`): out of a drawer's open session (a cash-out there, so the closing's
 * expected cash is less), else the branch's cash; its journal is Dr Tips payable / Cr cash in transit (the cash-out's
 * own journal moves it out of the drawer) or Cr the branch's cash. What a person is owed is what their tips came to less
 * what was paid them. A payout made by mistake is voided (the cash goes back into its drawer while that is open).
 *
 * Rights: paying out and reading the balances is `restaurant.manage` (Posmic's `restaurant.tips_payout`, not in Posify's
 * catalogue); someone else pays out a person's own tips unless they are the owner. The report also opens to
 * `reports.sales`.
 */

export const PAYOUT_RIGHT = "restaurant.manage";
const REPORT_RIGHTS = ["restaurant.manage", "reports.sales"] as const;
const REQUEST_KEY = /^[A-Za-z0-9_-]{8,64}$/;
/** The ways that carry a tip: they hold no balance (never store credit, points, a gift card or the account). */
export const TIP_METHODS = ["cash", "card", "bkash", "nagad", "bank", "manual"] as const;

const mayDo = (operator: PosOperator, key: string) => operator.isOwner || hasPermission(operator.permissions, key);

async function currencyOf(): Promise<string> {
  return (await getSettingsLean()).general?.defaultCurrency || "USD";
}

async function namesOf(ids: readonly string[]): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter(Boolean))];
  if (wanted.length === 0) return new Map();
  const rows = await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, wanted));
  return new Map(rows.map((row) => [row.id, row.name || row.email || ""]));
}

// ---------------------------------------------------------------------------------------------
// Taking a tip

/**
 * Takes the tip out of the tenders the till sent (they pay the bill and the tip): the last tender that may carry one
 * pays it (cash: its handed-over sum too, so the change is right). Pure; refuses a tip no single way carries.
 */
export function splitTip<T extends { kind: string; amount: number; tendered?: number }>(tenders: readonly T[], tip: number, currency: string): { tenders: T[]; method: string } {
  for (let index = tenders.length - 1; index >= 0; index -= 1) {
    const tender = tenders[index]!;
    if (!(TIP_METHODS as readonly string[]).includes(tender.kind) || tender.amount < tip) continue;
    const next = [...tenders];
    next[index] = {
      ...tender,
      amount: quantizeToCurrency(tender.amount - tip, currency),
      ...(tender.tendered !== undefined ? { tendered: quantizeToCurrency(tender.tendered - tip, currency) } : {}),
    };
    return { tenders: next.filter((entry) => entry.amount > 0 || entry === next[index]), method: tender.kind };
  }
  throw new ValidationError({ tip: ["The tip is paid by cash, card or a wallet, by one of them"] });
}

export interface RecordTipInput {
  saleId: string;
  draftId: string | null;
  staffId: string;
  amount: number;
  method: string;
  by: string;
  now?: Date;
}

/** Keeps a sale's tip, and a cash tip in the sale's drawer (a cash-in). The same sale again keeps nothing more. */
export async function recordTip(input: RecordTipInput): Promise<void> {
  const currency = await currencyOf();
  const amount = quantizeToCurrency(input.amount, currency);
  if (!(amount > 0)) return;
  const now = input.now ?? new Date();
  const [sale] = await db.select({ id: sales._id, number: sales.number, locationId: sales.locationId, sessionId: sales.registerSessionId }).from(sales).where(eq(sales._id, input.saleId)).limit(1);
  if (!sale) throw new NotFoundError("Sale");
  const cash = input.method === "cash";
  let cashEvent: string | null = null;
  try {
    await withTransaction("restaurant.tips.record", async (tx) => {
      const [already] = await tx.select({ id: rstTips._id }).from(rstTips).where(eq(rstTips.saleId, sale.id)).limit(1);
      if (already) return;
      await tx.insert(rstTips).values({
        _id: newId(),
        saleId: sale.id,
        draftId: input.draftId,
        locationId: sale.locationId,
        staffId: input.staffId,
        amount,
        method: input.method,
        registerSessionId: cash ? (sale.sessionId ?? null) : null,
      });
      if (cash && sale.sessionId) {
        const requestId = `tip-${sale.id}`;
        const outcome = await appendCashEvent(tx, sale.sessionId, { kind: "in", amount, reason: `Tip · ${sale.number}`, by: input.by, at: now, saleId: sale.id, requestId });
        if (outcome === "added") cashEvent = `${sale.sessionId}:${requestId}`;
      }
    });
  } catch (error) {
    if (uniqueClashOf(error) === "rst_tips_sale_key") return;
    throw error;
  }
  if (cashEvent) await postEventSafely("register_cash_event", cashEvent);
  await postEventSafely("rst_tip", sale.id);
}

// ---------------------------------------------------------------------------------------------
// Owed, paid, the report

interface TipWindow {
  from: Date | null;
  to: Date | null;
  locationIds: readonly string[] | null;
}

async function earnedTipsByStaff(executor: Executor, window?: TipWindow): Promise<Map<string, number>> {
  const where: SQL[] = [isNull(rstTips.voidedAt)];
  if (window?.from) where.push(gte(rstTips.createdAt, window.from));
  if (window?.to) where.push(lt(rstTips.createdAt, window.to));
  if (window?.locationIds) where.push(window.locationIds.length ? inArray(rstTips.locationId, [...window.locationIds]) : sql`false`);
  const rows = await executor
    .select({ staffId: rstTips.staffId, total: sql<string>`coalesce(sum(${rstTips.amount}), 0)` })
    .from(rstTips)
    .where(and(...where))
    .groupBy(rstTips.staffId);
  return new Map(rows.map((row) => [row.staffId, Number(row.total)]));
}

async function paidTipsByStaff(executor: Executor, window?: TipWindow): Promise<Map<string, number>> {
  const where: SQL[] = [eq(rstTipPayouts.status, "paid")];
  if (window?.from) where.push(gte(rstTipPayouts.paidAt, window.from));
  if (window?.to) where.push(lt(rstTipPayouts.paidAt, window.to));
  if (window?.locationIds) where.push(window.locationIds.length ? inArray(rstTipPayouts.locationId, [...window.locationIds]) : sql`false`);
  const rows = await executor
    .select({ staffId: rstTipPayouts.staffId, total: sql<string>`coalesce(sum(${rstTipPayouts.amount}), 0)` })
    .from(rstTipPayouts)
    .where(and(...where))
    .groupBy(rstTipPayouts.staffId);
  return new Map(rows.map((row) => [row.staffId, Number(row.total)]));
}

/** What one person is owed now (earned − paid, all time). */
export async function owedTo(staffId: string, executor: Executor = db): Promise<number> {
  const currency = await currencyOf();
  const [earned, paid] = await Promise.all([earnedTipsByStaff(executor), paidTipsByStaff(executor)]);
  return quantizeToCurrency((earned.get(staffId) ?? 0) - (paid.get(staffId) ?? 0), currency);
}

export interface TipsByStaffRow {
  staffId: string;
  staffName: string;
  earned: number;
  paid: number;
  owed: number;
}

async function rowsOf(earnedIn: Map<string, number>, paidIn: Map<string, number>, earnedAll: Map<string, number>, paidAll: Map<string, number>, currency: string): Promise<TipsByStaffRow[]> {
  const ids = [...new Set([...earnedIn.keys(), ...paidIn.keys(), ...earnedAll.keys(), ...paidAll.keys()])];
  const names = await namesOf(ids);
  const q = (value: number) => quantizeToCurrency(value, currency);
  return ids.map((staffId) => ({
    staffId,
    staffName: names.get(staffId) ?? "",
    earned: q(earnedIn.get(staffId) ?? 0),
    paid: q(paidIn.get(staffId) ?? 0),
    owed: q((earnedAll.get(staffId) ?? 0) - (paidAll.get(staffId) ?? 0)),
  }));
}

/** Who is owed tips now, for "Pay tips": every person with tips earned or paid, most owed first. */
export async function tipBalancesOwed(actor: Pick<TabActor, "operator">): Promise<{ rows: TipsByStaffRow[]; currency: string }> {
  if (!mayDo(actor.operator, PAYOUT_RIGHT)) throw new AuthorizationError("You cannot pay out tips");
  const currency = await currencyOf();
  const [earned, paid] = await Promise.all([earnedTipsByStaff(db), paidTipsByStaff(db)]);
  const rows = await rowsOf(earned, paid, earned, paid, currency);
  return { rows: rows.filter((row) => row.owed > 0).sort((a, b) => b.owed - a.owed || a.staffName.localeCompare(b.staffName)), currency };
}

export interface TipsReportQuery {
  from?: Date | null;
  to?: Date | null;
  locationId?: string | null;
}

/** The tips-by-staff report: tips earned and paid in the window (at the branch asked, else the reader's), and owed now. */
export async function tipsReport(
  actor: Pick<TabActor, "operator">,
  query: TipsReportQuery = {},
): Promise<{ rows: TipsByStaffRow[]; totals: { earned: number; paid: number; owed: number }; currency: string }> {
  if (!REPORT_RIGHTS.some((key) => mayDo(actor.operator, key))) throw new AuthorizationError("You cannot read the tips report");
  const currency = await currencyOf();
  const scope = scopeOfActor(actor);
  const asked = query.locationId ? String(query.locationId).trim().toLowerCase() : "";
  if (asked && (!isId(asked) || !canAccessLocation(scope, asked))) throw new NotFoundError("Location");
  if (query.from && query.to && query.from >= query.to) throw new ValidationError({ to: ["The end comes after the start"] });
  const window: TipWindow = { from: query.from ?? null, to: query.to ?? null, locationIds: asked ? [asked] : scope.locationIds };
  const [earnedIn, paidIn, earnedAll, paidAll] = await Promise.all([earnedTipsByStaff(db, window), paidTipsByStaff(db, window), earnedTipsByStaff(db), paidTipsByStaff(db)]);
  const shown = new Set([...earnedIn.keys(), ...paidIn.keys()]);
  const rows = (await rowsOf(earnedIn, paidIn, earnedAll, paidAll, currency)).filter((row) => shown.has(row.staffId));
  rows.sort((a, b) => b.earned - a.earned || a.staffName.localeCompare(b.staffName));
  const sum = (pick: (row: TipsByStaffRow) => number) => quantizeToCurrency(rows.reduce((total, row) => total + pick(row), 0), currency);
  return { rows, totals: { earned: sum((row) => row.earned), paid: sum((row) => row.paid), owed: sum((row) => row.owed) }, currency };
}

// ---------------------------------------------------------------------------------------------
// Paying out

export interface TipPayoutView {
  id: string;
  locationId: string;
  locationName: string;
  staffId: string;
  staffName: string;
  amount: number;
  registerSessionId: string | null;
  note: string | null;
  status: "paid" | "void";
  paidBy: string;
  paidByName: string;
  paidAt: Date;
  voidedAt: Date | null;
  voidReason: string | null;
}

type PayoutRow = typeof rstTipPayouts.$inferSelect;

async function viewsOf(rows: readonly PayoutRow[]): Promise<TipPayoutView[]> {
  const names = await namesOf(rows.flatMap((row) => [row.staffId, row.paidBy]));
  const places = rows.length ? await db.select({ id: locations._id, name: locations.name }).from(locations).where(inArray(locations._id, [...new Set(rows.map((row) => row.locationId))])) : [];
  const placeNames = new Map(places.map((place) => [place.id, place.name]));
  return rows.map((row) => ({
    id: row._id,
    locationId: row.locationId,
    locationName: placeNames.get(row.locationId) ?? "",
    staffId: row.staffId,
    staffName: names.get(row.staffId) ?? "",
    amount: Number(row.amount),
    registerSessionId: row.registerSessionId ?? null,
    note: row.note ?? null,
    status: row.status,
    paidBy: row.paidBy,
    paidByName: names.get(row.paidBy) ?? "",
    paidAt: row.paidAt,
    voidedAt: row.voidedAt ?? null,
    voidReason: row.voidReason ?? null,
  }));
}

export interface PayTipsInput {
  staffId: string;
  amount: number;
  /** The drawer's open session the cash comes out of (the till's); without one, `locationId` names the branch. */
  registerSessionId?: string | null;
  locationId?: string | null;
  note?: string | null;
  clientRequestId: string;
}

/** 409 TIP_PAYOUT_OVER_OWED: the payout is more than the person is owed. */
function tipsOverOwed(owed: number, currency: string): ConflictError {
  const error = new ConflictError(`That is more than they are owed in tips (${owed} ${currency})`, { owed });
  (error as { code?: string }).code = "TIP_PAYOUT_OVER_OWED";
  return error;
}

/** Pays a staff member tips they are owed: the payout and the drawer's cash-out in one transaction, then the journals. */
export async function payTips(actor: TabActor, input: PayTipsInput, options: { now?: Date } = {}): Promise<{ payout: TipPayoutView; replayed: boolean; owed: number }> {
  if (!mayDo(actor.operator, PAYOUT_RIGHT)) throw new AuthorizationError("You cannot pay out tips");
  const now = options.now ?? new Date();
  const key = String(input.clientRequestId ?? "").trim();
  if (!REQUEST_KEY.test(key)) throw new ValidationError({ clientRequestId: ["Send the payout's request key"] });
  const staffId = String(input.staffId ?? "").trim().toLowerCase();
  if (!staffId) throw new ValidationError({ staffId: ["Choose who the tips are paid to"] });
  const currency = await currencyOf();
  const amount = quantizeToCurrency(Number(input.amount), currency);
  if (!(amount > 0)) throw new ValidationError({ amount: ["Enter an amount more than zero"] });

  const [replay] = await db.select().from(rstTipPayouts).where(eq(rstTipPayouts.clientRequestId, key)).limit(1);
  if (replay) {
    if (replay.staffId !== staffId || Math.abs(Number(replay.amount) - amount) > 1e-9) throw new ConflictError("This request key was used for another tip payout");
    return { payout: (await viewsOf([replay]))[0]!, replayed: true, owed: await owedTo(staffId) };
  }
  if (staffId === actor.operator.id && !actor.operator.isOwner) throw new AuthorizationError("Someone else pays out your own tips");
  const [person] = await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(eq(users.id, staffId)).limit(1);
  if (!person) throw new NotFoundError("Staff member");

  const scope = scopeOfActor(actor);
  const sessionId = String(input.registerSessionId ?? "").trim().toLowerCase() || null;
  const [session] = sessionId
    ? await db.select({ id: registerSessions._id, status: registerSessions.status, locationId: registerSessions.locationId }).from(registerSessions).where(eq(registerSessions._id, sessionId)).limit(1)
    : [];
  if (sessionId && !session) throw new NotFoundError("Register session");
  if (session && session.status !== "open") throw new ConflictError("This drawer is closed: choose an open drawer and try again");
  const locationId = session ? String(session.locationId) : String(input.locationId ?? "").trim().toLowerCase();
  if (!isId(locationId)) throw new ValidationError({ locationId: ["Choose the branch paying the tips"] });
  if (!canAccessLocation(scope, locationId)) throw new NotFoundError("Location");
  const note = textOrNull(input.note, 300);
  const personName = person.name || person.email || "";
  const id = newId();

  let owedAfter = 0;
  try {
    await withTransaction("restaurant.tips.payout", async (tx) => {
      // One payout per person at a time: their row of the users table is the guard.
      await tx.select({ id: users.id }).from(users).where(eq(users.id, staffId)).for("update");
      const owed = await owedTo(staffId, tx);
      if (amount > owed + 1e-9) throw tipsOverOwed(Math.max(0, owed), currency);
      await tx.insert(rstTipPayouts).values({ _id: id, locationId, staffId, amount, registerSessionId: session ? session.id : null, note, status: "paid", paidBy: actor.operator.id, paidAt: now, clientRequestId: key });
      if (session) {
        const outcome = await appendCashEvent(tx, session.id, { kind: "out", amount, reason: `Tips paid to ${personName}`.slice(0, 300), by: actor.operator.id, at: now, requestId: `tip_${id}` });
        if (outcome === "closed") throw new ConflictError("This drawer was closed meanwhile: choose an open drawer and try again");
      }
      await auditInTransaction(tx, actor.audit, {
        action: "CREATE",
        resource: "tipPayout",
        resourceId: id,
        resourceName: personName,
        changes: { summary: `Tips paid to ${personName}: ${amount} ${currency}${session ? " from the drawer" : ""}` },
        metadata: { staffId, amount, currency, locationId, ...(session ? { registerSessionId: session.id } : {}), owedBefore: owed },
      } as never);
      owedAfter = quantizeToCurrency(owed - amount, currency);
    });
  } catch (error) {
    if (uniqueClashOf(error) === "rst_tip_payouts_client_request_id_key") return payTips(actor, input, options);
    throw error;
  }
  if (session) await postEventSafely("register_cash_event", `${session.id}:tip_${id}`);
  await postEventSafely("rst_tip_payout", id);
  const [row] = await db.select().from(rstTipPayouts).where(eq(rstTipPayouts._id, id)).limit(1);
  return { payout: (await viewsOf([row!]))[0]!, replayed: false, owed: owedAfter };
}

/** Voids a payout made by mistake: the person is owed it again, its cash goes back into its drawer while that is open, its journal is reversed. */
export async function voidTipPayout(actor: TabActor, payoutId: string, input: { reason: string }, options: { now?: Date } = {}): Promise<{ payout: TipPayoutView; replayed: boolean; cashBack: "drawer" | "branch" }> {
  if (!mayDo(actor.operator, PAYOUT_RIGHT)) throw new AuthorizationError("You cannot void tip payouts");
  const reason = textOrNull(input.reason, 300);
  if (!reason) throw new ValidationError({ reason: ["Say why the payout is voided"] });
  const now = options.now ?? new Date();
  const [row] = await db.select().from(rstTipPayouts).where(eq(rstTipPayouts._id, String(payoutId).toLowerCase())).limit(1);
  if (!row || !canAccessLocation(scopeOfActor(actor), row.locationId)) throw new NotFoundError("Tip payout");
  if (row.staffId === actor.operator.id && !actor.operator.isOwner) throw new AuthorizationError("Someone else voids a payout made to you");
  if (row.status === "void") return { payout: (await viewsOf([row]))[0]!, replayed: true, cashBack: "branch" };
  let cashBack: "drawer" | "branch" = "branch";
  let cashEvent: string | null = null;
  await withTransaction("restaurant.tips.payout.void", async (tx) => {
    const [claimed] = await tx
      .update(rstTipPayouts)
      .set({ status: "void", voidedAt: now, voidedBy: actor.operator.id, voidReason: reason, updatedAt: now })
      .where(and(eq(rstTipPayouts._id, row._id), eq(rstTipPayouts.status, "paid")))
      .returning({ id: rstTipPayouts._id });
    if (!claimed) return;
    if (row.registerSessionId) {
      const requestId = `tip_void_${row._id}`;
      const outcome = await appendCashEvent(tx, row.registerSessionId, { kind: "in", amount: Number(row.amount), reason: `Tip payout voided: ${reason}`.slice(0, 300), by: actor.operator.id, at: now, requestId });
      if (outcome !== "closed") {
        cashBack = "drawer";
        cashEvent = `${row.registerSessionId}:${requestId}`;
      }
    }
    await auditInTransaction(tx, actor.audit, { action: "UPDATE", resource: "tipPayout", resourceId: row._id, changes: { summary: `Tip payout voided: ${reason}` }, metadata: { event: "void", cashBack } } as never);
  });
  if (cashEvent) await postEventSafely("register_cash_event", cashEvent);
  await postEventSafely("rst_tip_payout", row._id);
  const [after] = await db.select().from(rstTipPayouts).where(eq(rstTipPayouts._id, row._id)).limit(1);
  return { payout: (await viewsOf([after!]))[0]!, replayed: false, cashBack };
}

/** A person's payouts (or everyone's), newest first. */
export async function listTipPayouts(actor: Pick<TabActor, "operator">, query: { staffId?: string | null; limit?: number } = {}): Promise<{ payouts: TipPayoutView[] }> {
  if (!REPORT_RIGHTS.some((key) => mayDo(actor.operator, key))) throw new AuthorizationError("You cannot read tip payouts");
  const scope = scopeOfActor(actor);
  const where: SQL[] = [];
  if (query.staffId) where.push(eq(rstTipPayouts.staffId, String(query.staffId).toLowerCase()));
  if (scope.locationIds) where.push(scope.locationIds.length ? inArray(rstTipPayouts.locationId, [...scope.locationIds]) : sql`false`);
  const rows = await db
    .select()
    .from(rstTipPayouts)
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(rstTipPayouts.paidAt), desc(rstTipPayouts._id))
    .limit(Math.min(Math.max(1, query.limit ?? 50), 200));
  return { payouts: await viewsOf(rows) };
}

// ---------------------------------------------------------------------------------------------
// Journals and the sale's void

const tipsPayable = { systemKey: "tips_payable" } as const;
const inTransit = { systemKey: "cash_in_transit" } as const;

/** A sale's tip: Dr the tender's account (cash: cash in transit, the cash-in moved it into the drawer) / Cr Tips payable; reversed when the sale is voided. */
registerAccountingEvent("rst_tip", async (saleId, ctx) => {
  const [tip] = await db.select().from(rstTips).where(eq(rstTips.saleId, saleId)).limit(1);
  if (!tip) return { journals: [] };
  const amount = quantizeToCurrency(Number(tip.amount), ctx.currency);
  const debit = tip.method === "cash" ? inTransit : ctx.accounts.tender(tip.method as never, tip.locationId);
  const key = `rst_tip:${saleId}`;
  const journal: JournalDraft = {
    key,
    date: tip.createdAt,
    source: { kind: "sale", id: saleId },
    memo: "Tip",
    locationId: tip.locationId,
    lines: [
      { account: debit, debit: amount, locationId: tip.locationId },
      { account: tipsPayable, credit: amount, locationId: tip.locationId },
    ],
  };
  return { journals: [journal], ...(tip.voidedAt ? { reversals: [{ ofKey: key, date: tip.voidedAt, memo: "Tip voided with its sale" }] } : {}) };
});

/** A tip payout: Dr Tips payable / Cr cash in transit (out of a drawer) or the branch's cash; reversed when voided. */
registerAccountingEvent("rst_tip_payout", async (payoutId, ctx) => {
  const [payout] = await db.select().from(rstTipPayouts).where(eq(rstTipPayouts._id, payoutId)).limit(1);
  if (!payout) return { journals: [] };
  const amount = quantizeToCurrency(Number(payout.amount), ctx.currency);
  const credit = payout.registerSessionId ? inTransit : ctx.accounts.cash(payout.locationId);
  const key = `rst_tip_payout:${payoutId}`;
  const journal: JournalDraft = {
    key,
    date: payout.paidAt,
    source: { kind: "register_session", id: payout.registerSessionId ?? null, ref: null },
    memo: "Tips paid out",
    locationId: payout.locationId,
    lines: [
      { account: tipsPayable, debit: amount, locationId: payout.locationId },
      { account: credit, credit: amount, locationId: payout.locationId },
    ],
  };
  return { journals: [journal], ...(payout.voidedAt ? { reversals: [{ ofKey: key, date: payout.voidedAt, memo: "Tip payout voided" }] } : {}) };
});

/** RST8: a sale's service charge lines move their net from sales revenue to service charge income. */
function serviceChargeJournals(saleId: string, ctx: PostingContext): Promise<JournalDraft[]> {
  return serviceChargeJournalsOf(saleId, ctx);
}
try {
  extendAccountingEvent("sale", serviceChargeJournals);
} catch (error) {
  console.error("Restaurant: the service charge journal could not join the sale event", error);
}

async function serviceChargeJournalsOf(saleId: string, ctx: PostingContext): Promise<JournalDraft[]> {
  const ids = await serviceChargeProductIds();
  if (ids.size === 0) return [];
  const [sale] = await db.select({ id: sales._id, locationId: sales.locationId, createdAt: sales.createdAt, status: sales.status, voidedAt: sales.voidedAt }).from(sales).where(eq(sales._id, saleId)).limit(1);
  if (!sale) return [];
  const lines = await db.select({ amount: saleLines.amount, saleDiscount: saleLines.saleDiscount }).from(saleLines).where(and(eq(saleLines.saleId, saleId), inArray(saleLines.productId, [...ids])));
  const net = quantizeToCurrency(lines.reduce((sum, line) => sum + Number(line.amount) - Number(line.saleDiscount ?? 0), 0), ctx.currency);
  if (!(net > 0)) return [];
  const moved = (key: string, date: Date, back: boolean): JournalDraft => ({
    key,
    date,
    source: { kind: "sale", id: saleId },
    memo: back ? "Service charge, sale voided" : "Service charge",
    locationId: sale.locationId,
    lines: [
      { account: { systemKey: back ? "service_charge_income" : "sales_revenue" }, debit: net, locationId: sale.locationId },
      { account: { systemKey: back ? "sales_revenue" : "service_charge_income" }, credit: net, locationId: sale.locationId },
    ],
  });
  return [
    moved(`rst_service_charge:${saleId}`, sale.createdAt, false),
    ...(sale.status === "voided" && sale.voidedAt ? [moved(`rst_service_charge_void:${saleId}`, new Date(sale.voidedAt), true)] : []),
  ];
}

registerSaleHooks({
  name: "restaurant-tips",
  onVoid: {
    inTransaction: async ({ sale, tx, now }) => {
      await tx.update(rstTips).set({ voidedAt: now, updatedAt: now }).where(and(eq(rstTips.saleId, String(sale._id)), isNull(rstTips.voidedAt)));
    },
    afterCommit: async ({ sale }) => {
      await postEventSafely("rst_tip", String(sale._id));
    },
  },
});
