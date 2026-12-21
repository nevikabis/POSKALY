import "server-only";

import type * as z from "zod";
import type { LocationScope } from "@/lib/access/scope";
import { audit, type AuditContext } from "@/lib/audit";
import { approvalMetadata, approvalNote } from "@/lib/pos/manager-approval";
import type { PosActor } from "@/lib/pos/pos-actor";
import { addCashEvent, approveClosedVariance, closeRegisterSession, registerSessionTotals, seesExpectedCash, sessionRef } from "@/lib/pos/register-session";
import { auditShiftClosed, auditShiftCountApproved } from "@/lib/pos/register-session-audit";
import { registerSessionView, type RegisterSessionView } from "@/lib/pos/register-session-dto";
import type { SessionCashBodySchema, SessionCloseBodySchema } from "@/lib/sales/sale-schemas";
import { isTenderKind, type TenderKind } from "@/lib/settings/sections/tenders";
import type { RegisterSessionRecord } from "@/lib/pos/register-session-record";
import type { ManagerApprovalRecord } from "@/lib/sales/sale-record";

/**
 * The drawer's own routes (app/api/pos/registers/session/[id] and
 * app/api/sales/register-sessions/[id]/approve): the change, its Activity log
 * row, and the drawer as the till and the back office show it.
 */

/**
 * Notes into or out of the drawer (`pos.cash_in_out`, a cash-out within the
 * role's limit); idempotent on `requestId`. Past either, `approval` carries a
 * colleague's PIN (roles review 10), and the Activity log names them. A blind
 * count does not see what the drawer should hold until it is closed (shift R4).
 */
export async function recordDrawerCash(id: string, body: z.infer<typeof SessionCashBodySchema>, actor: PosActor): Promise<RegisterSessionView> {
  let approved: { approval: ManagerApprovalRecord | null } | null = null;
  const updated = await addCashEvent({
    ...sessionRef(id),
    kind: body.kind,
    amount: body.amount,
    reason: body.reason,
    operator: actor.operator,
    requestId: body.requestId,
    approval: body.approval ?? null,
    offline: body.offline === true,
    offlinePass: body.offlinePass ?? null,
    claimedAt: body.at ?? null,
    onApproval: (result) => {
      approved = result;
    },
  });
  const outcome = approved as { approval: ManagerApprovalRecord | null } | null;
  if (outcome) {
    const event = updated.cashEvents.find((entry) => entry.requestId === body.requestId);
    await audit(actor.audit, {
      action: "APPROVAL",
      resource: "registerSession",
      resourceId: String(updated._id),
      resourceName: updated.number,
      changes: {
        summary: `Cash ${body.kind === "no_sale" ? "drawer opened" : body.kind} ${event?.amount ?? body.amount} ${updated.currency} in drawer ${updated.number}: ${body.reason}${approvalNote(outcome.approval)}`,
      },
      metadata: {
        kind: body.kind,
        amount: event?.amount ?? body.amount,
        currency: updated.currency,
        requestId: body.requestId,
        ...approvalMetadata(outcome.approval),
      },
    });
  }
  return registerSessionView(updated, (await seesExpectedCash(actor.operator)) ? await registerSessionTotals(updated) : null);
}

/**
 * Close the drawer with what was counted, tender by tender: the Z report. A
 * close replayed from the outbox carries the counts; the expected side is
 * worked out here. Only the call that closed it is logged: a retried close
 * changes nothing.
 */
export async function closeDrawer(id: string, body: z.infer<typeof SessionCloseBodySchema>, actor: PosActor): Promise<RegisterSessionView> {
  const counted: Partial<Record<TenderKind, number>> = {};
  for (const [kind, value] of Object.entries(body.counted)) if (isTenderKind(kind)) counted[kind] = value;
  let justClosed: RegisterSessionRecord | null = null;
  const closed = await closeRegisterSession({
    ...sessionRef(id),
    counted,
    cashCount: body.cashCount ?? undefined,
    cashLeft: body.cashLeft ?? undefined,
    approval: body.approval ?? undefined,
    offline: body.offline === true,
    offlinePass: body.offlinePass ?? null,
    claimedClosedAt: body.closedAt ?? null,
    note: body.note ?? undefined,
    operator: actor.operator,
    requestId: body.requestId ?? undefined,
    onClosed: (session) => {
      justClosed = session;
    },
  });
  const closedNow = justClosed as RegisterSessionRecord | null;
  if (closedNow) await auditShiftClosed(actor.audit, closedNow);
  return registerSessionView(closed, null);
}

/**
 * Approve a drawer closed offline whose count was off past Settings → POS's
 * limit (shift R4, `pos.approve_variance`). Only the call that approved it is
 * logged.
 */
export async function approveDrawerVariance(params: { sessionId: string; userId: string; scope: LocationScope; audit: AuditContext }): Promise<RegisterSessionView> {
  let justApproved: RegisterSessionRecord | null = null;
  const approved = await approveClosedVariance({
    sessionId: params.sessionId,
    userId: params.userId,
    scope: params.scope,
    onApproved: (drawer) => {
      justApproved = drawer;
    },
  });
  const approvedNow = justApproved as RegisterSessionRecord | null;
  if (approvedNow) await auditShiftCountApproved(params.audit, approvedNow);
  return registerSessionView(approved, null);
}
