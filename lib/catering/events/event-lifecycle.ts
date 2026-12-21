import { and, asc, eq, ne } from "drizzle-orm";
import { ctrEventSessions, customerProjects, projectLinks, quotations, type CateringEventRow } from "@/lib/pg/schema";
import type { Tx } from "@/lib/pg/transaction";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import { newId } from "@/lib/ids";
import { nextDocumentNumber, prepareDocumentNumber } from "@/lib/numbering";
import { PROJECT_PREFIX, projectsOn } from "../../projects/projects";
import { CATERING_KEYS, isDay, isTime, moneyOk, requireCatering, shopToday, textOrNull, type CateringActor } from "../catering-actor";
import { releaseSessionLogistics } from "../logistics/release";
import { assertConfirmAdvanceInTx } from "../payments/confirm-gate";
import { settleCancellationInTx } from "../payments/cancel-settlement";
import { releaseSessionProduction } from "../production/release";
import type { CateringEventView } from "./event-read";
import { EVENT_CANCELLABLE } from "./event-rules";
import { changeEvent, requireEditable, sessionOf } from "./events";
import { recordChangeInTx, setEventStatusInTx, touchEventInTx } from "./event-status";

/**
 * BT C1 Catering (D-805; §৫ Confirm, Cancel, one session cancelled or moved; §২ row 16's project).
 *
 * - **Confirm** (`catering.manage`): the quotation accepted (its terms in force) and the first advance paid. C2's
 *   `assertConfirmAdvanceInTx` judges the advance (Settings → Catering's share of the contract); `catering.confirm_override`
 *   confirms without it, with a reason (in the event, its history and the audit). In the same transaction the event gets
 *   its customer project (when Settings → Inventory has customer projects on), the quotation linked to it: the project's
 *   statement shows the event's money and C3/C4's costs.
 * - **Cancel** (`catering.cancel`) an event before it is served: C2's `settleCancellationInTx` keeps what the rule keeps and
 *   refunds the rest (`keepOverride` is C2's to allow); every planned session is cancelled and its cooking (C3) and logistics
 *   (C4) released.
 * - **Cancel one session**: the same for that session alone (the rule priced by its share and day). The last live session
 *   cancelled cancels the event; when the others were all served, the event is served.
 * - **Move a session** to another day: its cooking and logistics are released (C3 and C4 plan them again for the new day);
 *   the instalments' days stay as they were (§৫).
 */

const PROJECT_KIND = "customerProject";

/** The event's customer project, made once in the caller's transaction (the quotation linked). Null while projects are off. */
async function ensureProjectInTx(tx: Tx, row: CateringEventRow, actor: CateringActor, on: boolean): Promise<string | null> {
  if (row.projectId) return row.projectId;
  if (!on) return null;
  const sessions = await tx.select().from(ctrEventSessions).where(and(eq(ctrEventSessions.eventId, row._id), ne(ctrEventSessions.status, "cancelled"))).orderBy(asc(ctrEventSessions.serveDate));
  const first = sessions[0];
  const last = sessions[sessions.length - 1];
  const projectId = newId();
  const number = await nextDocumentNumber({ kind: PROJECT_KIND, prefix: PROJECT_PREFIX, seedFrom: { column: customerProjects.number }, tx });
  await tx.insert(customerProjects).values({
    _id: projectId,
    number,
    customerId: row.customerId,
    name: `${row.number}${row.title ? ` · ${row.title}` : ""}`.slice(0, 200),
    siteAddress: [first?.venue, first?.address].filter(Boolean).join(", ").slice(0, 500) || null,
    status: "open",
    budget: Number(row.contractTotal) > 0 ? Number(row.contractTotal) : null,
    startOn: first?.serveDate ?? null,
    endOn: last?.serveDate ?? null,
    note: `Catering event ${row.number}`,
    createdBy: actor.operator.id || null,
  });
  if (row.quotationId) {
    await tx
      .insert(projectLinks)
      .values({ _id: newId(), projectId, docKind: "quotation", docId: row.quotationId, linkedBy: actor.operator.id || null })
      .onConflictDoUpdate({ target: [projectLinks.docKind, projectLinks.docId], set: { projectId, linkedBy: actor.operator.id || null, updatedAt: new Date() } });
  }
  await touchEventInTx(tx, row._id, { projectId });
  await recordChangeInTx(tx, { eventId: row._id, kind: "updated", detail: { projectId, project: number } }, actor);
  return projectId;
}

export async function confirmEvent(eventId: string, input: { version?: number | null; override?: { reason: string } | null }, actor: CateringActor): Promise<CateringEventView> {
  const reason = input.override ? textOrNull(input.override.reason, 300) : null;
  if (input.override && !reason) throw new ValidationError({ "override.reason": ["Give the reason to confirm without the advance"] });
  if (input.override) requireCatering(actor, CATERING_KEYS.confirmOverride, "Confirming without the advance needs its own permission");
  const projects = await projectsOn();
  await prepareDocumentNumber({ kind: PROJECT_KIND, prefix: PROJECT_PREFIX, seedFrom: { column: customerProjects.number } });
  return changeEvent("catering.event.confirm", eventId, actor, input.version, async (tx, row) => {
    if (row.status === "confirmed" || row.status === "in_production") throw new ConflictError("This event is already confirmed");
    if (row.status !== "inquiry" && row.status !== "quoted") throw new ConflictError("This event cannot be confirmed now", { status: row.status });
    if (!row.termsId || !row.quotationId) throw new ConflictError("Its quotation must be accepted first");
    const [quotation] = await tx.select({ status: quotations.status, number: quotations.number }).from(quotations).where(eq(quotations._id, row.quotationId)).limit(1);
    if (quotation?.status !== "accepted") throw new ConflictError(`The quotation${quotation ? ` ${quotation.number}` : ""} is not accepted (it was changed after): send it and have it accepted again`);
    const [planned] = await tx.select({ id: ctrEventSessions._id }).from(ctrEventSessions).where(and(eq(ctrEventSessions.eventId, row._id), eq(ctrEventSessions.status, "planned"))).limit(1);
    if (!planned) throw new ConflictError("The event has no session left to serve");
    await assertConfirmAdvanceInTx(tx, { eventId: row._id, contractTotal: Number(row.contractTotal), override: reason ? { reason } : null }, actor);
    await setEventStatusInTx(tx, row._id, "confirmed", actor, reason ? `Confirmed without the advance: ${reason}` : null);
    if (reason) {
      await touchEventInTx(tx, row._id, { confirmOverrideReason: reason });
      await audit(actor.audit, { action: "STATUS_OVERRIDE", resource: "cateringEvent", resourceId: row._id, resourceName: row.number, changes: { after: { status: "confirmed", confirmOverrideReason: reason }, summary: `Event ${row.number} confirmed without its advance: ${reason}` } }, { tx });
    }
    await ensureProjectInTx(tx, { ...row, projectId: null }, actor, projects);
  });
}

/** The event's project made now (projects were off at the confirm, or it was confirmed before they were on). */
export async function ensureEventProject(eventId: string, input: { version?: number | null }, actor: CateringActor): Promise<CateringEventView> {
  const projects = await projectsOn();
  if (!projects) throw new ValidationError("Customer projects are switched off in Settings → Inventory");
  await prepareDocumentNumber({ kind: PROJECT_KIND, prefix: PROJECT_PREFIX, seedFrom: { column: customerProjects.number } });
  return changeEvent("catering.event.project", eventId, actor, input.version, async (tx, row) => {
    if (row.status === "cancelled") throw new ConflictError("This event is cancelled");
    if (row.projectId) return;
    await ensureProjectInTx(tx, row, actor, true);
  });
}

export interface CancelInput {
  version?: number | null;
  reason: string;
  /** C2: keep this amount instead of the rule's (C2 decides who may). */
  keepOverride?: number | null;
}

function cancelReasonOf(input: CancelInput): string {
  const reason = textOrNull(input.reason, 300);
  if (!reason) throw new ValidationError({ reason: ["Give the reason for the cancellation"] });
  if (input.keepOverride !== undefined && input.keepOverride !== null && !moneyOk(input.keepOverride)) throw new ValidationError({ keepOverride: ["Enter the amount kept"] });
  return reason;
}

/** Cancels the event's planned sessions and the event (in the caller's transaction), the money settled first. */
async function cancelWholeInTx(tx: Tx, row: CateringEventRow, input: CancelInput, reason: string, actor: CateringActor): Promise<void> {
  if (!(EVENT_CANCELLABLE as readonly string[]).includes(row.status)) throw new ConflictError(row.status === "cancelled" ? "This event is already cancelled" : "A served or closed event cannot be cancelled", { status: row.status });
  const settled = await settleCancellationInTx(tx, { eventId: row._id, sessionId: null, reason, keepOverride: input.keepOverride ?? null }, actor);
  const planned = await tx.select().from(ctrEventSessions).where(and(eq(ctrEventSessions.eventId, row._id), eq(ctrEventSessions.status, "planned")));
  const now = new Date();
  for (const session of planned) {
    await releaseSessionProduction(tx, session._id);
    await releaseSessionLogistics(tx, session._id);
    await tx.update(ctrEventSessions).set({ status: "cancelled", cancelledAt: now, cancelReason: reason, updatedAt: now }).where(eq(ctrEventSessions._id, session._id));
  }
  await setEventStatusInTx(tx, row._id, "cancelled", actor, reason);
  await recordChangeInTx(tx, { eventId: row._id, kind: "cancelled", detail: { kept: settled.kept, refunded: settled.refunded, sessions: planned.length }, reason }, actor);
}

export async function cancelEvent(eventId: string, input: CancelInput, actor: CateringActor): Promise<CateringEventView> {
  const reason = cancelReasonOf(input);
  return changeEvent("catering.event.cancel", eventId, actor, input.version, (tx, row) => cancelWholeInTx(tx, row, input, reason, actor), CATERING_KEYS.cancel);
}

export async function cancelSession(sessionId: string, input: CancelInput, actor: CateringActor): Promise<CateringEventView> {
  const reason = cancelReasonOf(input);
  const session = await sessionOf(sessionId);
  return changeEvent(
    "catering.session.cancel",
    session.eventId,
    actor,
    input.version,
    async (tx, row) => {
      requireEditable(row);
      const [current] = await tx.select().from(ctrEventSessions).where(eq(ctrEventSessions._id, session._id)).limit(1).for("update");
      if (!current) throw new NotFoundError("Session");
      if (current.status !== "planned") throw new ConflictError(current.status === "served" ? "This session was served" : "This session is already cancelled");
      const others = await tx.select({ id: ctrEventSessions._id, status: ctrEventSessions.status }).from(ctrEventSessions).where(and(eq(ctrEventSessions.eventId, row._id), ne(ctrEventSessions._id, current._id), ne(ctrEventSessions.status, "cancelled")));
      // The last live session: the whole booking is cancelled (§৫).
      if (others.length === 0) return cancelWholeInTx(tx, row, input, reason, actor);
      const settled = await settleCancellationInTx(tx, { eventId: row._id, sessionId: current._id, reason, keepOverride: input.keepOverride ?? null }, actor);
      await releaseSessionProduction(tx, current._id);
      await releaseSessionLogistics(tx, current._id);
      const now = new Date();
      await tx.update(ctrEventSessions).set({ status: "cancelled", cancelledAt: now, cancelReason: reason, updatedAt: now }).where(eq(ctrEventSessions._id, current._id));
      await touchEventInTx(tx, row._id);
      await recordChangeInTx(tx, { eventId: row._id, sessionId: current._id, kind: "session_cancelled", detail: { name: current.name, serveDate: current.serveDate, kept: settled.kept, refunded: settled.refunded }, reason }, actor);
      await audit(actor.audit, { action: "STATUS_CHANGE", resource: "cateringEvent", resourceId: row._id, resourceName: row.number, changes: { before: { session: current.name, status: "planned" }, after: { status: "cancelled", kept: settled.kept, refunded: settled.refunded }, summary: `Event ${row.number}: ${current.name} cancelled: ${reason}` } }, { tx });
      if (others.every((other) => other.status === "served")) await setEventStatusInTx(tx, row._id, "served", actor);
    },
    CATERING_KEYS.cancel,
  );
}

export interface MoveInput {
  version?: number | null;
  serveDate: string;
  serveAt?: string | null;
  endsAt?: string | null;
  reason?: string | null;
}

/** A planned session to another day (and time); its cooking and logistics released to be planned again. */
export async function moveSession(sessionId: string, input: MoveInput, actor: CateringActor): Promise<CateringEventView> {
  if (!isDay(input.serveDate)) throw new ValidationError({ serveDate: ["Choose the day"] });
  if (input.serveAt && !isTime(input.serveAt)) throw new ValidationError({ serveAt: ["Enter the serving time"] });
  if (input.endsAt && !isTime(input.endsAt)) throw new ValidationError({ endsAt: ["Enter the end time"] });
  const today = await shopToday();
  if (input.serveDate < today) throw new ValidationError({ serveDate: ["A session cannot move into the past"] });
  const session = await sessionOf(sessionId);
  return changeEvent("catering.session.move", session.eventId, actor, input.version, async (tx, row) => {
    requireEditable(row);
    const [current] = await tx.select().from(ctrEventSessions).where(eq(ctrEventSessions._id, session._id)).limit(1).for("update");
    if (!current) throw new NotFoundError("Session");
    if (current.status !== "planned") throw new ConflictError(current.status === "served" ? "This session was served" : "This session is cancelled");
    const serveAt = input.serveAt ?? current.serveAt;
    const endsAt = input.endsAt === undefined ? current.endsAt : input.endsAt || null;
    if (current.serveDate === input.serveDate && serveAt.slice(0, 5) === current.serveAt.slice(0, 5) && (endsAt ?? "").slice(0, 5) === (current.endsAt ?? "").slice(0, 5)) return;
    await releaseSessionProduction(tx, current._id);
    await releaseSessionLogistics(tx, current._id);
    await tx.update(ctrEventSessions).set({ serveDate: input.serveDate, serveAt, endsAt, departAt: null, updatedAt: new Date() }).where(eq(ctrEventSessions._id, current._id));
    await touchEventInTx(tx, row._id);
    const reason = textOrNull(input.reason, 300);
    const before = { serveDate: current.serveDate, serveAt: current.serveAt.slice(0, 5) };
    const after = { serveDate: input.serveDate, serveAt: serveAt.slice(0, 5) };
    await recordChangeInTx(tx, { eventId: row._id, sessionId: current._id, kind: "session_moved", detail: { before, after }, reason }, actor);
    await audit(actor.audit, { action: "UPDATE", resource: "cateringEvent", resourceId: row._id, resourceName: row.number, changes: { before, after, summary: `Event ${row.number}: ${current.name} moved to ${input.serveDate}${reason ? ` (${reason})` : ""}` } }, { tx });
  });
}

