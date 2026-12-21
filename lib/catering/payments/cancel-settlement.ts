import { and, asc, eq, inArray } from "drizzle-orm";
import { ctrEventReceipts, ctrEventSessions, ctrEventTerms, customerReceipts } from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import { keepCustomerAdvanceInTx } from "@/lib/receivables/customer-receipts";
import type { CateringActor } from "../catering-actor";
import { readCateringSettings } from "../catering-settings";
import { lockEventInTx } from "../events/event-read";
import { heldOf } from "./event-receipts";
import { CATERING_MONEY_KEYS, daysBetween, eventInScope, holdsKey, requireKey, shopClock, type CateringEventRecord } from "./payment-access";

/**
 * Catering C2 (D-806; 19-catering.md §২ row 7, §৫ "Cancel", Q4): what a cancellation keeps of the advance and what goes back.
 * No new money path: the part kept becomes income (`keepCustomerAdvanceInTx`: Dr customer advances / Cr deposits kept), the
 * rest is the customer's to be paid back (`refundCustomerAdvance`), as a restaurant booking's no-show is.
 *
 * - **What is kept** = min(what the event still holds of the advance, the base × the step's percent). The step is Settings →
 *   Catering's `cancelSteps` (by default 10% from 30 days before, 50% from 7, 100% after that): the first step whose
 *   `daysBefore` the days left reach. A step is counted from the business day of the cancellation to:
 *   - a whole booking cancelled: the day of its first session (the first live one), and the base is the contract total less
 *     what earlier session cancellations already kept (so nothing is kept twice);
 *   - one session cancelled: that session's own day, and the base is that session's total in the accepted terms
 *     (`session_totals`; an even share of the contract when the terms do not name it). The other sessions go on: nothing is
 *     paid back.
 *   A person who holds `catering.cancel` may change the proposal (`keepOverride`, from nothing up to what is held).
 * - **What goes back** (a whole booking): each payment's rest is marked owed (`refund_status = pending`), and a person pays it
 *   back from the event's money tab (`payBackEventRefund`, Posify's `refundCustomerAdvance`). Catering port: posmic's
 *   provider-first online refund (the job `catering.event-refunds`) and its pay links are not ported (online payments).
 */

export interface CancelStep {
  daysBefore: number;
  keepPercent: number;
}

/** The step's percent for `daysLeft` days before the day (pure). Past the day, the last step (or all of it). */
export function stepPercent(steps: readonly CancelStep[], daysLeft: number): number {
  const sorted = [...steps].filter((step) => Number.isFinite(step.daysBefore) && Number.isFinite(step.keepPercent)).sort((a, b) => b.daysBefore - a.daysBefore);
  const hit = sorted.find((step) => daysLeft >= step.daysBefore);
  const percent = hit ? hit.keepPercent : sorted.length ? sorted[sorted.length - 1]!.keepPercent : 100;
  return Math.min(100, Math.max(0, percent));
}

export function cancelProposal(input: { held: number; base: number; percent: number; alreadyKept?: number }, q: (value: number) => number): number {
  const target = q(Math.max(0, (input.base * input.percent) / 100 - (input.alreadyKept ?? 0)));
  return q(Math.max(0, Math.min(input.held, target)));
}

async function sessionTotalOf(tx: Tx, event: CateringEventRecord, sessionId: string, sessionCount: number): Promise<number> {
  if (event.termsId) {
    const [terms] = await tx.select({ sessionTotals: ctrEventTerms.sessionTotals, total: ctrEventTerms.total }).from(ctrEventTerms).where(eq(ctrEventTerms._id, event.termsId)).limit(1);
    const totals = Array.isArray(terms?.sessionTotals) ? (terms!.sessionTotals as Array<{ sessionId: string; total: number | string }>) : [];
    const hit = totals.find((item) => item.sessionId === sessionId);
    if (hit) return Number(hit.total);
  }
  return sessionCount > 0 ? Number(event.contractTotal ?? 0) / sessionCount : 0;
}

/** What a cancellation would keep and give back, worked out in the caller's transaction (locked when it settles). */
async function cancelFigures(tx: Tx, event: CateringEventRecord, sessionId: string | null, options: { lock: boolean }) {
  const clock = await shopClock();
  const settings = await readCateringSettings(tx);
  const sessions = await tx.select({ id: ctrEventSessions._id, day: ctrEventSessions.serveDate, status: ctrEventSessions.status }).from(ctrEventSessions).where(eq(ctrEventSessions.eventId, event._id));
  const query = tx.select().from(ctrEventReceipts).where(and(eq(ctrEventReceipts.eventId, event._id), eq(ctrEventReceipts.status, "received"))).orderBy(asc(ctrEventReceipts.createdAt), asc(ctrEventReceipts._id));
  const rows = options.lock ? await query.for("update") : await query;
  const receiptIds = rows.map((row) => row.receiptId).filter((id): id is string => Boolean(id));
  const open = receiptIds.length ? await tx.select({ id: customerReceipts._id, unallocated: customerReceipts.unallocatedAmount, status: customerReceipts.status }).from(customerReceipts).where(inArray(customerReceipts._id, receiptIds)) : [];
  const openById = new Map(open.map((row) => [row.id, row.status === "posted" ? Number(row.unallocated ?? 0) : 0]));
  // What each payment still holds for the event, never more than its receipt's advance still holds.
  const holding = rows.map((row) => ({ row, held: clock.q(Math.min(heldOf(row), openById.get(row.receiptId ?? "") ?? 0)) }));
  const held = clock.q(holding.reduce((sum, item) => sum + item.held, 0));

  let day: string;
  let base: number;
  let alreadyKept = 0;
  if (sessionId) {
    const session = sessions.find((item) => item.id === sessionId);
    if (!session) throw new NotFoundError("Session");
    day = String(session.day);
    base = await sessionTotalOf(tx, event, session.id, sessions.length);
  } else {
    const live = sessions.filter((item) => item.status !== "cancelled");
    day = (live.length ? live : sessions).map((item) => String(item.day)).sort()[0] ?? clock.today;
    base = Number(event.contractTotal ?? 0);
    alreadyKept = clock.q(rows.reduce((sum, row) => sum + Number(row.keptAmount), 0));
  }
  const daysLeft = daysBetween(clock.today, day);
  const percent = stepPercent((settings.cancelSteps ?? []) as CancelStep[], daysLeft);
  const proposal = cancelProposal({ held, base, percent, alreadyKept }, clock.q);
  return { clock, holding, held, day, base: clock.q(base), alreadyKept, daysLeft, percent, proposal };
}

export interface CancelPreview {
  sessionId: string | null;
  day: string;
  daysLeft: number;
  percent: number;
  base: number;
  held: number;
  alreadyKept: number;
  /** What the steps keep. */
  proposal: number;
  /** What would go back to the customer (a whole booking; a session's cancel gives nothing back). */
  refund: number;
  currency: string;
  canOverride: boolean;
}

/** The cancel dialog's figures (nothing is written). */
export async function previewCancellation(eventId: string, sessionId: string | null, actor: CateringActor): Promise<CancelPreview> {
  requireKey(actor, CATERING_MONEY_KEYS.view, "You cannot see catering events");
  const event = await eventInScope(eventId, actor);
  const figures = await withTransaction("catering.payments.cancel.preview", (tx) => cancelFigures(tx, event, sessionId, { lock: false }));
  return {
    sessionId,
    day: figures.day,
    daysLeft: figures.daysLeft,
    percent: figures.percent,
    base: figures.base,
    held: figures.held,
    alreadyKept: figures.alreadyKept,
    proposal: figures.proposal,
    refund: sessionId ? 0 : figures.clock.q(figures.held - figures.proposal),
    currency: figures.clock.currency,
    canOverride: holdsKey(actor, CATERING_MONEY_KEYS.cancel),
  };
}

export async function settleCancellationInTx(tx: Tx, input: { eventId: string; sessionId: string | null; reason: string; keepOverride?: number | null }, actor: CateringActor): Promise<{ kept: number; refunded: number }> {
  const event = (await lockEventInTx(tx, input.eventId)) as CateringEventRecord;
  const now = new Date();
  const { clock, holding, held, day, base, daysLeft, percent, proposal } = await cancelFigures(tx, event, input.sessionId, { lock: true });
  let kept = proposal;
  if (input.keepOverride !== undefined && input.keepOverride !== null) {
    requireKey(actor, CATERING_MONEY_KEYS.cancel, "Only someone allowed to cancel events can change what is kept");
    const typed = clock.q(Number(input.keepOverride));
    if (!Number.isFinite(typed) || typed < 0 || typed > held) throw new ValidationError({ keepOverride: [`From 0 to the ${held} ${clock.currency} the event holds`] });
    kept = typed;
  }
  const reason = String(input.reason ?? "").trim().slice(0, 300) || "Cancelled";
  const scopeKey = input.sessionId ?? "event";

  // The part kept, oldest payment first.
  let toKeep = kept;
  for (const item of holding) {
    if (!(toKeep > 0)) break;
    const part = clock.q(Math.min(item.held, toKeep));
    if (!(part > 0) || !item.row.receiptId) continue;
    await keepCustomerAdvanceInTx(tx, {
      receiptId: item.row.receiptId,
      amount: part,
      reason: `Catering ${input.sessionId ? "session" : "event"} cancelled (${event.number}): ${reason}`,
      by: { userId: actor.operator.id, name: actor.operator.name },
      key: `catering-kept:${event._id}:${scopeKey}:${item.row._id}`,
      now,
    });
    await tx.update(ctrEventReceipts).set({ keptAmount: clock.q(Number(item.row.keptAmount) + part), updatedAt: now }).where(eq(ctrEventReceipts._id, item.row._id));
    item.held = clock.q(item.held - part);
    toKeep = clock.q(toKeep - part);
  }

  // A whole booking: the rest of every payment is owed back.
  let refunded = 0;
  if (!input.sessionId) {
    for (const item of holding) {
      if (!(item.held > 0)) continue;
      await tx
        .update(ctrEventReceipts)
        .set({ refundAmount: clock.q(Number(item.row.refundAmount) + item.held), refundStatus: "pending", refundError: null, updatedAt: now })
        .where(eq(ctrEventReceipts._id, item.row._id));
      refunded = clock.q(refunded + item.held);
    }
  }
  await audit(
    actor.audit,
    {
      action: "UPDATE",
      resource: "cateringPayment",
      resourceId: event._id,
      resourceName: event.number,
      metadata: { event: input.sessionId ? "session_cancel_settled" : "cancel_settled", sessionId: input.sessionId, day, daysLeft, percent, base: clock.q(base), held, proposal, kept, refunded, overridden: kept !== proposal, reason },
    },
    { tx },
  );
  return { kept, refunded };
}
