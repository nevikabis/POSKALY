import { and, asc, eq, gt, isNull, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { hotelAgentCommissions, hotelAgents, hotelRoomNights, journals, type HotelReservationRow } from "@/lib/pg/schema";
import type { Tx } from "@/lib/pg/transaction";
import type { JournalSourceKind } from "@/lib/accounting/journal-sources";
import { TENDER_KINDS, type TenderKind } from "@/lib/settings/sections/tenders";
import { journalKey, type AccountRef, type JournalLineInput } from "../../accounting/journal-lines";
import { postEventSafely } from "@/lib/accounting/post-events";
import { enqueueAccountingPost } from "@/lib/port-shims/jobs";
import type { JournalDraft, PostingContext } from "../../accounting/postings";
import { isValidId } from "../../ids";
import { quantizeToCurrency } from "../../intl/money";
import { commissionFor, dueDayOf } from "./commission-rules";

/**
 * BT Wave 3 Lane H4 Hotel (D-788): a travel agent's commission on the books, registered as the `hotel_agent_commission` event
 * by accounting/post-events.ts (journal source `hotel_agent_commission`):
 *
 *   accrual   Dr agent and OTA commission (agent_commission_expense, 6170) / Cr agent commission payable (2060)
 *   payment   Dr agent commission payable                                  / Cr the tender's account
 *
 * The accrual is written once per booking when the stay is checked out (`accrueAgentCommissionIn`, inside H2's check-out
 * transaction; the partial unique index `hotel_agent_commissions_accrual_key` keeps it once), on the room revenue of the booking's
 * active nights. Each row posts once after commit (key `hotel_agent_commission:<id>`, enqueued in the writer's transaction);
 * `postUnpostedAgentCommissions` and the reconcile source are the recovery.
 */

export const AGENT_COMMISSION_EVENT = "hotel_agent_commission";
export const agentCommissionKey = (id: string) => journalKey(AGENT_COMMISSION_EVENT, id);

const EXPENSE: AccountRef = { systemKey: "agent_commission_expense" };
const PAYABLE: AccountRef = { systemKey: "agent_commission_payable" };

/**
 * At check-out, inside its transaction: the booking's agent earns its commission once. Nothing for a booking without an
 * agent, an agent whose terms give nothing, or a booking already accrued. Answers the row's id or null.
 */
export async function accrueAgentCommissionIn(tx: Tx, reservation: Pick<HotelReservationRow, "_id" | "agentId" | "locationId">, checkOutDay: string, actorId: string | null): Promise<string | null> {
  if (!reservation.agentId) return null;
  const [agent] = await tx.select().from(hotelAgents).where(eq(hotelAgents._id, reservation.agentId)).limit(1);
  if (!agent) return null;
  const [stay] = await tx
    .select({ roomNights: sql<number>`count(*)::int`, revenue: sql<string>`coalesce(sum(${hotelRoomNights.amount}), 0)` })
    .from(hotelRoomNights)
    .where(and(eq(hotelRoomNights.reservationId, reservation._id), eq(hotelRoomNights.status, "active")));
  const roomNights = Number(stay?.roomNights ?? 0);
  const revenue = Number(stay?.revenue ?? 0);
  const amount = commissionFor(agent, { roomNights, revenue });
  if (!(amount > 0)) return null;
  const inserted = await tx
    .insert(hotelAgentCommissions)
    .values({
      agentId: agent._id,
      kind: "accrual",
      reservationId: reservation._id,
      locationId: reservation.locationId,
      nights: roomNights,
      revenue,
      amount,
      dueDay: dueDayOf(checkOutDay, agent.paymentTermsDays),
      createdBy: actorId,
    })
    .onConflictDoNothing({ target: [hotelAgentCommissions.reservationId], where: sql`${hotelAgentCommissions.kind} = 'accrual'` })
    .returning({ id: hotelAgentCommissions._id });
  if (!inserted[0]) return null;
  await enqueueAccountingPost(tx, AGENT_COMMISSION_EVENT, inserted[0].id);
  return inserted[0].id;
}

export async function agentCommissionPlan(id: string, ctx: PostingContext): Promise<{ journals: Array<JournalDraft | null> }> {
  const [row] = isValidId(id) ? await getDb().select().from(hotelAgentCommissions).where(eq(hotelAgentCommissions._id, id)).limit(1) : [];
  if (!row) return { journals: [] };
  const amount = quantizeToCurrency(row.amount, ctx.currency);
  if (!(amount > 0)) return { journals: [] };
  const locationId = row.locationId;
  let lines: JournalLineInput[];
  let memo: string;
  if (row.kind === "accrual") {
    memo = "Agent commission";
    lines = [
      { account: EXPENSE, debit: amount, locationId, memo },
      { account: PAYABLE, credit: amount, locationId, memo },
    ];
  } else {
    memo = "Agent commission paid";
    const method = (TENDER_KINDS as readonly string[]).includes(row.method ?? "") ? (row.method as TenderKind) : "cash";
    lines = [
      { account: PAYABLE, debit: amount, locationId, memo },
      { account: ctx.accounts.tender(method, locationId), credit: amount, locationId, memo },
    ];
  }
  return {
    journals: [{ key: agentCommissionKey(row._id), date: row.createdAt, source: { kind: AGENT_COMMISSION_EVENT as JournalSourceKind, id: row._id, ref: row.reference ?? null }, memo, locationId, lines }],
  };
}

/** Posts the rows no journal exists for and marks each posted once its journal exists. Idempotent per row. */
export async function postUnpostedAgentCommissions(limit = 200, now: Date = new Date()): Promise<number> {
  const db = getDb();
  const rows = await db.select({ id: hotelAgentCommissions._id }).from(hotelAgentCommissions).where(isNull(hotelAgentCommissions.postedAt)).orderBy(asc(hotelAgentCommissions.createdAt)).limit(limit);
  let marked = 0;
  for (const row of rows) {
    const find = async () => (await db.select({ id: journals._id }).from(journals).where(eq(journals.key, agentCommissionKey(row.id))).limit(1))[0];
    if (!(await find())) await postEventSafely(AGENT_COMMISSION_EVENT, row.id);
    if (!(await find())) continue;
    await db.update(hotelAgentCommissions).set({ postedAt: now }).where(and(eq(hotelAgentCommissions._id, row.id), isNull(hotelAgentCommissions.postedAt)));
    marked += 1;
  }
  return marked;
}

/** The ids of the unposted rows, for the reconcile's scan. */
export async function unpostedAgentCommissionIds(after: string | null, limit: number): Promise<string[]> {
  const rows = await getDb()
    .select({ id: hotelAgentCommissions._id })
    .from(hotelAgentCommissions)
    .where(and(isNull(hotelAgentCommissions.postedAt), after ? gt(hotelAgentCommissions._id, after) : undefined))
    .orderBy(asc(hotelAgentCommissions._id))
    .limit(limit);
  return rows.map((row) => row.id);
}
