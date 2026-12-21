import { and, asc, eq, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { customerPackages, membershipPlans, memberships, packagePlans } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { recogniseUsageRemainder, postUsageRecognition } from "@/lib/port-shims/deferred-revenue";
import { addDays, businessDay, resolveTimeZone } from "../dates/business-time";
import { queueModuleNotice } from "@/lib/port-shims/lane-notices";
import { getSettingsLean } from "../settings/settings-store";
import { recordHoldingEvent, resumeDuePauses } from "./holding-store";

/**
 * CG3 W3-T6 (G13.1; D-526, F10.4, F11.3): the daily work of memberships and packages, for one tenant (the job runs it inside
 * `runTenant`; `packages/jobs` registers it from the join note). Idempotent: a second run the same day does nothing more.
 *
 * 1. Packages past their end date expire; what their unused visits still deferred is recognised as revenue
 *    (`recogniseUsageRemainder`, keyed once). Memberships past their end expire (their time schedule needs nothing more).
 * 2. Revenue of uses not yet on the books is posted (the recovery drain for the after-commit post).
 * 3. Holdings that end within their plan's reminder window, not yet reminded, are marked reminded and returned, so the
 *    messaging job can tell the customer (SV25 "Remind the customer N days before").
 *
 * NT (D-660): a holding that expired here is told of once its transaction committed (`membership_ended`, queued best effort;
 * a membership's included package goes with its membership and is not told of twice).
 */

export interface DailyResult {
  expiredPackages: number;
  expiredMemberships: number;
  recognised: number;
  posted: number;
  reminders: Array<{ kind: "package" | "membership"; holdingId: string; customerId: string; locationId: string; name: string; endsOn: string }>;
}

export async function runMembershipsDaily(options: { now?: Date } = {}): Promise<DailyResult> {
  const now = options.now ?? new Date();
  const settings = await getSettingsLean();
  const today = businessDay(now, resolveTimeZone(settings.general?.timezone));
  const db = getDb();
  const result: DailyResult = { expiredPackages: 0, expiredMemberships: 0, recognised: 0, posted: 0, reminders: [] };

  // Gym & Club fixes (C14): a pause whose last day has passed resumes by itself (before the expiry, so its new end counts).
  await resumeDuePauses(today);

  const endedPackages = await db
    .select({ id: customerPackages._id, customerId: customerPackages.customerId, name: customerPackages.name, membershipId: customerPackages.membershipId })
    .from(customerPackages)
    .where(and(eq(customerPackages.status, "active"), isNotNull(customerPackages.endsOn), lt(customerPackages.endsOn, today)))
    .orderBy(asc(customerPackages.endsOn))
    .limit(500);
  for (const held of endedPackages) {
    const expired = await withTransaction("memberships.expire", async (tx) => {
      const moved = await tx.update(customerPackages).set({ status: "expired", updatedAt: now }).where(and(eq(customerPackages._id, held.id), eq(customerPackages.status, "active"))).returning({ id: customerPackages._id });
      if (moved.length > 0) await recordHoldingEvent(tx, { holdingKind: "package", holdingId: held.id, customerId: held.customerId, kind: "expired", summary: `${held.name} expired` });
      return moved.length > 0;
    });
    if (expired && !held.membershipId) await queueModuleNotice({ notice: "membership_ended", id: held.id, ref: "package" });
    result.recognised += await recogniseUsageRemainder(held.id, { now });
    result.expiredPackages += 1;
  }

  const endedMemberships = await db
    .select({ id: memberships._id, customerId: memberships.customerId, name: memberships.planName })
    .from(memberships)
    .where(and(eq(memberships.status, "active"), lt(memberships.endsOn, today)))
    .limit(500);
  for (const held of endedMemberships) {
    const expired = await withTransaction("memberships.expire", async (tx) => {
      const moved = await tx.update(memberships).set({ status: "expired", updatedAt: now }).where(and(eq(memberships._id, held.id), eq(memberships.status, "active"))).returning({ id: memberships._id });
      if (moved.length > 0) await recordHoldingEvent(tx, { holdingKind: "membership", holdingId: held.id, customerId: held.customerId, kind: "expired", summary: `${held.name} expired` });
      return moved.length > 0;
    });
    if (expired) await queueModuleNotice({ notice: "membership_ended", id: held.id, ref: "membership" });
    result.expiredMemberships += 1;
  }

  result.posted = (await postUsageRecognition({ limit: 500 })).posted;

  // Reminders: the plan's window (days before the end) has started and the holder has not been reminded.
  const packageDue = await db
    .select({ id: customerPackages._id, customerId: customerPackages.customerId, locationId: customerPackages.locationId, name: customerPackages.name, endsOn: customerPackages.endsOn, days: packagePlans.remindDaysBefore })
    .from(customerPackages)
    .innerJoin(packagePlans, eq(packagePlans._id, customerPackages.packagePlanId))
    .where(and(eq(customerPackages.status, "active"), isNull(customerPackages.remindedAt), isNotNull(customerPackages.endsOn), isNotNull(packagePlans.remindDaysBefore), sql`${customerPackages.endsOn} <= ${today}::date + ${packagePlans.remindDaysBefore}`, sql`${customerPackages.endsOn} >= ${today}::date`))
    .limit(500);
  const membershipDue = await db
    .select({ id: memberships._id, customerId: memberships.customerId, locationId: memberships.locationId, name: memberships.planName, endsOn: memberships.endsOn, days: membershipPlans.remindDaysBefore })
    .from(memberships)
    .innerJoin(membershipPlans, eq(membershipPlans._id, memberships.planId))
    .where(and(eq(memberships.status, "active"), isNull(memberships.remindedAt), isNotNull(membershipPlans.remindDaysBefore), sql`${memberships.endsOn} <= ${today}::date + ${membershipPlans.remindDaysBefore}`, sql`${memberships.endsOn} >= ${today}::date`))
    .limit(500);
  for (const due of [...packageDue.map((row) => ({ ...row, kind: "package" as const })), ...membershipDue.map((row) => ({ ...row, kind: "membership" as const }))]) {
    const endsOn = due.endsOn as string;
    await withTransaction("memberships.remind", async (tx) => {
      const table = due.kind === "package" ? customerPackages : memberships;
      await tx.update(table).set({ remindedAt: now }).where(eq(table._id, due.id));
      await recordHoldingEvent(tx, { holdingKind: due.kind, holdingId: due.id, customerId: due.customerId, kind: "reminded", summary: `Reminder due: ends ${endsOn}` });
    });
    result.reminders.push({ kind: due.kind, holdingId: due.id, customerId: due.customerId, locationId: due.locationId, name: due.name, endsOn });
  }
  return result;
}

/** The first day a reminder for a holding ending on `endsOn` is due (tests and the screens' copy). */
export const reminderStart = (endsOn: string, daysBefore: number): string => addDays(endsOn, -daysBefore);
