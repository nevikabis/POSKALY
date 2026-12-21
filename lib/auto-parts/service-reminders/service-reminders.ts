import { and, asc, desc, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { customers, customerVehicles, serviceReminders, smsDeliveries, vehicleModels, vehicleOdometerReadings } from "@/lib/pg/schema";
import { newId } from "@/lib/ids";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { normalizePhoneNumber } from "@/lib/sms/phone";
import { retrySmsDelivery, sendSms } from "@/lib/sms/sms";
import { addDays, requireAny, shopToday, type AutoPartsViewer } from "@/lib/auto-parts/auto-parts-access";
import { DEFAULT_REMINDER_TEMPLATE, readAutoPartsSettings } from "@/lib/auto-parts/auto-parts-settings";
import { vehicleModelLabel } from "@/lib/auto-parts/fitment/fitment-rules";
import { dueWords, paceOf, reminderDue, reminderText } from "./service-schedule";

/**
 * BT P Auto Parts (D-777): the daily service reminder run, inside the business's scope (the `auto-parts.daily` job runs it
 * under runTenant). Every active vehicle with reminders on and a plan is checked (service-schedule.ts `reminderDue`): by
 * day (within the lead days of its due day) or by km (its projected km within the lead km of its due km, from its own pace
 * or the shop's). A due vehicle gets ONE `service_reminders` row per due point (the unique `due_key`): the row is claimed
 * first, then the SMS goes through the shop's messaging (`sendSms`, kept in the customer's message history, deduped by
 * the reminder's id), so a run that fails half way, or a second run, never texts twice. A vehicle whose customer has no
 * phone, or a shop whose SMS is not set up, is recorded `skipped` / `failed` with the reason.
 */

export interface ReminderRunResult {
  checked: number;
  queued: number;
  sent: number;
  skipped: number;
  failed: number;
}

const MAX_REMINDER_ATTEMPTS = 3;

export async function runServiceReminders(today: string): Promise<ReminderRunResult> {
  const result: ReminderRunResult = { checked: 0, queued: 0, sent: 0, skipped: 0, failed: 0 };
  const settings = await readAutoPartsSettings();
  if (!settings.remindersOn) return result;
  const shopSettings = await getSettingsLean();
  const shop = shopSettings.general?.storeName?.trim() || "your parts shop";
  const defaultCountry = (shopSettings as { sms?: { defaultCountry?: unknown } }).sms?.defaultCountry;
  const vehicles = await db
    .select({ vehicle: customerVehicles, customerName: customers.name, phone: customers.phone, model: vehicleModels })
    .from(customerVehicles)
    .innerJoin(customers, eq(customers._id, customerVehicles.customerId))
    .leftJoin(vehicleModels, eq(vehicleModels._id, customerVehicles.vehicleModelId))
    .where(and(eq(customerVehicles.status, "active"), eq(customerVehicles.remindersOn, true), or(isNotNull(customerVehicles.nextServiceOn), isNotNull(customerVehicles.nextServiceKm))))
    .orderBy(asc(customerVehicles._id))
    .limit(5000);
  if (vehicles.length === 0) return result;
  const ids = vehicles.map((row) => row.vehicle._id);
  const readings = await db
    .select({ vehicleId: vehicleOdometerReadings.customerVehicleId, readOn: vehicleOdometerReadings.readOn, readingKm: vehicleOdometerReadings.readingKm })
    .from(vehicleOdometerReadings)
    .where(inArray(vehicleOdometerReadings.customerVehicleId, ids))
    .orderBy(desc(vehicleOdometerReadings.readOn))
    .limit(50_000);
  const readingsOf = new Map<string, Array<{ readOn: string; readingKm: number }>>();
  for (const row of readings) (readingsOf.get(row.vehicleId) ?? readingsOf.set(row.vehicleId, []).get(row.vehicleId)!).push(row);
  for (const row of vehicles) {
    result.checked += 1;
    const v = row.vehicle;
    const due = reminderDue({
      nextServiceOn: v.nextServiceOn ?? null,
      nextServiceKm: v.nextServiceKm ?? null,
      lastOdometerKm: v.lastOdometerKm ?? null,
      lastOdometerOn: v.lastOdometerOn ?? null,
      pace: paceOf((readingsOf.get(v._id) ?? []).slice(0, 10)) ?? settings.kmPerDay,
      leadDays: settings.reminderLeadDays,
      leadKm: settings.reminderLeadKm,
      today,
    });
    if (!due) continue;
    const vehicleName = v.label ?? [row.model ? vehicleModelLabel(row.model, { years: false, engine: false }) : null, v.registration].filter(Boolean).join(" ") ?? "vehicle";
    const body = reminderText(settings.reminderTemplate ?? DEFAULT_REMINDER_TEMPLATE, { customer: row.customerName ?? "", vehicle: vehicleName || "vehicle", due: dueWords(due), shop }).slice(0, 1000);
    const to = row.phone ? normalizePhoneNumber(row.phone, { defaultCountry: defaultCountry as never }) : null;
    const [claimed] = await db.insert(serviceReminders).values({
        _id: newId(),
        customerVehicleId: v._id,
        dueKey: due.dueKey,
        dueOn: due.dueOn,
        dueKm: due.dueKm,
        trigger: due.trigger,
        status: to ? "queued" : "skipped",
        phone: to ?? row.phone ?? null,
        body,
        skipReason: to ? null : "The customer has no mobile number",
        attempts: to ? 1 : 0,
        lastAttemptOn: to ? today : null,
      }).onConflictDoUpdate({
        target: [serviceReminders.customerVehicleId, serviceReminders.dueKey],
        set: { status: "queued", phone: to, body, attempts: sql`${serviceReminders.attempts} + 1`, lastAttemptOn: today, updatedAt: new Date() },
        setWhere: and(
          sql`${to !== null}`,
          inArray(serviceReminders.status, ["failed", "queued"]),
          sql`${serviceReminders.attempts} < ${MAX_REMINDER_ATTEMPTS}`,
          sql`(${serviceReminders.lastAttemptOn} is null or ${serviceReminders.lastAttemptOn} < ${today})`,
        ),
      }).returning({ id: serviceReminders._id });
    if (!claimed) continue;
    const reminderId = claimed.id;
    if (!to) {
      result.skipped += 1;
      continue;
    }
    result.queued += 1;
    const dedupeKey = `service-reminder:${reminderId}`;
    const [delivery] = await db.select({ id: smsDeliveries._id, status: smsDeliveries.status }).from(smsDeliveries).where(eq(smsDeliveries.dedupeKey, dedupeKey)).limit(1);
    const sent = delivery?.status === "failed" || delivery?.status === "undelivered" ? await retrySmsDelivery(delivery.id) : await sendSms({
      to,
      body,
      category: "service-reminder",
      dedupeKey,
      maxAttempts: 2,
      customerMessage: { customerId: v.customerId, kind: "service" as const, event: "auto_parts_service_reminder", sentBy: null },
    });
    const ok = sent.status !== "failed";
    await db
      .update(serviceReminders)
      .set({ status: ok ? "sent" : "failed", sentAt: ok ? new Date() : null, skipReason: ok ? null : String((sent as { error?: unknown }).error ?? "SMS failed").slice(0, 200), updatedAt: new Date() })
      .where(eq(serviceReminders._id, reminderId));
    if (ok) result.sent += 1;
    else result.failed += 1;
  }
  return result;
}

/** The reminders of the last days (the back office's list), newest first. */
export async function recentServiceReminders(viewer: AutoPartsViewer, limit = 200) {
  requireAny(viewer, ["customers.view"]);
  const rows = await db
    .select({ reminder: serviceReminders, vehicleLabel: customerVehicles.label, registration: customerVehicles.registration, customerId: customerVehicles.customerId, customerName: customers.name })
    .from(serviceReminders)
    .innerJoin(customerVehicles, eq(customerVehicles._id, serviceReminders.customerVehicleId))
    .leftJoin(customers, eq(customers._id, customerVehicles.customerId))
    .orderBy(desc(serviceReminders.createdAt))
    .limit(Math.min(Math.max(limit, 1), 500));
  return rows.map((row) => ({
    id: row.reminder._id,
    customerVehicleId: row.reminder.customerVehicleId,
    vehicle: row.vehicleLabel ?? row.registration ?? "",
    customer: { id: row.customerId, name: row.customerName ?? "" },
    dueOn: row.reminder.dueOn ?? null,
    dueKm: row.reminder.dueKm ?? null,
    trigger: row.reminder.trigger,
    status: row.reminder.status,
    skipReason: row.reminder.skipReason ?? null,
    sentAt: row.reminder.sentAt?.toISOString() ?? null,
    createdAt: row.reminder.createdAt.toISOString(),
  }));
}

/** Vehicles whose service is due within `days` (the counter's call list), soonest first. */
export async function vehiclesDueSoon(viewer: AutoPartsViewer, until?: string) {
  requireAny(viewer, ["customers.view"]);
  const endDay = until ?? addDays(await shopToday(), (await readAutoPartsSettings()).reminderLeadDays);
  const rows = await db
    .select({ id: customerVehicles._id, label: customerVehicles.label, registration: customerVehicles.registration, customerId: customerVehicles.customerId, customerName: customers.name, phone: customers.phone, nextServiceOn: customerVehicles.nextServiceOn, nextServiceKm: customerVehicles.nextServiceKm, lastOdometerKm: customerVehicles.lastOdometerKm })
    .from(customerVehicles)
    .leftJoin(customers, eq(customers._id, customerVehicles.customerId))
    .where(and(eq(customerVehicles.status, "active"), sql`${customerVehicles.nextServiceOn} <= ${endDay}`))
    .orderBy(asc(customerVehicles.nextServiceOn))
    .limit(500);
  return rows;
}
