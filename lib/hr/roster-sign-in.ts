import "server-only";

import { and, asc, eq, gt, gte, lte } from "drizzle-orm";
import { employeeOfUser } from "@/lib/hr/employee-core";
import { hrOn } from "@/lib/hr/hr-switch";
import { branchTimeZones, businessTimeZone } from "@/lib/hr/hr-time-server";
import { getDb } from "@/lib/pg/client";
import { hrShifts, hrTimeEntries } from "@/lib/pg/schema";

/**
 * The roster's half of the sign-in gate (docs/HRM_PLAN.md P36, §4.14): whether
 * a person is on a published shift of theirs now, give or take the margin, or
 * clocked in. lib/auth/access-gates-server.ts asks only for someone a role
 * binds to the roster, so a business without the rule never reads this.
 */

export interface RosterSignInState {
  /** On a shift (within the margin) or clocked in. */
  open: boolean;
  /** When the next published shift opens, less the margin, within the week ahead. */
  opensAt: Date | null;
  /** The clock of that shift's branch. */
  timeZone: string | null;
}

const MINUTE = 60_000;
const LOOK_AHEAD_DAYS = 8;

/**
 * Null while HR is switched off: the rule does not apply (P37). Someone
 * without an HR file has no shift, so the rule keeps them out like anyone
 * off the roster.
 */
export async function rosterSignInState(userId: string | undefined, now: Date, marginMinutes: number): Promise<RosterSignInState | null> {
  if (!(await hrOn())) return null;
  const employee = userId ? await employeeOfUser(userId) : null;
  if (!employee) return { open: false, opensAt: null, timeZone: null };
  const db = getDb();
  const margin = marginMinutes * MINUTE;

  const [clockedIn] = await db
    .select({ _id: hrTimeEntries._id })
    .from(hrTimeEntries)
    .where(and(eq(hrTimeEntries.employeeId, employee._id), eq(hrTimeEntries.status, "open")))
    .limit(1);
  if (clockedIn) return { open: true, opensAt: null, timeZone: null };

  const [onShift] = await db
    .select({ _id: hrShifts._id })
    .from(hrShifts)
    .where(
      and(
        eq(hrShifts.employeeId, employee._id),
        eq(hrShifts.status, "published"),
        lte(hrShifts.startsAt, new Date(now.getTime() + margin)),
        gte(hrShifts.endsAt, new Date(now.getTime() - margin)),
      ),
    )
    .limit(1);
  if (onShift) return { open: true, opensAt: null, timeZone: null };

  const [next] = await db
    .select({ startsAt: hrShifts.startsAt, locationId: hrShifts.locationId })
    .from(hrShifts)
    .where(
      and(
        eq(hrShifts.employeeId, employee._id),
        eq(hrShifts.status, "published"),
        gt(hrShifts.startsAt, now),
        lte(hrShifts.startsAt, new Date(now.getTime() + LOOK_AHEAD_DAYS * 24 * 60 * MINUTE)),
      ),
    )
    .orderBy(asc(hrShifts.startsAt))
    .limit(1);
  if (!next) return { open: false, opensAt: null, timeZone: null };
  const timeZone = (await branchTimeZones([next.locationId])).get(next.locationId) ?? (await businessTimeZone());
  return { open: false, opensAt: new Date(next.startsAt.getTime() - margin), timeZone };
}
