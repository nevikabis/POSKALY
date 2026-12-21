import { and, asc, eq, gte, inArray, isNull, lte } from "drizzle-orm";
import { BUSINESS_STATUSES, CATERING_MONEY_DAILY, registerJobHandler, registerTenantFanOut } from "@/lib/port-shims/jobs";
import { db } from "@/lib/pg/client";
import { ctrEventReceipts, ctrEvents, ctrPaymentSchedule, customers } from "@/lib/pg/schema";
import { businessDay } from "@/lib/dates/business-time";
import { formatAmount } from "@/lib/intl/money";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { normalizePhoneNumber } from "@/lib/sms/phone";
import { sendSms } from "@/lib/sms/sms";
import { readCateringSettings } from "../catering-settings";
import { addDays, cateringMoneyOn, shopClock } from "./payment-access";
import { receivedByInstalment } from "./payment-schedule";

/**
 * Catering C2 (D-806): the worker's side of an event's money, run from `GET /api/cron/port-jobs` (registered when this file
 * loads, as the hotel's jobs). It does nothing unless the shop is a catering business (`catering.events`).
 *
 *   catering.money-daily     hourly fan-out, run at the shop's 9 in the morning: one SMS per instalment falling due within
 *                            Settings → Catering's `reminderDaysBefore` days. Catering port: posmic's `catering.event-refunds`
 *                            (online refunds through the provider) is not ported.
 */
export function registerCateringMoneyJobs(): void {
  registerJobHandler(CATERING_MONEY_DAILY, CATERING_MONEY_DAILY.schema, async ({ at, timezone }) => {
    if (!(await cateringMoneyOn())) return;
    const now = new Date(at);
    await runInstalmentReminders(businessDay(now, timezone), now);
  });
  registerTenantFanOut({ key: "catering-money-daily", job: CATERING_MONEY_DAILY, cron: "25 * * * *", slotSeconds: 3600, localHour: 9, statuses: BUSINESS_STATUSES });
}

/** Events whose instalments are still asked for: a cancelled or closed event is never reminded. */
const REMINDED_STATUSES = ["confirmed", "in_production", "served"] as const;

export interface InstalmentReminderResult {
  checked: number;
  sent: number;
  skipped: number;
  failed: number;
}

/**
 * The instalments due from today to `reminderDaysBefore` days ahead, not waived, not yet reminded, with money left: the row is
 * claimed first (`reminded_at`, only while still empty) and then the text goes through the shop's SMS (`sendSms`, deduped by
 * `catering-reminder:<instalment>`), so a second run, or a run that fails half way, never texts twice. An instalment whose
 * event has no phone is claimed and counted skipped (the money tab shows it is due all the same).
 */
export async function runInstalmentReminders(today: string, now: Date = new Date()): Promise<InstalmentReminderResult> {
  const result: InstalmentReminderResult = { checked: 0, sent: 0, skipped: 0, failed: 0 };
  const settings = await readCateringSettings();
  const lead = Math.max(0, Math.min(60, Math.round(Number(settings.reminderDaysBefore ?? 2))));
  const until = addDays(today, lead);
  const rows = await db
    .select({ instalment: ctrPaymentSchedule, event: ctrEvents, customerName: customers.name, customerPhone: customers.phone })
    .from(ctrPaymentSchedule)
    .innerJoin(ctrEvents, eq(ctrEvents._id, ctrPaymentSchedule.eventId))
    .leftJoin(customers, eq(customers._id, ctrEvents.customerId))
    .where(
      and(
        eq(ctrPaymentSchedule.state, "active"),
        isNull(ctrPaymentSchedule.waivedAt),
        isNull(ctrPaymentSchedule.remindedAt),
        gte(ctrPaymentSchedule.dueDay, today),
        lte(ctrPaymentSchedule.dueDay, until),
        inArray(ctrEvents.status, [...REMINDED_STATUSES]),
      ),
    )
    .orderBy(asc(ctrPaymentSchedule.dueDay), asc(ctrPaymentSchedule._id))
    .limit(2000);
  if (rows.length === 0) return result;
  const eventIds = [...new Set(rows.map((row) => row.event._id))];
  const receipts = await db
    .select({ instalmentId: ctrEventReceipts.instalmentId, status: ctrEventReceipts.status, amount: ctrEventReceipts.amount })
    .from(ctrEventReceipts)
    .where(and(inArray(ctrEventReceipts.eventId, eventIds), eq(ctrEventReceipts.status, "received")));
  const received = receivedByInstalment(receipts);
  const clock = await shopClock(now);
  const shopSettings = await getSettingsLean();
  const shop = shopSettings.general?.storeName?.trim() || "us";
  const defaultCountry = (shopSettings as { sms?: { defaultCountry?: unknown } }).sms?.defaultCountry;
  for (const row of rows) {
    result.checked += 1;
    const left = clock.q(Number(row.instalment.amount) - (received.get(row.instalment._id) ?? 0));
    if (!(left > 0)) continue;
    // Claim the instalment: only the run that set `reminded_at` texts.
    const claimed = await db
      .update(ctrPaymentSchedule)
      .set({ remindedAt: now, updatedAt: now })
      .where(and(eq(ctrPaymentSchedule._id, row.instalment._id), isNull(ctrPaymentSchedule.remindedAt)))
      .returning({ id: ctrPaymentSchedule._id });
    if (claimed.length === 0) continue;
    const phone = row.event.contactPhone || row.customerPhone || null;
    const to = phone ? normalizePhoneNumber(phone, { defaultCountry: defaultCountry as never }) : null;
    if (!to) {
      result.skipped += 1;
      continue;
    }
    const name = row.event.contactName || row.customerName || "";
    const due = row.instalment.dueDay === today ? "today" : `on ${row.instalment.dueDay}`;
    const body = `${name ? `Dear ${name}, ` : ""}${formatAmount(left, clock.currency)} for your event ${row.event.number}${row.instalment.label ? ` (${row.instalment.label})` : ""} is due ${due}. Thank you, ${shop}.`.slice(0, 1000);
    const sent = await sendSms({
      to,
      body,
      category: "catering-reminder",
      dedupeKey: `catering-reminder:${row.instalment._id}`,
      maxAttempts: 2,
      customerMessage: row.event.customerId ? { customerId: row.event.customerId, kind: "automatic", event: "catering_instalment_reminder", sentBy: null } : undefined,
    });
    if (sent.status === "failed") result.failed += 1;
    else result.sent += 1;
  }
  return result;
}

registerCateringMoneyJobs();
