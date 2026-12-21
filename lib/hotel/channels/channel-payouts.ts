import { and, asc, eq, gt, isNull } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { hotelChannelBookings, hotelChannelPayouts, hotelChannels, hotelFolios, hotelMoneyEvents, journals } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import type { JournalSourceKind } from "@/lib/accounting/journal-sources";
import { TENDER_KINDS, type TenderKind } from "@/lib/settings/sections/tenders";
import { journalKey, type JournalLineInput } from "../../accounting/journal-lines";
import { postEventSafely } from "@/lib/accounting/post-events";
import { enqueueAccountingPost } from "@/lib/port-shims/jobs";
import type { JournalDraft, PostingContext } from "../../accounting/postings";
import { canAccessLocation } from "../../access/scope";
import { ConflictError, NotFoundError, uniqueViolationConstraint, ValidationError } from "../../api/errors";
import { audit } from "../../audit";
import { isValidId } from "../../ids";
import { quantizeToCurrency } from "../../intl/money";
import { clean, failIf, idOrNotFound, isDay, moneyOk, problemsBag, round4, shopToday, textOrNull } from "../hotel-access";
import { bumpFolio, folioViewOf, foliosOfReservation, type FolioView } from "../folio/folio-store";
import { addHotelMoneyEvent, isDeskTender } from "../money/hotel-money-postings";
import { actorIdOf, auditOf, CHANNEL_KEYS, requireChannelKey, type HotelChannelActor } from "./channel-access";

/**
 * BT Wave 3 Lane H4 Hotel (D-788): an OTA's prepaid booking (the guest paid the OTA; the OTA pays the hotel).
 *
 * - **On the guest folio**: `recordOtaPrepaid` writes the hotel money row `ota_prepaid` (H2's ledger, posted once after commit:
 *   Dr OTA receivable / Cr the guest ledger) for the channel booking's total (or the amount the desk types), once per folio;
 *   the folio counts it as a payment, so the guest settles only what they took beyond the room (extras, the restaurant).
 * - **The OTA's payout** (`recordChannelPayout`, append-only, once per request key): what the OTA remitted for one external
 *   reservation (or not yet matched), posted once after commit through the journal source `hotel_channel_payout`:
 *       Dr the tender's account (net) + Dr agent and OTA commission (the OTA's commission) / Cr OTA receivable (gross)
 *   The OTA's commission is an expense, never a folio line.
 */

export const CHANNEL_PAYOUT_EVENT = "hotel_channel_payout";
export const channelPayoutKey = (id: string) => journalKey(CHANNEL_PAYOUT_EVENT, id);
const REQUEST_KEY = "hotel_channel_payouts_request_key";

/** Puts the OTA's prepaid amount on the booking's guest folio (once). Answers the folio. */
export async function recordOtaPrepaid(reservationId: string, input: { amount?: number; version?: number }, actor: HotelChannelActor): Promise<FolioView> {
  requireChannelKey(actor, CHANNEL_KEYS.channels);
  const id = idOrNotFound(reservationId, "Booking not found");
  if (input.amount !== undefined && (!moneyOk(input.amount) || !(input.amount > 0))) throw new ValidationError({ amount: ["An amount above 0"] });
  let folioId = "";
  await withTransaction("hotel.channel.otaPrepaid", async (tx) => {
    const [link] = await tx.select().from(hotelChannelBookings).where(eq(hotelChannelBookings.reservationId, id)).limit(1);
    if (!link) throw new NotFoundError("This booking did not come from a channel");
    const [channel] = await tx.select().from(hotelChannels).where(eq(hotelChannels._id, link.channelId)).limit(1);
    if (!channel || !canAccessLocation(actor.scope, channel.locationId)) throw new NotFoundError("Booking not found");
    if (!link.prepaid) throw new ConflictError("The channel did not say this booking is prepaid");
    const guest = (await foliosOfReservation(tx, id)).find((row) => row.kind === "guest");
    if (!guest) throw new ConflictError("The guest folio opens at check-in: record the prepaid amount after it");
    const [folio] = await tx.select().from(hotelFolios).where(eq(hotelFolios._id, guest._id)).limit(1).for("update");
    if (!folio || folio.status !== "open") throw new ConflictError("The guest folio is billed or closed");
    if (input.version !== undefined && input.version !== folio.version) throw new ConflictError("This folio was changed meanwhile: open it again", { version: folio.version });
    const [already] = await tx.select({ id: hotelMoneyEvents._id }).from(hotelMoneyEvents).where(and(eq(hotelMoneyEvents.folioId, folio._id), eq(hotelMoneyEvents.kind, "ota_prepaid"))).limit(1);
    if (already) throw new ConflictError("The OTA's prepaid amount is on this folio already");
    const amount = round4(input.amount ?? link.channelTotal);
    if (!(amount > 0)) throw new ValidationError({ amount: ["The channel gave no total: type the amount"] });
    await addHotelMoneyEvent(tx, { kind: "ota_prepaid", folioId: folio._id, amount, reference: link.externalId, locationId: folio.locationId, customerId: folio.payerCustomerId ?? null, note: `Prepaid at ${channel.name}`, actorId: actorIdOf(actor) });
    await bumpFolio(tx, folio);
    await audit(auditOf(actor), { action: "UPDATE", resource: "hotelFolio", resourceId: folio._id, resourceName: folio.number, metadata: { event: "ota_prepaid", amount, channel: channel.name, externalId: link.externalId } }, { tx });
    folioId = folio._id;
  });
  const view = await folioViewOf(folioId);
  if (!view) throw new NotFoundError("Folio not found");
  return view;
}

export interface PayoutInput {
  externalId?: string | null;
  grossAmount: number;
  commission?: number;
  method: string;
  reference?: string | null;
  receivedOn?: string;
  requestKey?: string | null;
}

export interface PayoutView {
  id: string;
  channelId: string;
  channelBookingId: string | null;
  externalId: string | null;
  grossAmount: number;
  commission: number;
  netAmount: number;
  method: string;
  reference: string | null;
  receivedOn: string;
  createdAt: string;
}

const payoutView = (row: typeof hotelChannelPayouts.$inferSelect): PayoutView => ({
  id: row._id,
  channelId: row.channelId,
  channelBookingId: row.channelBookingId ?? null,
  externalId: row.externalId ?? null,
  grossAmount: row.grossAmount,
  commission: row.commission,
  netAmount: row.netAmount,
  method: row.method,
  reference: row.reference ?? null,
  receivedOn: row.receivedOn,
  createdAt: row.createdAt.toISOString(),
});

/** Records what an OTA remitted (once per request key) and posts it after commit. */
export async function recordChannelPayout(channelId: string, input: PayoutInput, actor: HotelChannelActor): Promise<PayoutView> {
  requireChannelKey(actor, CHANNEL_KEYS.channels);
  const id = idOrNotFound(channelId, "Channel not found");
  const commission = input.commission ?? 0;
  const { problems, add } = problemsBag();
  if (!moneyOk(input.grossAmount) || !(input.grossAmount > 0)) add("grossAmount", "An amount above 0");
  if (!moneyOk(commission)) add("commission", "0 or more");
  else if (moneyOk(input.grossAmount) && commission > input.grossAmount) add("commission", "Not more than the gross amount");
  if (!isDeskTender(input.method)) add("method", "Cash, card, bank, bKash, Nagad or another tender that moves money");
  if (clean(input.externalId).length > 80) add("externalId", "At most 80 characters");
  if (clean(input.reference).length > 120) add("reference", "At most 120 characters");
  if (input.receivedOn !== undefined && !isDay(input.receivedOn)) add("receivedOn", "A day as YYYY-MM-DD");
  if (input.requestKey !== undefined && input.requestKey !== null && !/^[A-Za-z0-9_:-]{8,200}$/.test(input.requestKey)) add("requestKey", "Not a request key");
  failIf(problems);
  const db = getDb();
  if (input.requestKey) {
    const [made] = await db.select().from(hotelChannelPayouts).where(eq(hotelChannelPayouts.requestKey, input.requestKey)).limit(1);
    if (made) return payoutView(made);
  }
  const receivedOn = input.receivedOn ?? (await shopToday());
  let payoutId = "";
  try {
    await withTransaction("hotel.channel.payout", async (tx) => {
      const [channel] = await tx.select().from(hotelChannels).where(eq(hotelChannels._id, id)).limit(1);
      if (!channel || !canAccessLocation(actor.scope, channel.locationId)) throw new NotFoundError("Channel not found");
      const externalId = textOrNull(input.externalId);
      const [link] = externalId ? await tx.select().from(hotelChannelBookings).where(and(eq(hotelChannelBookings.channelId, channel._id), eq(hotelChannelBookings.externalId, externalId))).limit(1) : [];
      const gross = round4(input.grossAmount);
      const cut = round4(commission);
      const [row] = await tx
        .insert(hotelChannelPayouts)
        .values({ channelId: channel._id, channelBookingId: link?._id ?? null, externalId, locationId: channel.locationId, grossAmount: gross, commission: cut, netAmount: round4(gross - cut), method: input.method, reference: textOrNull(input.reference), requestKey: input.requestKey ?? null, receivedOn, createdBy: actorIdOf(actor) })
        .returning({ id: hotelChannelPayouts._id });
      payoutId = row!.id;
      await enqueueAccountingPost(tx, CHANNEL_PAYOUT_EVENT, payoutId);
      await audit(auditOf(actor), { action: "UPDATE", resource: "hotelChannel", resourceId: channel._id, resourceName: channel.name, metadata: { event: "payout", gross, commission: cut, externalId, matched: Boolean(link) } }, { tx });
    });
  } catch (error) {
    if (input.requestKey && uniqueViolationConstraint(error) === REQUEST_KEY) {
      const [made] = await db.select().from(hotelChannelPayouts).where(eq(hotelChannelPayouts.requestKey, input.requestKey)).limit(1);
      if (made) return payoutView(made);
    }
    throw error;
  }
  const [row] = await db.select().from(hotelChannelPayouts).where(eq(hotelChannelPayouts._id, payoutId)).limit(1);
  return payoutView(row!);
}

export async function channelPayoutPlan(id: string, ctx: PostingContext): Promise<{ journals: Array<JournalDraft | null> }> {
  const [row] = isValidId(id) ? await getDb().select().from(hotelChannelPayouts).where(eq(hotelChannelPayouts._id, id)).limit(1) : [];
  if (!row) return { journals: [] };
  const gross = quantizeToCurrency(row.grossAmount, ctx.currency);
  const commission = quantizeToCurrency(row.commission, ctx.currency);
  const net = quantizeToCurrency(gross - commission, ctx.currency);
  if (!(gross > 0)) return { journals: [] };
  const locationId = row.locationId;
  const memo = "OTA payout";
  const method = (TENDER_KINDS as readonly string[]).includes(row.method) ? (row.method as TenderKind) : "bank";
  const lines: JournalLineInput[] = [];
  if (net > 0) lines.push({ account: ctx.accounts.tender(method, locationId), debit: net, locationId, memo });
  if (commission > 0) lines.push({ account: { systemKey: "agent_commission_expense" }, debit: commission, locationId, memo: "OTA commission" });
  lines.push({ account: { systemKey: "ota_receivable" }, credit: gross, locationId, memo });
  return { journals: [{ key: channelPayoutKey(row._id), date: row.createdAt, source: { kind: CHANNEL_PAYOUT_EVENT as JournalSourceKind, id: row._id, ref: row.reference ?? row.externalId ?? null }, memo, locationId, lines }] };
}

export async function postUnpostedChannelPayouts(limit = 200, now: Date = new Date()): Promise<number> {
  const db = getDb();
  const rows = await db.select({ id: hotelChannelPayouts._id }).from(hotelChannelPayouts).where(isNull(hotelChannelPayouts.postedAt)).orderBy(asc(hotelChannelPayouts.createdAt)).limit(limit);
  let marked = 0;
  for (const row of rows) {
    const find = async () => (await db.select({ id: journals._id }).from(journals).where(eq(journals.key, channelPayoutKey(row.id))).limit(1))[0];
    if (!(await find())) await postEventSafely(CHANNEL_PAYOUT_EVENT, row.id);
    if (!(await find())) continue;
    await db.update(hotelChannelPayouts).set({ postedAt: now }).where(and(eq(hotelChannelPayouts._id, row.id), isNull(hotelChannelPayouts.postedAt)));
    marked += 1;
  }
  return marked;
}

export async function unpostedChannelPayoutIds(after: string | null, limit: number): Promise<string[]> {
  const rows = await getDb()
    .select({ id: hotelChannelPayouts._id })
    .from(hotelChannelPayouts)
    .where(and(isNull(hotelChannelPayouts.postedAt), after ? gt(hotelChannelPayouts._id, after) : undefined))
    .orderBy(asc(hotelChannelPayouts._id))
    .limit(limit);
  return rows.map((row) => row.id);
}
