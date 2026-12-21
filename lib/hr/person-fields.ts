import "server-only";

import { eq, sql } from "drizzle-orm";
import { employees, users } from "@/lib/pg/schema";
import type { Tx } from "@/lib/pg/transaction";

/**
 * Name, phone and job title live on the login and on the HR file alike
 * (docs/HRM_PLAN.md P2, §4.2); this is the one way either is written, so the
 * two never drift. The Team's `updateStaffMember`, the profile's own name and
 * phone, the HR file and the HR import all come through here, in the caller's
 * transaction: both rows change, or neither.
 *
 * Values arrive already checked and normalized (the phone in E.164 by
 * `normalizeStaffPhone`); a field left undefined is left alone, null clears it
 * (the name is never cleared).
 */
export interface PersonFields {
  name?: string;
  phone?: string | null;
  jobTitle?: string | null;
}

/** Writes the fields to the login and its HR file, starting from either. */
export async function writePersonFields(tx: Tx, target: { userId?: string | null; employeeId?: string | null }, fields: PersonFields): Promise<void> {
  const set: PersonFields = {};
  if (fields.name !== undefined) set.name = fields.name;
  if (fields.phone !== undefined) set.phone = fields.phone || null;
  if (fields.jobTitle !== undefined) set.jobTitle = fields.jobTitle || null;
  if (Object.keys(set).length === 0) return;

  let userId = target.userId ?? null;
  let employeeId = target.employeeId ?? null;
  if (employeeId && !userId) {
    const [row] = await tx.select({ userId: employees.userId }).from(employees).where(eq(employees._id, employeeId)).limit(1);
    userId = row?.userId ?? null;
  }
  if (userId && !employeeId) {
    const [row] = await tx.select({ _id: employees._id }).from(employees).where(eq(employees.userId, userId)).limit(1);
    employeeId = row?._id ?? null;
  }

  if (employeeId) {
    await tx
      .update(employees)
      .set({ ...set, version: sql`${employees.version} + 1`, updatedAt: new Date() })
      .where(eq(employees._id, employeeId));
  }
  if (userId) {
    // The login keeps "" for no job title, as the Team form always has.
    await tx
      .update(users)
      .set({ ...set, ...(set.jobTitle !== undefined ? { jobTitle: set.jobTitle ?? "" } : {}) })
      .where(eq(users.id, userId));
  }
}
