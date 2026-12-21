import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { newId } from "@/lib/ids";
import { ctrEventReceipts, ctrEventSessions, ctrEventTerms, ctrPaymentSchedule, type CtrEventReceiptRow, type CtrInstalmentStatus, type CtrPaymentScheduleRow } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import { businessDay } from "@/lib/dates/business-time";
import type { CateringActor } from "../catering-actor";
import { readCateringSettings } from "../catering-settings";
import { lockEventInTx } from "../events/event-read";
import { addDays, CATERING_MONEY_KEYS, eventInScope, requireKey, shopClock, textOrNull, type CateringEventRecord, type ShopClock } from "./payment-access";

/**
 * Catering C2 (D-806; 19-catering.md §২ row 5, §৫ "Advance"): an event's instalments.
 *
 * - **Built from the accepted terms** (`ensureScheduleInTx`): once the event names its accepted revision (`terms_id`), the plan
 *   is three instalments of the terms' total: Settings → Catering's `minAdvancePercent` (30 by default) due on the day it was
 *   accepted, half due 7 days before the first session (never before the accept day), and the rest on the last session's day.
 *   A part that comes to nothing is left out. A new accepted revision voids the plan and builds it again; a person may also
 *   lay out the plan by hand (`setSchedule`), as long as it adds up to the contract.
 * - **Rebuilt, the money follows**: the payments already counted are laid on the new instalments in the order they came, each
 *   on the first instalment with room left (the last one takes what is over), so nothing paid is lost by a revision.
 * - **Status from the receipts** (`instalmentStatus`): `waived` when a person waived it (with a reason), else `paid`,
 *   `part_paid` or `due` by what was received for it. Never stored.
 */

export interface InstalmentPlanLine {
  label: string;
  dueDay: string;
  amount: number;
}

type ScheduleRow = CtrPaymentScheduleRow;

/** The money counted for each instalment (received rows only). */
export function receivedByInstalment(receipts: readonly Pick<CtrEventReceiptRow, "instalmentId" | "status" | "amount">[]): Map<string, number> {
  const sums = new Map<string, number>();
  for (const row of receipts) {
    if (row.status !== "received" || !row.instalmentId) continue;
    sums.set(row.instalmentId, (sums.get(row.instalmentId) ?? 0) + Number(row.amount));
  }
  return sums;
}

export function instalmentStatus(row: Pick<ScheduleRow, "amount" | "waivedAt">, received: number, q: (value: number) => number): CtrInstalmentStatus {
  if (row.waivedAt) return "waived";
  if (q(received) >= q(Number(row.amount)) && Number(row.amount) > 0) return "paid";
  if (Number(row.amount) === 0) return "paid";
  return received > 0 ? "part_paid" : "due";
}

/** The default plan (see the file's comment). Pure. */
export function defaultPlan(input: { total: number; acceptedDay: string; firstDay: string | null; lastDay: string | null; minAdvancePercent: number }, q: (value: number) => number): InstalmentPlanLine[] {
  const total = q(input.total);
  if (!(total > 0)) return [];
  const firstPercent = Math.min(100, Math.max(0, input.minAdvancePercent));
  const secondPercent = Math.min(50, 100 - firstPercent);
  const advance = q((total * firstPercent) / 100);
  const second = q((total * secondPercent) / 100);
  const rest = q(total - advance - second);
  const firstDay = input.firstDay ?? input.acceptedDay;
  const lastDay = input.lastDay ?? firstDay;
  const weekBefore = addDays(firstDay, -7) < input.acceptedDay ? input.acceptedDay : addDays(firstDay, -7);
  const plan: InstalmentPlanLine[] = [];
  if (advance > 0) plan.push({ label: `Booking advance (${firstPercent}%)`, dueDay: input.acceptedDay, amount: advance });
  if (second > 0) plan.push({ label: `Before the event (${secondPercent}%)`, dueDay: weekBefore, amount: second });
  if (rest > 0) plan.push({ label: "The rest", dueDay: lastDay < input.acceptedDay ? input.acceptedDay : lastDay, amount: rest });
  return plan;
}

export async function activeSchedule(eventId: string, executor: Executor = db): Promise<ScheduleRow[]> {
  return executor
    .select()
    .from(ctrPaymentSchedule)
    .where(and(eq(ctrPaymentSchedule.eventId, eventId), eq(ctrPaymentSchedule.state, "active")))
    .orderBy(asc(ctrPaymentSchedule.seq));
}

export async function eventReceiptRows(eventId: string, executor: Executor = db): Promise<CtrEventReceiptRow[]> {
  return executor.select().from(ctrEventReceipts).where(eq(ctrEventReceipts.eventId, eventId)).orderBy(asc(ctrEventReceipts.createdAt), asc(ctrEventReceipts._id));
}

/** The first and last day of the event's live sessions (all sessions when every one is cancelled). */
export async function sessionDays(eventId: string, executor: Executor = db): Promise<{ firstDay: string | null; lastDay: string | null }> {
  const rows = await executor.select({ day: ctrEventSessions.serveDate, status: ctrEventSessions.status }).from(ctrEventSessions).where(eq(ctrEventSessions.eventId, eventId));
  const live = rows.filter((row) => row.status !== "cancelled");
  const days = (live.length ? live : rows).map((row) => String(row.day)).sort();
  return { firstDay: days[0] ?? null, lastDay: days[days.length - 1] ?? null };
}

/**
 * Writes `plan` as the event's plan in the caller's transaction: the old rows voided, the new inserted, the counted payments
 * (and the open links) laid on the new instalments in the order they came.
 */
async function replacePlanInTx(tx: Tx, event: CateringEventRecord, plan: readonly InstalmentPlanLine[], termsId: string | null, actorId: string | null, q: (value: number) => number): Promise<ScheduleRow[]> {
  const now = new Date();
  await tx.update(ctrPaymentSchedule).set({ state: "void", updatedAt: now }).where(and(eq(ctrPaymentSchedule.eventId, event._id), eq(ctrPaymentSchedule.state, "active")));
  const rows = plan.map((line, index) => ({
    _id: newId(),
    eventId: event._id,
    termsId,
    seq: index + 1,
    label: line.label.slice(0, 120),
    dueDay: line.dueDay,
    amount: q(line.amount),
    createdBy: actorId,
  }));
  const inserted = rows.length ? await tx.insert(ctrPaymentSchedule).values(rows).returning() : [];
  const receipts = (await eventReceiptRows(event._id, tx)).filter((row) => row.status === "received" || row.status === "open");
  const room = new Map(inserted.map((row) => [row._id, Number(row.amount)]));
  for (const receipt of receipts) {
    if (!inserted.length) break;
    const target = inserted.find((row) => (room.get(row._id) ?? 0) > 0) ?? inserted[inserted.length - 1]!;
    if (receipt.status === "received") room.set(target._id, q((room.get(target._id) ?? 0) - Number(receipt.amount)));
    await tx.update(ctrEventReceipts).set({ instalmentId: target._id, updatedAt: now }).where(eq(ctrEventReceipts._id, receipt._id));
  }
  return inserted;
}

/**
 * The event's plan, built (or built again) from its accepted terms when it has none for them. In the caller's transaction,
 * with the event locked (C1's `lockEventInTx`). An event with no accepted terms has no plan yet: none is answered.
 */
export async function ensureScheduleInTx(tx: Tx, event: CateringEventRecord, options: { clock?: ShopClock; actorId?: string | null } = {}): Promise<ScheduleRow[]> {
  const current = await activeSchedule(event._id, tx);
  if (!event.termsId) return current;
  // A plan laid out by hand (no terms id) or built from these terms stands.
  if (current.length && current.every((row) => row.termsId === null || row.termsId === event.termsId)) return current;
  const [terms] = await tx.select().from(ctrEventTerms).where(eq(ctrEventTerms._id, event.termsId)).limit(1);
  if (!terms) return current;
  const clock = options.clock ?? (await shopClock());
  const settings = await readCateringSettings(tx);
  const { firstDay, lastDay } = await sessionDays(event._id, tx);
  const acceptedDay = terms.acceptedAt ? businessDay(new Date(terms.acceptedAt), clock.timezone) : clock.today;
  const total = Number(terms.total ?? event.contractTotal ?? 0);
  const plan = defaultPlan({ total, acceptedDay: acceptedDay > clock.today ? clock.today : acceptedDay, firstDay, lastDay, minAdvancePercent: Number(settings.minAdvancePercent ?? 30) }, clock.q);
  return replacePlanInTx(tx, event, plan, terms._id, options.actorId ?? null, clock.q);
}

/** `ensureScheduleInTx` in a transaction of its own (a read that finds the plan missing builds it). */
export async function ensureSchedule(eventId: string): Promise<void> {
  await withTransaction("catering.payments.schedule.ensure", async (tx) => {
    const event = await lockEventInTx(tx, eventId);
    await ensureScheduleInTx(tx, event as CateringEventRecord);
  });
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A plan laid out by hand: it adds up to the contract, its days in order; the money already counted is laid on it again. */
export async function setSchedule(eventId: string, input: { instalments: ReadonlyArray<{ label?: string | null; dueDay: string; amount: number }> }, actor: CateringActor): Promise<void> {
  requireKey(actor, CATERING_MONEY_KEYS.payments, "You cannot change an event's payment plan");
  await eventInScope(eventId, actor);
  const clock = await shopClock();
  const lines = Array.isArray(input.instalments) ? input.instalments : [];
  if (lines.length < 1 || lines.length > 12) throw new ValidationError({ instalments: ["From 1 to 12 instalments"] });
  const problems: Record<string, string[]> = {};
  const plan: InstalmentPlanLine[] = lines.map((line, index) => {
    const amount = clock.q(Number(line.amount));
    if (!DAY.test(String(line.dueDay ?? ""))) problems[`instalments.${index}.dueDay`] = ["A day as YYYY-MM-DD"];
    if (!Number.isFinite(amount) || amount <= 0) problems[`instalments.${index}.amount`] = ["An amount above 0"];
    return { label: textOrNull(line.label, 120) ?? `Instalment ${index + 1}`, dueDay: String(line.dueDay), amount };
  });
  if (Object.keys(problems).length) throw new ValidationError(problems);
  for (let index = 1; index < plan.length; index += 1) if (plan[index]!.dueDay < plan[index - 1]!.dueDay) throw new ValidationError({ instalments: ["Put the instalments in the order they fall due"] });
  await withTransaction("catering.payments.schedule.set", async (tx) => {
    const event = (await lockEventInTx(tx, eventId)) as CateringEventRecord;
    if (event.status === "closed" || event.status === "cancelled") throw new ConflictError(`Event ${event.number} is ${event.status}: its plan does not change`);
    const contract = clock.q(Number(event.contractTotal ?? 0));
    const sum = clock.q(plan.reduce((total, line) => total + line.amount, 0));
    if (contract > 0 && sum !== contract) throw new ValidationError({ instalments: [`The instalments add up to ${sum}; the contract is ${contract}`] });
    const before = await activeSchedule(event._id, tx);
    await replacePlanInTx(tx, event, plan, null, actor.operator.id, clock.q);
    await audit(
      actor.audit,
      {
        action: "UPDATE",
        resource: "cateringPayment",
        resourceId: event._id,
        resourceName: event.number,
        changes: { before: { instalments: before.map((row) => ({ dueDay: row.dueDay, amount: Number(row.amount) })) }, after: { instalments: plan.map((line) => ({ dueDay: line.dueDay, amount: line.amount })) } },
        metadata: { event: "schedule_set" },
      },
      { tx },
    );
  });
}

/** An instalment waived with its reason: nothing more is asked or reminded for it. Paid money stays counted. */
export async function waiveInstalment(eventId: string, instalmentId: string, input: { reason: string }, actor: CateringActor): Promise<void> {
  requireKey(actor, CATERING_MONEY_KEYS.payments, "You cannot waive an instalment");
  await eventInScope(eventId, actor);
  const reason = textOrNull(input.reason, 500);
  if (!reason || reason.length < 3) throw new ValidationError({ reason: ["Say why the instalment is waived"] });
  await withTransaction("catering.payments.instalment.waive", async (tx) => {
    const event = (await lockEventInTx(tx, eventId)) as CateringEventRecord;
    const [row] = await tx.select().from(ctrPaymentSchedule).where(and(eq(ctrPaymentSchedule._id, instalmentId), eq(ctrPaymentSchedule.eventId, event._id), eq(ctrPaymentSchedule.state, "active"))).limit(1);
    if (!row) throw new NotFoundError("Instalment");
    if (row.waivedAt) return;
    const now = new Date();
    await tx.update(ctrPaymentSchedule).set({ waivedAt: now, waivedReason: reason, waivedBy: actor.operator.id, updatedAt: now }).where(eq(ctrPaymentSchedule._id, row._id));
    await audit(actor.audit, { action: "UPDATE", resource: "cateringPayment", resourceId: event._id, resourceName: event.number, metadata: { event: "instalment_waived", instalment: row.label, amount: Number(row.amount), dueDay: row.dueDay, reason } }, { tx });
  });
}

/** The instalment a payment counts for: the one named, else the first with money left (not waived), else the last. */
export async function instalmentForPaymentInTx(tx: Tx, event: CateringEventRecord, instalmentId: string | null | undefined, q: (value: number) => number): Promise<{ row: ScheduleRow; left: number }> {
  const plan = await ensureScheduleInTx(tx, event);
  if (!plan.length) throw new ConflictError(`Event ${event.number} has no accepted quotation yet: there is nothing to pay`);
  const receipts = await tx.select().from(ctrEventReceipts).where(and(eq(ctrEventReceipts.eventId, event._id), inArray(ctrEventReceipts.status, ["received"])));
  const received = receivedByInstalment(receipts);
  const leftOf = (row: ScheduleRow) => q(Number(row.amount) - (received.get(row._id) ?? 0));
  if (instalmentId) {
    const row = plan.find((item) => item._id === instalmentId);
    if (!row) throw new NotFoundError("Instalment");
    return { row, left: Math.max(0, leftOf(row)) };
  }
  const open = plan.find((row) => !row.waivedAt && leftOf(row) > 0) ?? plan[plan.length - 1]!;
  return { row: open, left: Math.max(0, leftOf(open)) };
}
