import "server-only";

import { eq } from "drizzle-orm";
import { audit, type AuditContext } from "@/lib/audit";
import { quantizeToCurrency } from "@/lib/intl/money";
import { db } from "@/lib/pg/client";
import { registers } from "@/lib/pg/schema";
import type { RegisterSessionRecord } from "@/lib/pos/register-session-record";

/**
 * Shifts in the Activity log: who opened a drawer and with how much, who
 * closed it and how the count came out, and who approved a count left
 * waiting. The Register sessions screen keeps the full X and Z reports; these
 * rows answer "who did what, when" next to everything else staff did.
 */

/** The register's name for the line; a failed read never fails the shift, which is already saved. */
async function registerNameOf(session: RegisterSessionRecord): Promise<string> {
  const register = await db
    .select({ name: registers.name })
    .from(registers)
    .where(eq(registers._id, session.registerId))
    .limit(1)
    .then((rows) => rows[0] ?? null)
    .catch(() => null);
  return register?.name || "a register";
}

const money = (amount: number, currency: string) => ({ money: quantizeToCurrency(amount, currency), currency });
const plain = (amount: number, currency: string) => `${quantizeToCurrency(amount, currency)} ${currency}`;

function sessionMetadata(session: RegisterSessionRecord): Record<string, unknown> {
  return { registerId: String(session.registerId), locationId: String(session.locationId), currency: session.currency };
}

export async function auditShiftOpened(context: AuditContext, session: RegisterSessionRecord): Promise<void> {
  const register = await registerNameOf(session);
  const note = session.openingNote ? `: ${session.openingNote}` : "";
  await audit(context, {
    action: "CREATE",
    resource: "registerSession",
    resourceId: String(session._id),
    resourceName: session.number,
    changes: {
      summary: `Opened drawer ${session.number} at ${register} with ${plain(session.openingFloat, session.currency)}${note}`,
      summaryKey: "shiftOpened",
      summaryValues: { number: session.number, register, float: money(session.openingFloat, session.currency) },
    },
    metadata: {
      ...sessionMetadata(session),
      openingFloat: session.openingFloat,
      ...(session.openingExpected !== undefined ? { openingExpected: session.openingExpected } : {}),
      ...(session.openingNote ? { openingNote: session.openingNote } : {}),
    },
  });
}

export async function auditShiftClosed(context: AuditContext, session: RegisterSessionRecord): Promise<void> {
  const closing = session.closing;
  if (!closing) return;
  const register = await registerNameOf(session);
  const difference = quantizeToCurrency(closing.totalVariance, session.currency);
  const summaryKey = difference === 0 ? "shiftClosedBalanced" : difference > 0 ? "shiftClosedOver" : "shiftClosedShort";
  const result = difference === 0 ? "the count matched" : `the count was ${plain(Math.abs(difference), session.currency)} ${difference > 0 ? "over" : "short"}`;
  const approval = closing.needsApproval ? " (waiting for approval)" : closing.approvedBy ? " (difference approved at the till)" : "";
  await audit(context, {
    action: "STATUS_CHANGE",
    resource: "registerSession",
    resourceId: String(session._id),
    resourceName: session.number,
    changes: {
      summary: `Closed drawer ${session.number} at ${register}; ${result}${approval}${closing.note ? `: ${closing.note}` : ""}`,
      summaryKey,
      summaryValues: { number: session.number, register, difference: money(Math.abs(difference), session.currency) },
    },
    metadata: {
      ...sessionMetadata(session),
      salesCount: closing.salesCount,
      expectedCash: closing.expected.cash,
      countedCash: closing.counted.cash,
      totalVariance: difference,
      ...(closing.cashLeft !== undefined ? { cashLeft: closing.cashLeft, cashDropped: closing.cashDropped } : {}),
      ...(closing.approvedBy ? { approvedBy: String(closing.approvedBy) } : {}),
      ...(closing.needsApproval ? { needsApproval: true } : {}),
    },
  });
}

export async function auditShiftCountApproved(context: AuditContext, session: RegisterSessionRecord): Promise<void> {
  const register = await registerNameOf(session);
  const difference = Math.abs(quantizeToCurrency(session.closing?.totalVariance ?? 0, session.currency));
  await audit(context, {
    action: "APPROVAL",
    resource: "registerSession",
    resourceId: String(session._id),
    resourceName: session.number,
    changes: {
      summary: `Approved the count of drawer ${session.number} at ${register}, ${plain(difference, session.currency)} off`,
      summaryKey: "shiftCountApproved",
      summaryValues: { number: session.number, register, difference: money(difference, session.currency) },
    },
    metadata: { ...sessionMetadata(session), totalVariance: session.closing?.totalVariance ?? 0 },
  });
}
