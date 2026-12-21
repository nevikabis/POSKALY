import { and, asc, eq, gt, isNull } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { hotelMoneyEvents, journals, type HotelMoneyEventKind } from "@/lib/pg/schema";
import type { Tx } from "@/lib/pg/transaction";
import type { JournalSourceKind } from "@/lib/accounting/journal-sources";
import { normalizeTenderSettings, TENDER_KINDS, type TenderKind } from "@/lib/settings/sections/tenders";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { journalKey, type AccountRef, type JournalLineInput } from "../../accounting/journal-lines";
import { postEventSafely } from "@/lib/accounting/post-events";
import { enqueueAccountingPost } from "@/lib/port-shims/jobs";
import type { JournalDraft, PostingContext } from "../../accounting/postings";
import { isValidId } from "../../ids";
import { quantizeToCurrency } from "../../intl/money";

/**
 * BT H2 Hotel (D-784): what a `hotel_money_events` row posts, registered as the `hotel_money` event by
 * accounting/post-events.ts. One account carries a guest's money with the hotel, the guest ledger (`guest_deposit_liability`,
 * 2390, by the folio's payer): what the guest gave (a deposit, a payment) is credited to it, what the guest's folio was billed
 * (a sale charged to the room, the folio's final sale) is debited to it, and a settled folio nets to zero there.
 *
 *   deposit_charge    Dr the tender's account          / Cr guest ledger (payer)
 *   deposit_refund    Dr guest ledger (payer)          / Cr the tender's account
 *   folio_payment     Dr the tender's account          / Cr guest ledger (payer)
 *   folio_refund      Dr guest ledger (payer)          / Cr the tender's account
 *   room_charge       Dr guest ledger (payer)          / Cr the default bank
 *   final_bill        Dr guest ledger (payer)          / Cr the default bank
 *   room_charge_void  Dr the default bank              / Cr guest ledger (payer)
 *   transfer          Dr guest ledger (the new payer)  / Cr guest ledger (the old payer)
 *   ota_prepaid       Dr OTA receivable                / Cr guest ledger (payer)        (BT H4, D-788: the guest paid the OTA)
 *   opening_balance   an old advance (deposit named):  Dr opening balance equity / Cr guest ledger (payer)
 *                     an old folio due (no deposit):   Dr guest ledger (payer)   / Cr opening balance equity   (HC lane E, D-814)
 *
 * Why the default bank: `room_charge` is a module's tender outside Settings → Payments' catalogue, and the sale path books a
 * module tender's money to the default bank (accounting/postings.ts); the hotel's row moves exactly that
 * amount from there to the guest ledger, so the sale's own journal (revenue, tax) stays the sale's and the bank is untouched in
 * the end. Should postings.ts learn `room_charge` (the guest ledger as its account), these two kinds post nothing more.
 *
 * Each row posts once (key `hotel_money:<id>`): the write that adds it enqueues its post in the same transaction
 * (`addHotelMoneyEvent`); `postUnpostedHotelMoneyEvents` and the reconcile source (accounting/reconcile.ts) are the recovery.
 */

export const HOTEL_MONEY_EVENT = "hotel_money";
export const hotelMoneyEventKey = (id: string) => journalKey(HOTEL_MONEY_EVENT, id);

const LEDGER: AccountRef = { systemKey: "guest_deposit_liability" };

/** A tender kind the till takes for money that moves (not a balance: store credit, gift card, credit, points…). */
// BT H5 (D-789): + `rocket`, a Rocket wallet payment the desk takes by hand (not a till tender kind: booked to the default bank, as
// an unmapped wallet is). A Rocket, bKash or Nagad payment through the merchant checkout is `online:<provider>` instead (folio-online-pay.ts).
export type DeskTender = TenderKind | "rocket";
export const DESK_TENDERS: readonly DeskTender[] = [...(TENDER_KINDS as readonly TenderKind[]).filter((kind) => !["store_credit", "gift_card", "trade_in", "credit", "installment", "loyalty", "paymate", "foreign_cash"].includes(kind)), "rocket"];
export const isDeskTender = (method: unknown): method is DeskTender => typeof method === "string" && (DESK_TENDERS as readonly string[]).includes(method);

/** The ways to pay a shop switches on one by one that the desk records (`manual` is "Other"; Rocket is not a till tender). */
const DESK_SWITCHED = ["cash", "card", "bank", "bkash", "nagad", "manual"] as const;

/**
 * B3 (hotel QA 10 Dec): the desk's ways to pay the shop switched on in Settings → Ways to pay (`settings.tenders.enabled`), for
 * `GET /api/hotel/pay-ways`. The desk's forms keep to these (posmic `tendersOfShop`); Rocket rides along and the form drops the
 * wallets another currency cannot take.
 */
export async function deskPayWays(): Promise<Array<(typeof DESK_SWITCHED)[number] | "rocket">> {
  const enabled = normalizeTenderSettings((await getSettingsLean()).tenders).enabled as readonly string[];
  return [...DESK_SWITCHED.filter((tender) => enabled.includes(tender)), "rocket"];
}

export interface HotelMoneyEventInput {
  kind: HotelMoneyEventKind;
  folioId?: string | null;
  depositId?: string | null;
  saleId?: string | null;
  amount: number;
  method?: string | null;
  reference?: string | null;
  locationId: string;
  customerId?: string | null;
  toCustomerId?: string | null;
  registerSessionId?: string | null;
  note?: string | null;
  actorId?: string | null;
}

/** Writes one ledger row and enqueues its post, inside the caller's transaction. */
export async function addHotelMoneyEvent(tx: Tx, event: HotelMoneyEventInput): Promise<string> {
  const [row] = await tx
    .insert(hotelMoneyEvents)
    .values({
      kind: event.kind,
      folioId: event.folioId ?? null,
      depositId: event.depositId ?? null,
      saleId: event.saleId ?? null,
      amount: event.amount,
      method: event.method ?? null,
      reference: event.reference?.trim().slice(0, 120) || null,
      locationId: event.locationId,
      customerId: event.customerId ?? null,
      toCustomerId: event.toCustomerId ?? null,
      registerSessionId: event.registerSessionId ?? null,
      note: event.note?.trim().slice(0, 500) || null,
      actorId: event.actorId ?? null,
    })
    .returning({ id: hotelMoneyEvents._id });
  await enqueueAccountingPost(tx, HOTEL_MONEY_EVENT, row!.id);
  return row!.id;
}

const MEMOS: Record<HotelMoneyEventKind, string> = {
  deposit_charge: "Guest deposit",
  deposit_refund: "Guest deposit refunded",
  folio_payment: "Folio payment",
  folio_refund: "Folio refund",
  room_charge: "Charged to a room",
  final_bill: "Folio final bill",
  room_charge_void: "Room charge voided",
  transfer: "Folio line moved to another payer",
  ota_prepaid: "Prepaid to the OTA",
  opening_balance: "Opening balance from the old system",
};

export async function hotelMoneyEventPlan(id: string, ctx: PostingContext): Promise<{ journals: Array<JournalDraft | null> }> {
  const [row] = isValidId(id) ? await getDb().select().from(hotelMoneyEvents).where(eq(hotelMoneyEvents._id, id)).limit(1) : [];
  if (!row) return { journals: [] };
  const amount = quantizeToCurrency(row.amount, ctx.currency);
  if (!(amount > 0)) return { journals: [] };
  const locationId = row.locationId;
  const method = (TENDER_KINDS as readonly string[]).includes(row.method ?? "") ? (row.method as TenderKind) : "cash";
  const party = row.customerId ? { partyType: "customer" as const, partyId: row.customerId } : {};
  // BT H5 (D-789): money through a merchant checkout waits in its provider's clearing account; a Rocket payment taken by hand is the bank's.
  const online = null as string | null;
  const tenderAccount: AccountRef = row.method === "rocket" ? ctx.accounts.bank() : ctx.accounts.tender(method, locationId);
  const memo = MEMOS[row.kind];
  let lines: JournalLineInput[];
  switch (row.kind) {
    case "deposit_charge":
    case "folio_payment":
      lines = [
        { account: tenderAccount, debit: amount, locationId },
        { account: LEDGER, credit: amount, locationId, memo, ...party },
      ];
      break;
    case "deposit_refund":
    case "folio_refund":
      lines = [
        { account: LEDGER, debit: amount, locationId, memo, ...party },
        { account: tenderAccount, credit: amount, locationId },
      ];
      break;
    case "room_charge":
    case "final_bill":
      lines = [
        { account: LEDGER, debit: amount, locationId, memo, ...party },
        { account: ctx.accounts.bank(), credit: amount, locationId, memo },
      ];
      break;
    case "room_charge_void":
      lines = [
        { account: ctx.accounts.bank(), debit: amount, locationId, memo },
        { account: LEDGER, credit: amount, locationId, memo, ...party },
      ];
      break;
    // BT H4 (D-788): a booking the guest prepaid to an OTA: the OTA owes it (its payout clears it, core/hotel/channels/channel-payouts.ts).
    case "ota_prepaid":
      lines = [
        { account: { systemKey: "ota_receivable" }, debit: amount, locationId, memo },
        { account: LEDGER, credit: amount, locationId, memo, ...party },
      ];
      break;
    // HC lane E (D-814): a balance carried over at go-live; the deposit it names says which way.
    case "opening_balance":
      lines = row.depositId
        ? [
            { account: { systemKey: "opening_balance_equity" }, debit: amount, locationId, memo },
            { account: LEDGER, credit: amount, locationId, memo, ...party },
          ]
        : [
            { account: LEDGER, debit: amount, locationId, memo, ...party },
            { account: { systemKey: "opening_balance_equity" }, credit: amount, locationId, memo },
          ];
      break;
    case "transfer":
      lines = [
        { account: LEDGER, debit: amount, locationId, memo, ...(row.toCustomerId ? { partyType: "customer" as const, partyId: row.toCustomerId } : {}) },
        { account: LEDGER, credit: amount, locationId, memo, ...party },
      ];
      break;
    default:
      return { journals: [] };
  }
  return {
    journals: [
      {
        key: hotelMoneyEventKey(row._id),
        date: row.createdAt,
        source: { kind: HOTEL_MONEY_EVENT as JournalSourceKind, id: row._id, ref: null },
        memo,
        locationId,
        lines,
      },
    ],
  };
}

/** Posts the rows no journal has been written for and marks each posted once its journal exists. Idempotent per row. */
export async function postUnpostedHotelMoneyEvents(limit = 200, now: Date = new Date()): Promise<number> {
  const db = getDb();
  const rows = await db.select({ id: hotelMoneyEvents._id }).from(hotelMoneyEvents).where(isNull(hotelMoneyEvents.postedAt)).orderBy(asc(hotelMoneyEvents.createdAt)).limit(limit);
  let marked = 0;
  for (const row of rows) {
    const [journal] = await db.select({ id: journals._id }).from(journals).where(eq(journals.key, hotelMoneyEventKey(row.id))).limit(1);
    if (!journal) await postEventSafely(HOTEL_MONEY_EVENT, row.id);
    const [posted] = journal ? [journal] : await db.select({ id: journals._id }).from(journals).where(eq(journals.key, hotelMoneyEventKey(row.id))).limit(1);
    if (!posted) continue;
    await db.update(hotelMoneyEvents).set({ postedAt: now }).where(and(eq(hotelMoneyEvents._id, row.id), isNull(hotelMoneyEvents.postedAt)));
    marked += 1;
  }
  return marked;
}

/** The ids of the unposted rows, for the reconcile's scan. */
export async function unpostedHotelMoneyEventIds(after: string | null, limit: number): Promise<string[]> {
  const rows = await getDb()
    .select({ id: hotelMoneyEvents._id })
    .from(hotelMoneyEvents)
    .where(and(isNull(hotelMoneyEvents.postedAt), after ? gt(hotelMoneyEvents._id, after) : undefined))
    .orderBy(asc(hotelMoneyEvents._id))
    .limit(limit);
  return rows.map((row) => row.id);
}
