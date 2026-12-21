import { and, asc, eq, gt, isNull } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { gymMoneyEvents, journals } from "@/lib/pg/schema";
import type { JournalSourceKind } from "@/lib/accounting/journal-sources";
import { TENDER_KINDS, type TenderKind } from "@/lib/settings/sections/tenders";
import type { Tx } from "@/lib/pg/transaction";
import type { GymMoneyEventKind } from "@/lib/pg/schema";
import { journalKey, type AccountRef, type JournalLineInput } from "../../accounting/journal-lines";
import { postEventSafely } from "../../accounting/post-events";
import { enqueueAccountingPost } from "@/lib/port-shims/jobs";
import type { JournalDraft, PostingContext } from "../../accounting/postings";
import { isValidId } from "../../ids";
import { quantizeToCurrency } from "../../intl/money";

/**
 * BT G Gym & Club (D-779): what a `gym_money_events` row posts, registered as the `gym_money` event by
 * accounting/post-events.ts:
 *
 *   deposit_charge    Dr the tender's account            / Cr member deposits held (customer)
 *   deposit_refund    Dr member deposits held (customer) / Cr the tender's account
 *   deposit_forfeit   Dr member deposits held (customer) / Cr member deposits kept (other income)
 *   change_credit     Dr sales returns                   / Cr store credit payable (customer)
 *
 * A deposit is never revenue. A plan change gives the unused part of the old membership back as store credit (the
 * store_credit row is written inside the change's transaction, so this journal carries it, as a return's does); the new plan
 * is then sold at the till, the credit spent on it like any store credit. Each row posts once (key `gym_money:<id>`): the
 * write that adds it enqueues its post in the same transaction (`addGymMoneyEvent`); `postUnpostedGymMoneyEvents` and the
 * reconcile source (accounting/reconcile.ts) are the recovery.
 */

export const GYM_MONEY_EVENT = "gym_money";
export const gymMoneyEventKey = (id: string) => journalKey(GYM_MONEY_EVENT, id);

const HELD: AccountRef = { systemKey: "member_deposit_liability" };
const KEPT: AccountRef = { systemKey: "member_deposits_kept" };
const RETURNS: AccountRef = { systemKey: "sales_returns" };
const STORE_CREDIT: AccountRef = { systemKey: "store_credit_payable" };

/** Writes one ledger row and enqueues its post, inside the caller's transaction. */
export async function addGymMoneyEvent(
  tx: Tx,
  event: { kind: GymMoneyEventKind; depositId?: string | null; planChangeId?: string | null; customerId: string; amount: number; method?: string | null; locationId: string; registerSessionId?: string | null; note?: string | null; actorId?: string | null },
): Promise<string> {
  const [row] = await tx
    .insert(gymMoneyEvents)
    .values({
      kind: event.kind,
      depositId: event.depositId ?? null,
      planChangeId: event.planChangeId ?? null,
      customerId: event.customerId,
      amount: event.amount,
      method: event.method ?? null,
      locationId: event.locationId,
      registerSessionId: event.registerSessionId ?? null,
      note: event.note?.trim().slice(0, 500) || null,
      actorId: event.actorId ?? null,
    })
    .returning({ id: gymMoneyEvents._id });
  await enqueueAccountingPost(tx, GYM_MONEY_EVENT, row!.id);
  return row!.id;
}

export async function gymMoneyEventPlan(id: string, ctx: PostingContext): Promise<{ journals: Array<JournalDraft | null> }> {
  const [row] = isValidId(id) ? await getDb().select().from(gymMoneyEvents).where(eq(gymMoneyEvents._id, id)).limit(1) : [];
  if (!row) return { journals: [] };
  const amount = quantizeToCurrency(row.amount, ctx.currency);
  if (!(amount > 0)) return { journals: [] };
  const locationId = row.locationId;
  const method = (TENDER_KINDS as readonly string[]).includes(row.method ?? "") ? (row.method as TenderKind) : "cash";
  const party = { partyType: "customer" as const, partyId: row.customerId };
  let lines: JournalLineInput[];
  switch (row.kind) {
    case "deposit_charge":
      lines = [
        { account: ctx.accounts.tender(method, locationId), debit: amount, locationId },
        { account: HELD, credit: amount, locationId, memo: "member deposit", ...party },
      ];
      break;
    case "deposit_refund":
      lines = [
        { account: HELD, debit: amount, locationId, memo: "member deposit refunded", ...party },
        { account: ctx.accounts.tender(method, locationId), credit: amount, locationId },
      ];
      break;
    case "deposit_forfeit":
      lines = [
        { account: HELD, debit: amount, locationId, memo: "member deposit kept", ...party },
        { account: KEPT, credit: amount, locationId },
      ];
      break;
    case "change_credit":
      lines = [
        { account: RETURNS, debit: amount, locationId, memo: "membership plan change" },
        { account: STORE_CREDIT, credit: amount, locationId, memo: "unused membership as store credit", ...party },
      ];
      break;
    default:
      return { journals: [] };
  }
  return {
    journals: [
      {
        key: gymMoneyEventKey(row._id),
        date: row.createdAt,
        source: { kind: GYM_MONEY_EVENT as JournalSourceKind, id: row._id, ref: null },
        memo: row.kind === "change_credit" ? "Membership plan change" : `Member deposit: ${row.kind.replace("deposit_", "")}`,
        locationId,
        lines,
      },
    ],
  };
}

/** Posts the rows no journal has been written for and marks each posted once its journal exists. Idempotent per row. */
export async function postUnpostedGymMoneyEvents(limit = 200, now: Date = new Date()): Promise<number> {
  const db = getDb();
  const rows = await db.select({ id: gymMoneyEvents._id }).from(gymMoneyEvents).where(isNull(gymMoneyEvents.postedAt)).orderBy(asc(gymMoneyEvents.createdAt)).limit(limit);
  let marked = 0;
  for (const row of rows) {
    const [journal] = await db.select({ id: journals._id }).from(journals).where(eq(journals.key, gymMoneyEventKey(row.id))).limit(1);
    if (!journal) await postEventSafely(GYM_MONEY_EVENT, row.id);
    const [posted] = journal ? [journal] : await db.select({ id: journals._id }).from(journals).where(eq(journals.key, gymMoneyEventKey(row.id))).limit(1);
    if (!posted) continue;
    await db.update(gymMoneyEvents).set({ postedAt: now }).where(and(eq(gymMoneyEvents._id, row.id), isNull(gymMoneyEvents.postedAt)));
    marked += 1;
  }
  return marked;
}

/** The ids of the unposted rows, for the reconcile's scan. */
export async function unpostedGymMoneyEventIds(after: string | null, limit: number): Promise<string[]> {
  const rows = await getDb()
    .select({ id: gymMoneyEvents._id })
    .from(gymMoneyEvents)
    .where(and(isNull(gymMoneyEvents.postedAt), after ? gt(gymMoneyEvents._id, after) : undefined))
    .orderBy(asc(gymMoneyEvents._id))
    .limit(limit);
  return rows.map((row) => row.id);
}
