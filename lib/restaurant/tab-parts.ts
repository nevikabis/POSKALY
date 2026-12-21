import "server-only";

import { and, asc, eq, sql } from "drizzle-orm";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { auditInTransaction } from "@/lib/audit";
import { newId } from "@/lib/ids";
import { allocateMoney, quantizeToCurrency } from "@/lib/intl/money";
import { db } from "@/lib/pg/client";
import { rstTabParts, saleDraftLines, users } from "@/lib/pg/schema";
import { sqlState, withTransaction } from "@/lib/pg/transaction";
import type { PosActor } from "@/lib/pos/pos-actor";
import type { TenderInput } from "@/lib/sales/sale-types";
import { getSettingsLean } from "@/lib/settings/settings-store";
import type { TabActor } from "./restaurant-actor";
import { RESTAURANT_LIMITS } from "./restaurant-values";
import { tabBill } from "./tab-bill";
import { assertNoLiveParts, payTabSale } from "./tab-pay";
import { onceByKey, recordTabRequest, tabRequestKeyOf } from "./tab-requests";
import { assertMay, claimTab, emitTabUpdated, readTab, requireOwnedTabAt, requireTab, TABS_RIGHT, NO_TABS_RIGHT, versionOf, textOrNull, writerRegisterOf, type TabView } from "./tab-store";
import { TIP_METHODS } from "./tips";

/**
 * rst-t3: a tab's bill split (Posmic CG-47 D-500 tab parts, CG-17 D-463 seats, the group's "pay together"), in Posify's
 * terms.
 *
 * Parts: a part of an open tab's bill paid by amount ("500 now", one of N equal parts, a seat's bill), each with its own
 * tenders and request key, at the register that owns the tab (`rst_tab_parts`). Nothing is sold while parts are paid: the
 * part that brings the parts to the bill makes the tab's one sale with every live part's tenders (lib/restaurant/tab-pay.ts,
 * the service charge and the tips with it), and every live part then names the sale. A part is voided (its money given
 * back) only while the tab is open. Every part of one bill is taken in one drawer session (the sale's).
 *
 * Seats: a line's seat is `extensions.seat` (1 to the guests; none: shared by the table). A seat's bill is its lines' part
 * of the bill (shared lines split evenly over the seats), and paying a seat is a part of that amount naming the seat
 * (Posmic makes the sale at the first seat and keeps each seat's bill as due; Posify pays seats as parts, one sale at the
 * end).
 *
 * Pay together: several open tabs paid with one set of tenders, one sale each, the tenders spread over the bills in order.
 */

const REQUEST_KEY = /^[A-Za-z0-9_-]{8,64}$/;

export interface TabPartTender {
  method: string;
  amount: number;
  reference: string | null;
}

export interface TabPartView {
  id: string;
  number: number;
  amount: number;
  tip: number;
  seat: number | null;
  tenders: TabPartTender[];
  status: "paid" | "void";
  takenAt: Date;
  takenBy: string | null;
  takenByName: string | null;
  registerId: string;
  voidedAt: Date | null;
  voidReason: string | null;
  saleId: string | null;
}

export interface TabPartsView {
  tabId: string;
  currency: string;
  /** The bill now (the tab open), or what the parts paid (paid). */
  billTotal: number;
  paid: number;
  remaining: number;
  tips: number;
  parts: TabPartView[];
  /** The seats already paid (by a part naming them). */
  paidSeats: number[];
  saleId: string | null;
}

type PartRow = typeof rstTabParts.$inferSelect;

function partView(row: PartRow & { takenByName?: string | null }): TabPartView {
  return {
    id: row._id,
    number: row.number,
    amount: Number(row.amount),
    tip: Number(row.tip),
    seat: row.seat ?? null,
    tenders: (row.tenders ?? []).map((tender) => ({ method: tender.method, amount: Number(tender.amount), reference: tender.reference ?? null })),
    status: row.status,
    takenAt: row.takenAt,
    takenBy: row.takenBy ?? null,
    takenByName: row.takenByName ?? null,
    registerId: row.registerId,
    voidedAt: row.voidedAt ?? null,
    voidReason: row.voidReason ?? null,
    saleId: row.saleId ?? null,
  };
}

async function partRows(tabId: string): Promise<TabPartView[]> {
  const rows = await db
    .select({ part: rstTabParts, takenByName: users.name })
    .from(rstTabParts)
    .leftJoin(users, eq(users.id, rstTabParts.takenBy))
    .where(eq(rstTabParts.draftId, tabId))
    .orderBy(asc(rstTabParts.number));
  return rows.map((row) => partView({ ...row.part, takenByName: row.takenByName }));
}

export { assertNoLiveParts, liveTabPartCount } from "./tab-pay";

async function partsViewOf(actor: Pick<TabActor, "operator">, tab: TabView): Promise<TabPartsView> {
  const parts = await partRows(tab.id);
  const live = parts.filter((part) => part.status === "paid");
  const saleId = live.find((part) => part.saleId)?.saleId ?? null;
  const settings = await getSettingsLean();
  const fallback = settings.general?.defaultCurrency || "USD";
  const paidSeats = [...new Set(live.map((part) => part.seat).filter((seat): seat is number => seat !== null))];
  if (tab.status !== "open" || tab.lines.length === 0) {
    const paid = quantizeToCurrency(live.reduce((sum, part) => sum + part.amount, 0), fallback);
    return { tabId: tab.id, currency: fallback, billTotal: paid, paid, remaining: 0, tips: quantizeToCurrency(live.reduce((sum, part) => sum + part.tip, 0), fallback), parts, paidSeats, saleId };
  }
  const bill = await tabBill(actor, tab.id, {}, { settings });
  const paid = quantizeToCurrency(live.reduce((sum, part) => sum + part.amount, 0), bill.currency);
  return {
    tabId: tab.id,
    currency: bill.currency,
    billTotal: bill.totals.total,
    paid,
    remaining: quantizeToCurrency(Math.max(0, bill.totals.total - paid), bill.currency),
    tips: quantizeToCurrency(live.reduce((sum, part) => sum + part.tip, 0), bill.currency),
    parts,
    paidSeats,
    saleId,
  };
}

export async function tabParts(actor: Pick<TabActor, "operator">, tabId: string): Promise<TabPartsView> {
  assertMay(actor, TABS_RIGHT, NO_TABS_RIGHT);
  return partsViewOf(actor, await requireTab(actor, tabId));
}

/** "Split equally among N": what is left in N parts that add up exactly (the last takes the remainder). Pure. */
export function equalTabParts(remaining: number, count: number, currency: string): number[] {
  if (!Number.isInteger(count) || count < 1 || count > RESTAURANT_LIMITS.guests.max) throw new ValidationError({ count: [`Split among 1 to ${RESTAURANT_LIMITS.guests.max}`] });
  return allocateMoney(remaining, Array.from({ length: count }, () => 1), currency);
}

export interface PayTabPartInput {
  version: number;
  registerId: string;
  registerSessionId?: string | null;
  /** What this part pays of the bill (its tip apart); 0 closes the tab with the parts paid when they cover it. */
  amount: number;
  tip?: number | null;
  /** The seat this part pays for (its seat's bill). */
  seat?: number | null;
  /** This part's tenders: they pay `amount + tip` exactly; cash may be handed over above it (`tendered`). */
  tenders: Array<{ kind: string; amount: number; tendered?: number; reference?: string }>;
  clientRequestId: string;
  approval?: { userId: string; pin: string } | null;
  note?: string | null;
}

export interface PayTabPartResult {
  part: TabPartView | null;
  parts: TabPartsView;
  tab: TabView;
  /** The tab's sale id, made by the part that paid the rest; null while parts are left. */
  saleId: string | null;
  saleNumber: string | null;
  change: number;
  replayed: boolean;
}

function moneyOf(value: unknown, field: string, currency: string, positive = false): number {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || (positive && number <= 0)) throw new ValidationError({ [field]: [positive ? "Enter an amount more than zero" : "Enter an amount of 0 or more"] });
  return quantizeToCurrency(number, currency);
}

/** The tenders a part may use: the ways that hold no balance (cash, card, bKash, Nagad, bank, other). */
function partTenders(tenders: PayTabPartInput["tenders"], currency: string, enabled: readonly string[] | null): Array<TenderInput & { change: number }> {
  if (!Array.isArray(tenders) || tenders.length === 0 || tenders.length > 10) throw new ValidationError({ tenders: ["Choose how this part is paid"] });
  return tenders.map((tender, index) => {
    if (!(TIP_METHODS as readonly string[]).includes(tender.kind)) throw new ValidationError({ [`tenders.${index}.kind`]: ["A part is paid by cash, card or another way that holds no balance"] });
    if (enabled && !enabled.includes(tender.kind)) throw new ValidationError({ [`tenders.${index}.kind`]: ["This way to pay is switched off"] });
    const amount = moneyOf(tender.amount, `tenders.${index}.amount`, currency, true);
    const tendered = tender.tendered === undefined || tender.tendered === null ? amount : moneyOf(tender.tendered, `tenders.${index}.tendered`, currency);
    if (tendered < amount || (tendered > amount && tender.kind !== "cash")) throw new ValidationError({ [`tenders.${index}.tendered`]: ["Only cash is handed over above what it pays"] });
    const reference = typeof tender.reference === "string" && tender.reference.trim() ? tender.reference.trim().slice(0, 120) : undefined;
    return { kind: tender.kind as TenderInput["kind"], amount, ...(reference ? { reference } : {}), change: quantizeToCurrency(tendered - amount, currency) };
  });
}

function enabledTendersOf(settings: unknown): string[] | null {
  const tenders = (settings as { tenders?: { enabled?: unknown } })?.tenders;
  return Array.isArray(tenders?.enabled) ? (tenders.enabled as string[]) : null;
}

async function partByKey(actor: Pick<TabActor, "operator">, tabId: string, key: string): Promise<PayTabPartResult | null> {
  const [row] = await db.select().from(rstTabParts).where(and(eq(rstTabParts.draftId, tabId), eq(rstTabParts.requestKey, key))).limit(1);
  if (!row) return null;
  const tab = await requireTab(actor, tabId);
  const parts = await partsViewOf(actor, tab);
  return { part: parts.parts.find((part) => part.id === row._id) ?? null, parts, tab, saleId: row.saleId ?? null, saleNumber: null, change: 0, replayed: true };
}

/** Pays a part of a tab's bill; the part that pays the rest makes the tab's sale. */
export async function payTabPart(actor: TabActor, pos: PosActor, tabId: string, input: PayTabPartInput, options: { now?: Date } = {}): Promise<PayTabPartResult> {
  assertMay(actor, TABS_RIGHT, NO_TABS_RIGHT);
  const id = String(tabId ?? "").toLowerCase();
  const key = typeof input.clientRequestId === "string" ? input.clientRequestId.trim() : "";
  if (!REQUEST_KEY.test(key)) throw new ValidationError({ clientRequestId: ["A part's payment needs its request key"] });
  const replay = await partByKey(actor, id, key);
  if (replay) return replay;
  const version = versionOf(input.version);
  const tab = await requireOwnedTabAt(actor, id, version);
  if (tab.lines.length === 0) throw new ValidationError("Nothing is on the tab yet");
  const settings = await getSettingsLean();
  const currency = settings.general?.defaultCurrency || "USD";
  const amount = moneyOf(input.amount, "amount", currency);
  const closing = amount === 0;
  const tip = input.tip ? moneyOf(input.tip, "tip", currency) : 0;
  if (closing && ((input.tenders ?? []).length > 0 || tip > 0)) throw new ValidationError({ amount: ["Closing with the parts paid takes no payment"] });
  const tenders = closing ? [] : partTenders(input.tenders, currency, enabledTendersOf(settings));
  const pays = quantizeToCurrency(tenders.reduce((sum, tender) => sum + tender.amount, 0), currency);
  if (pays !== quantizeToCurrency(amount + tip, currency)) throw new ValidationError({ tenders: [`This part's ways to pay come to ${quantizeToCurrency(amount + tip, currency)}`] });
  const seat = input.seat === undefined || input.seat === null ? null : Number(input.seat);
  if (seat !== null && (!Number.isInteger(seat) || seat < 1 || seat > RESTAURANT_LIMITS.guests.max)) throw new ValidationError({ seat: ["Choose a seat"] });
  const sessionId = input.registerSessionId ? String(input.registerSessionId).toLowerCase() : null;

  const existing = await db.select().from(rstTabParts).where(and(eq(rstTabParts.draftId, tab.id), eq(rstTabParts.status, "paid"))).orderBy(asc(rstTabParts.number));
  if (seat !== null && existing.some((row) => row.seat === seat)) throw new ConflictError(`Seat ${seat} is paid already`, { seat });
  const bill = await tabBill(actor, tab.id, {}, { settings });
  const paid = quantizeToCurrency(existing.reduce((sum, row) => sum + Number(row.amount), 0), currency);
  const remaining = quantizeToCurrency(bill.totals.total - paid, currency);
  if (closing && (existing.length === 0 || remaining !== 0)) throw new ValidationError({ amount: [existing.length === 0 ? "Enter an amount above 0" : `${remaining} is left to pay`] });
  if (!closing && remaining <= 0) throw new ConflictError("The parts paid already cover the bill: void a part to change it", { remaining });
  if (amount > remaining) throw new ValidationError({ amount: [`At most ${remaining} is left to pay`] });
  if (existing.some((row) => (row.registerSessionId ?? null) !== sessionId)) throw new ConflictError("A part of this bill was taken in another drawer session: void it and take it again here");
  const now = options.now ?? new Date();
  const stored = tenders.map((tender) => ({ method: tender.kind, amount: tender.amount, reference: tender.reference ?? null }));
  const change = quantizeToCurrency(tenders.reduce((sum, tender) => sum + tender.change, 0), currency);
  const row = (number: number, saleId: string | null) => ({
    _id: newId(),
    draftId: tab.id,
    locationId: tab.locationId,
    number,
    amount,
    tip,
    billTotal: bill.totals.total,
    seat,
    tenders: stored,
    registerId: input.registerId,
    registerSessionId: sessionId,
    requestKey: key,
    status: "paid" as const,
    takenBy: actor.operator.id,
    takenAt: now,
    saleId,
    createdAt: now,
  });
  const nextNumber = async (executor: Pick<typeof db, "select">) => {
    const [latest] = await executor.select({ n: sql<number>`coalesce(max(${rstTabParts.number}), 0)::int` }).from(rstTabParts).where(eq(rstTabParts.draftId, tab.id));
    return (latest?.n ?? 0) + 1;
  };

  if (amount < remaining) {
    let number = 0;
    try {
      await withTransaction("restaurant.tab.part", async (tx) => {
        await claimTab(tx, tab.id, version, actor, now);
        number = await nextNumber(tx);
        await tx.insert(rstTabParts).values(row(number, null));
        await auditInTransaction(tx, actor.audit, {
          action: "UPDATE",
          resource: "restaurantTab",
          resourceId: tab.id,
          resourceName: tab.label,
          metadata: { event: "part_paid", number, amount, tip, seat, tenders: stored.map((tender) => ({ method: tender.method, amount: tender.amount })), remaining: quantizeToCurrency(remaining - amount, currency) },
        } as never);
        await emitTabUpdated(tx, tab, now);
      });
    } catch (error) {
      if (sqlState(error) === "23505") {
        const again = await partByKey(actor, tab.id, key);
        if (again) return again;
      }
      throw error;
    }
    const after = (await readTab(tab.id))!;
    const parts = await partsViewOf(actor, after);
    return { part: parts.parts.find((part) => part.number === number) ?? null, parts, tab: after, saleId: null, saleNumber: null, change, replayed: false };
  }

  // The last part: the tab's sale with every live part's tenders and this one's, the tips together.
  const earlier: TenderInput[] = existing.flatMap((entry) => (entry.tenders ?? []).map((tender) => ({ kind: tender.method as TenderInput["kind"], amount: Number(tender.amount), ...(tender.reference ? { reference: tender.reference } : {}) })));
  const mine: TenderInput[] = tenders.map(({ change: _change, ...tender }) => tender);
  const tips = quantizeToCurrency(existing.reduce((sum, entry) => sum + Number(entry.tip), 0) + tip, currency);
  const result = await payTabSale(
    pos,
    tab.id,
    {
      version,
      billTotal: bill.totals.total,
      registerId: input.registerId,
      registerSessionId: sessionId,
      lines: [],
      tenders: [...earlier, ...mine],
      ...(tips > 0 ? { tip: tips } : {}),
      clientRequestId: key,
      approval: input.approval ?? null,
      note: input.note ?? null,
    },
    { now, parts: true },
  );
  const saleId = String(result.sale._id);
  if (!result.replayed) {
    await withTransaction("restaurant.tab.parts.sale", async (tx) => {
      if (!closing) await tx.insert(rstTabParts).values(row(await nextNumber(tx), saleId));
      await tx.update(rstTabParts).set({ saleId }).where(and(eq(rstTabParts.draftId, tab.id), eq(rstTabParts.status, "paid")));
      await auditInTransaction(tx, actor.audit, { action: "UPDATE", resource: "restaurantTab", resourceId: tab.id, resourceName: tab.label, metadata: { event: "parts_paid", saleId, parts: existing.length + 1, total: bill.totals.total, tips } } as never);
    });
  }
  const after = (await readTab(tab.id))!;
  const parts = await partsViewOf(actor, after);
  const part = parts.parts.find((entry) => entry.status === "paid" && entry.saleId === saleId && entry.amount === amount && !closing) ?? null;
  return { part, parts, tab: after, saleId, saleNumber: result.sale.number, change, replayed: result.replayed };
}

/** Voids a part paid by mistake (its money given back), while the tab is open; a reason is required. */
export async function voidTabPart(actor: TabActor, tabId: string, partId: string, input: { reason: string; version: number }, options: { now?: Date } = {}): Promise<{ parts: TabPartsView; tab: TabView }> {
  assertMay(actor, TABS_RIGHT, NO_TABS_RIGHT);
  const reason = textOrNull(input.reason, 500);
  if (!reason) throw new ValidationError({ reason: ["Say why the part is voided"] });
  const version = versionOf(input.version);
  const tab = await requireOwnedTabAt(actor, String(tabId).toLowerCase(), version);
  const [row] = await db.select().from(rstTabParts).where(and(eq(rstTabParts._id, String(partId).toLowerCase()), eq(rstTabParts.draftId, tab.id))).limit(1);
  if (!row) throw new NotFoundError("Part");
  if (row.saleId) throw new ConflictError("This part paid the tab's sale: void or return the sale instead");
  const now = options.now ?? new Date();
  if (row.status === "paid") {
    await withTransaction("restaurant.tab.part.void", async (tx) => {
      await claimTab(tx, tab.id, version, actor, now);
      await tx.update(rstTabParts).set({ status: "void", voidedAt: now, voidedBy: actor.operator.id, voidReason: reason }).where(and(eq(rstTabParts._id, row._id), eq(rstTabParts.status, "paid")));
      await auditInTransaction(tx, actor.audit, { action: "UPDATE", resource: "restaurantTab", resourceId: tab.id, resourceName: tab.label, metadata: { event: "part_voided", number: row.number, amount: Number(row.amount), reason } } as never);
      await emitTabUpdated(tx, tab, now);
    });
  }
  const after = (await readTab(tab.id))!;
  return { parts: await partsViewOf(actor, after), tab: after };
}

// ---------------------------------------------------------------------------------------------
// Seats

export interface SeatBillItem {
  lineId: string;
  name: string;
  qty: number;
  amount: number;
  shared: boolean;
}

export interface SeatBill {
  seat: number;
  amount: number;
  items: SeatBillItem[];
  status: "due" | "paid";
}

export interface SeatBillsView {
  tabId: string;
  currency: string;
  total: number;
  sharedSeats: number[];
  seats: SeatBill[];
}

/** The plain rule (pure): the seats' bills from the lines' amounts and the bill's total (Posmic `shareSeatBills`). */
export function shareSeatBills(params: {
  currency: string;
  total: number;
  lines: ReadonlyArray<{ lineId: string; name: string; qty: number; amount: number; seat: number | null }>;
  sharedSeats?: readonly number[] | null;
}): { sharedSeats: number[]; seats: Array<{ seat: number; amount: number; items: SeatBillItem[] }> } {
  const own = [...new Set(params.lines.map((line) => line.seat).filter((seat): seat is number => seat !== null))].sort((a, b) => a - b);
  const sharedSeats = params.sharedSeats && params.sharedSeats.length > 0 ? [...new Set(params.sharedSeats)].sort((a, b) => a - b) : own;
  const hasShared = params.lines.some((line) => line.seat === null);
  if (own.length === 0 && sharedSeats.length === 0) throw new ValidationError("Give the items their seats first");
  if (hasShared && sharedSeats.length === 0) throw new ValidationError({ sharedSeats: ["Choose the seats the shared items are split over"] });
  const seats = [...new Set([...own, ...(hasShared ? sharedSeats : [])])].sort((a, b) => a - b);
  const items = new Map<number, SeatBillItem[]>(seats.map((seat) => [seat, []]));
  const bases = new Map<number, number>(seats.map((seat) => [seat, 0]));
  for (const line of params.lines) {
    if (line.seat !== null) {
      items.get(line.seat)!.push({ lineId: line.lineId, name: line.name, qty: line.qty, amount: line.amount, shared: false });
      bases.set(line.seat, bases.get(line.seat)! + line.amount);
      continue;
    }
    const parts = allocateMoney(line.amount, sharedSeats.map(() => 1), params.currency);
    sharedSeats.forEach((seat, index) => {
      items.get(seat)!.push({ lineId: line.lineId, name: line.name, qty: line.qty, amount: parts[index]!, shared: true });
      bases.set(seat, bases.get(seat)! + parts[index]!);
    });
  }
  const amounts = allocateMoney(params.total, seats.map((seat) => quantizeToCurrency(bases.get(seat)!, params.currency)), params.currency);
  return { sharedSeats, seats: seats.map((seat, index) => ({ seat, amount: amounts[index]!, items: items.get(seat)! })) };
}

/** The seats' bills of an open tab: its lines' parts of the bill (tax and service charge spread by their amounts). */
export async function tabSeatBills(actor: Pick<TabActor, "operator">, tabId: string, options: { sharedSeats?: readonly number[] | null } = {}): Promise<SeatBillsView> {
  assertMay(actor, TABS_RIGHT, NO_TABS_RIGHT);
  const tab = await requireTab(actor, tabId);
  const view = await partsViewOf(actor, tab);
  const lines = tab.lines.filter((line) => line.status !== "void").map((line) => ({ lineId: line.id, name: line.name, qty: line.qty, amount: line.amount, seat: line.seat }));
  // What the seats share is the bill less the parts paid that named no seat.
  const unseatedPaid = quantizeToCurrency(view.parts.filter((part) => part.status === "paid" && part.seat === null).reduce((sum, part) => sum + part.amount, 0), view.currency);
  if (unseatedPaid > 0) throw new ConflictError("Part of this bill was paid by amount: pay the rest by amount, or void that part");
  const shared = shareSeatBills({ currency: view.currency, total: view.billTotal, lines, sharedSeats: options.sharedSeats ?? null });
  return {
    tabId: tab.id,
    currency: view.currency,
    total: view.billTotal,
    sharedSeats: shared.sharedSeats,
    seats: shared.seats.map((seat) => ({ ...seat, status: view.paidSeats.includes(seat.seat) ? "paid" : "due" })),
  };
}

/** Gives a tab's lines (not voided) their seats (null: shared by the table); the same key again answers the first answer. */
export async function setLineSeats(
  actor: TabActor,
  tabId: string,
  input: { version: number; lines: ReadonlyArray<{ lineId: string; seat: number | null }>; clientRequestId?: string | null },
  options: { now?: Date } = {},
): Promise<TabView> {
  assertMay(actor, TABS_RIGHT, NO_TABS_RIGHT);
  const key = tabRequestKeyOf(input.clientRequestId);
  const id = String(tabId).toLowerCase();
  const version = versionOf(input.version);
  return onceByKey(
    key,
    "seats",
    id,
    () => requireTab(actor, id),
    async () => {
      const now = options.now ?? new Date();
      const tab = await requireOwnedTabAt(actor, id, version);
      if (!Array.isArray(input.lines) || input.lines.length === 0) throw new ValidationError("Choose the items to seat");
      const top = tab.guests ?? RESTAURANT_LIMITS.guests.max;
      const asked = input.lines.map((entry) => {
        const line = tab.lines.find((candidate) => candidate.id === String(entry?.lineId ?? "").toLowerCase());
        if (!line) throw new NotFoundError("Item");
        if (line.status === "void") throw new ConflictError("This item is voided");
        const seat = entry.seat === null || entry.seat === undefined ? null : Number(entry.seat);
        if (seat !== null && (!Number.isInteger(seat) || seat < 1 || seat > top)) throw new ValidationError({ seat: [`Choose a seat from 1 to ${top}`] });
        return { lineId: line.id, seat };
      });
      return withTransaction("restaurant.tab.seats", async (tx) => {
        await claimTab(tx, tab.id, version, actor, now);
        for (const { lineId, seat } of asked) {
          await tx
            .update(saleDraftLines)
            .set({ extensions: seat === null ? sql`${saleDraftLines.extensions} - 'seat'` : sql`${saleDraftLines.extensions} || ${JSON.stringify({ seat })}::jsonb`, updatedAt: now })
            .where(and(eq(saleDraftLines._id, lineId), eq(saleDraftLines.draftId, tab.id)));
        }
        await emitTabUpdated(tx, tab, now);
        const answer = (await readTab(tab.id, tx))!;
        await recordTabRequest(tx, key, { kind: "seats", tabId: tab.id, registerId: writerRegisterOf(actor), answer });
        return answer;
      });
    },
  );
}

// ---------------------------------------------------------------------------------------------
// Pay together

export const TAB_GROUP_LIMITS = { tabs: { min: 2, max: 10 } } as const;

export interface TabGroupBill {
  currency: string;
  tabs: Array<{ tabId: string; label: string; version: number; total: number }>;
  total: number;
}

function groupIdsOf(ids: readonly unknown[]): string[] {
  const unique = [...new Set(ids.map((id) => String(id ?? "").trim().toLowerCase()).filter(Boolean))];
  if (unique.length < TAB_GROUP_LIMITS.tabs.min || unique.length > TAB_GROUP_LIMITS.tabs.max) throw new ValidationError({ tabIds: [`Choose ${TAB_GROUP_LIMITS.tabs.min} to ${TAB_GROUP_LIMITS.tabs.max} tabs`] });
  return unique;
}

/** The bills of several open tabs to pay together, at one branch, none paid in parts. */
export async function tabGroupBill(actor: Pick<TabActor, "operator">, tabIds: readonly unknown[]): Promise<TabGroupBill> {
  assertMay(actor, TABS_RIGHT, NO_TABS_RIGHT);
  const ids = groupIdsOf(tabIds);
  const settings = await getSettingsLean();
  const tabs = await Promise.all(ids.map((id) => requireTab(actor, id)));
  if (new Set(tabs.map((tab) => tab.locationId)).size > 1) throw new ValidationError({ tabIds: ["The tabs are at one branch"] });
  const entries = [];
  let currency = settings.general?.defaultCurrency || "USD";
  for (const tab of tabs) {
    await assertNoLiveParts(tab.id);
    const bill = await tabBill(actor, tab.id, {}, { settings });
    currency = bill.currency;
    entries.push({ tabId: tab.id, label: tab.label, version: bill.version, total: bill.totals.total });
  }
  return { currency, tabs: entries, total: quantizeToCurrency(entries.reduce((sum, entry) => sum + entry.total, 0), currency) };
}

/** The tenders spread over the bills in order: each bill filled from the tenders left, cash change on the last. Pure. */
export function planGroupTenders(bills: readonly number[], tenders: ReadonlyArray<{ kind: string; amount: number; reference?: string }>, currency: string): Array<Array<{ kind: string; amount: number; reference?: string }>> {
  const queue = tenders.map((tender) => ({ ...tender }));
  const total = quantizeToCurrency(bills.reduce((sum, bill) => sum + bill, 0), currency);
  const paying = quantizeToCurrency(queue.reduce((sum, tender) => sum + tender.amount, 0), currency);
  if (paying !== total) throw new ValidationError({ tenders: [`The ways to pay come to ${total}`] });
  return bills.map((bill) => {
    let left = quantizeToCurrency(bill, currency);
    const mine: Array<{ kind: string; amount: number; reference?: string }> = [];
    while (left > 0 && queue.length > 0) {
      const head = queue[0]!;
      const take = Math.min(head.amount, left);
      mine.push({ kind: head.kind, amount: quantizeToCurrency(take, currency), ...(head.reference ? { reference: head.reference } : {}) });
      head.amount = quantizeToCurrency(head.amount - take, currency);
      left = quantizeToCurrency(left - take, currency);
      if (head.amount <= 0) queue.shift();
    }
    return mine;
  });
}

/** Pays several tabs together: one sale per tab, the tenders spread over their bills; the same key again answers the sales made. */
export async function payTabGroup(
  actor: TabActor,
  pos: PosActor,
  input: { tabIds: string[]; registerId: string; registerSessionId?: string | null; tenders: Array<{ kind: string; amount: number; tendered?: number; reference?: string }>; clientRequestId: string },
): Promise<{ sales: Array<{ tabId: string; saleId: string; number: string; total: number }>; change: number }> {
  const key = String(input.clientRequestId ?? "").trim();
  if (!REQUEST_KEY.test(key) || key.length > 60) throw new ValidationError({ clientRequestId: ["Send the payment's request key"] });
  const group = await tabGroupBill(actor, input.tabIds);
  const settings = await getSettingsLean();
  const tenders = partTenders(input.tenders, group.currency, enabledTendersOf(settings));
  const change = quantizeToCurrency(tenders.reduce((sum, tender) => sum + tender.change, 0), group.currency);
  const plan = planGroupTenders(
    group.tabs.map((tab) => tab.total),
    tenders.map(({ change: _change, ...tender }) => tender),
    group.currency,
  );
  const sales = [];
  for (const [index, tab] of group.tabs.entries()) {
    await requireOwnedTabAt(actor, tab.tabId, tab.version);
    const result = await payTabSale(pos, tab.tabId, {
      version: tab.version,
      billTotal: tab.total,
      registerId: input.registerId,
      registerSessionId: input.registerSessionId ?? null,
      lines: [],
      tenders: plan[index]! as TenderInput[],
      clientRequestId: `${key}-${index + 1}`,
    });
    sales.push({ tabId: tab.tabId, saleId: String(result.sale._id), number: result.sale.number, total: tab.total });
  }
  return { sales, change };
}
