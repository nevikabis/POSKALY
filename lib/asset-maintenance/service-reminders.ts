import { and, asc, eq, isNull, lte, ne, or } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { assetServicePlans, fixedAssets } from "@/lib/pg/schema";
import { dispatchNotification, staffRecipients } from "../notifications/dispatch";

/**
 * BT Wave 2 Lane H3 (D-785): the service-due reminder, run by the daily `asset-maintenance.daily` job inside the business's
 * scope. Each active planned service whose next due day has come (today or before) is told once per due day to whoever holds
 * `inventory.maintenance` at the asset's branch, through the existing notifications (the bell; the dedupe key keeps a person from
 * reading it twice). The plan's `reminded_due_day` is claimed first with a guarded update, so two runs at once tell it once;
 * when a ticket from the plan closes, the next due day moves on and that day will be told in its turn.
 */

export interface ServiceReminder {
  planId: string;
  assetId: string;
  title: string;
  dueDay: string;
}

/** Tells each due plan once; answers the plans told on this run. */
export async function remindDueServices(today: string): Promise<ServiceReminder[]> {
  const due = await db
    .select({ id: assetServicePlans._id, assetId: assetServicePlans.assetId, title: assetServicePlans.title, nextDueDay: assetServicePlans.nextDueDay, assetName: fixedAssets.name, locationId: fixedAssets.locationId })
    .from(assetServicePlans)
    .innerJoin(fixedAssets, eq(fixedAssets._id, assetServicePlans.assetId))
    .where(
      and(
        eq(assetServicePlans.status, "active"),
        eq(fixedAssets.status, "active"),
        lte(assetServicePlans.nextDueDay, today),
        or(isNull(assetServicePlans.remindedDueDay), ne(assetServicePlans.remindedDueDay, assetServicePlans.nextDueDay)),
      ),
    )
    .orderBy(asc(assetServicePlans.nextDueDay))
    .limit(500);
  const told: ServiceReminder[] = [];
  for (const plan of due) {
    const claimed = await db
      .update(assetServicePlans)
      .set({ remindedDueDay: plan.nextDueDay, updatedAt: new Date() })
      .where(and(eq(assetServicePlans._id, plan.id), eq(assetServicePlans.nextDueDay, plan.nextDueDay), or(isNull(assetServicePlans.remindedDueDay), ne(assetServicePlans.remindedDueDay, plan.nextDueDay))))
      .returning({ id: assetServicePlans._id });
    if (!claimed.length) continue;
    const locationId = plan.locationId ? String(plan.locationId) : null;
    await dispatchNotification({
      type: "system",
      recipients: await staffRecipients({ permission: "inventory.maintenance", locationId }).catch(() => []),
      link: `/inventory/maintenance/${String(plan.assetId)}`,
      dedupeKey: `asset_service_due:${String(plan.id)}:${plan.nextDueDay}`,
      data: { planId: String(plan.id), assetId: String(plan.assetId), dueDay: plan.nextDueDay },
      render: (t) => ({
        title: t("notifications.system.assetServiceDue.title", "Service due"),
        message: t("notifications.system.assetServiceDue.message", "{service} on {asset} was due on {day}.", { service: plan.title, asset: plan.assetName, day: plan.nextDueDay }),
      }),
    });
    told.push({ planId: String(plan.id), assetId: String(plan.assetId), title: plan.title, dueDay: plan.nextDueDay });
  }
  return told;
}
