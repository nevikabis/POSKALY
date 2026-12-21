import "server-only";

import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import { ApiError, AuthorizationError, NotFoundError } from "@/lib/api/errors";
import type { AccountingActor } from "@/lib/accounting/accounting-actor";
import { auditCreate, auditUpdate } from "@/lib/audit";
import type { HrColour, LeaveAccrual } from "@/lib/hr/hr-values";
import type { LeaveTypeInput, LeaveTypeUpdate } from "@/lib/hr/leave-schemas";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { hrLeaveLedger, hrLeaveTypes } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";

/**
 * HR → Leave → Types (docs/HRM_PLAN.md P20): each kind of leave, how many
 * days a year, given at once or a twelfth a month, what carries over, whether
 * it may go below zero, and when it asks for a document. A type is never
 * deleted (its ledger lines name it), only switched off, which stops new
 * requests and new grants. The kinds are the business's setup, so only
 * someone who works at every branch changes them.
 */

export interface LeaveTypeView {
  id: string;
  name: string;
  paid: boolean;
  yearlyDays: number;
  accrual: LeaveAccrual;
  carryOverMaxDays: number | null;
  allowNegative: boolean;
  documentAfterDays: number | null;
  colour: HrColour;
  position: number;
  isActive: boolean;
}

/** Who changes leave and holidays: the accounting actor's shape (who, which branches, what they hold, the audit context). */
export type LeaveActor = AccountingActor;

/** Refuses a change to the whole business's leave setup from someone kept to some branches. */
export function assertWholeBusiness(actor: Pick<LeaveActor, "scope">): void {
  if (actor.scope.locationIds !== null) {
    throw new AuthorizationError("Only someone who works at every branch changes this: it applies at every branch");
  }
}

const VIEW = {
  id: hrLeaveTypes._id,
  name: hrLeaveTypes.name,
  paid: hrLeaveTypes.paid,
  yearlyDays: hrLeaveTypes.yearlyDays,
  accrual: hrLeaveTypes.accrual,
  carryOverMaxDays: hrLeaveTypes.carryOverMaxDays,
  allowNegative: hrLeaveTypes.allowNegative,
  documentAfterDays: hrLeaveTypes.documentAfterDays,
  colour: hrLeaveTypes.colour,
  position: hrLeaveTypes.position,
  isActive: hrLeaveTypes.isActive,
};

/** The leave types in their order; the switched-off ones too when asked. */
export async function listLeaveTypes(options: { includeInactive?: boolean } = {}): Promise<LeaveTypeView[]> {
  return getDb()
    .select(VIEW)
    .from(hrLeaveTypes)
    .where(options.includeInactive ? undefined : eq(hrLeaveTypes.isActive, true))
    .orderBy(asc(hrLeaveTypes.position), asc(hrLeaveTypes.createdAt));
}

/** One leave type; 404 when there is none. */
export async function getLeaveType(id: string): Promise<LeaveTypeView> {
  if (!isValidId(id)) throw new NotFoundError("Leave type");
  const [row] = await getDb().select(VIEW).from(hrLeaveTypes).where(eq(hrLeaveTypes._id, id)).limit(1);
  if (!row) throw new NotFoundError("Leave type");
  return row;
}

async function assertNameFree(name: string, exceptId?: string): Promise<void> {
  const [clash] = await getDb()
    .select({ _id: hrLeaveTypes._id })
    .from(hrLeaveTypes)
    .where(and(sql`lower(${hrLeaveTypes.name}) = lower(${name})`, exceptId ? ne(hrLeaveTypes._id, exceptId) : undefined))
    .limit(1);
  if (clash) throw new ApiError("There is already a leave type with that name", 409, "LEAVE_TYPE_NAME_TAKEN");
}

export async function createLeaveType(input: LeaveTypeInput, actor: LeaveActor): Promise<LeaveTypeView> {
  assertWholeBusiness(actor);
  await assertNameFree(input.name);
  const created = await withTransaction("hr.leave-type.create", async (tx) => {
    const [{ next }] = await tx.select({ next: sql<number>`coalesce(max(${hrLeaveTypes.position}) + 1, 0)::int` }).from(hrLeaveTypes);
    const [row] = await tx
      .insert(hrLeaveTypes)
      .values({ ...input, position: next ?? 0 })
      .returning(VIEW);
    return row!;
  });
  await auditCreate(actor.audit, "leaveType", created.id, { ...created }, created.name);
  return created;
}

export async function updateLeaveType(id: string, patch: LeaveTypeUpdate, actor: LeaveActor): Promise<LeaveTypeView> {
  assertWholeBusiness(actor);
  const before = await getLeaveType(id);
  if (patch.name !== undefined && patch.name.toLowerCase() !== before.name.toLowerCase()) await assertNameFree(patch.name, id);
  if (patch.accrual !== undefined && patch.accrual !== before.accrual) {
    // Upfront grants and monthly accruals are keyed differently: switching mid-way would give a year twice.
    const [given] = await getDb()
      .select({ _id: hrLeaveLedger._id })
      .from(hrLeaveLedger)
      .where(and(eq(hrLeaveLedger.leaveTypeId, id), inArray(hrLeaveLedger.kind, ["grant", "accrual"])))
      .limit(1);
    if (given) throw new ApiError("Days of this type were already given; make a new leave type to give them another way", 409, "LEAVE_TYPE_ACCRUAL_LOCKED");
  }
  const [after] = await getDb()
    .update(hrLeaveTypes)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(hrLeaveTypes._id, id))
    .returning(VIEW);
  if (!after) throw new NotFoundError("Leave type");
  await auditUpdate(actor.audit, "leaveType", id, { ...before }, { ...after }, after.name);
  return after;
}
