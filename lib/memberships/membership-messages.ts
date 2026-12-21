import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { customerPackages, customers, memberships } from "@/lib/pg/schema";
import { businessDay, resolveTimeZone } from "../dates/business-time";
import { laneNoticeText, queueModuleNotice } from "@/lib/port-shims/lane-notices";
import { noticeDay } from "@/lib/port-shims/lane-notices";
import { dispatchNotification } from "../notifications/dispatch";
import { getSettingsLean } from "../settings/settings-store";
import type { DailyResult } from "./expiry";

/**
 * CG3 W3-T6 (SV25 "Remind the customer N days before"): the message the daily job's `reminders` become. One text and one
 * email to the holder (the shop's own senders, their consent and the history as for any customer notice), once per holding
 * (`dedupeKey`). Never throws: a message must not fail the job.
 *
 * NT (D-660): the words are the notice catalogue's `membership_ending` (the branch's version, the business default, the
 * built-in words; the lane's own text when none renders), and WhatsApp and Telegram follow through the module-notice job,
 * as installments' reminders do. A plan sold at the till queues `membership_started`, `membership_renewed` (bought again
 * before the one held ends: the new period starts at the old end) or `package_bought` once the sale committed.
 */
export async function sendMembershipReminders(reminders: DailyResult["reminders"]): Promise<number> {
  if (reminders.length === 0) return 0;
  const settings = await getSettingsLean();
  const general = (settings.general ?? {}) as { storeName?: string; storePhone?: string };
  const shop = general.storeName?.trim() || "Your shop";
  const phone = general.storePhone?.trim() || "";
  let sent = 0;
  for (const reminder of reminders) {
    try {
      const [customer] = await getDb().select({ id: customers._id, name: customers.name, phone: customers.phone, email: customers.email, language: customers.language }).from(customers).where(eq(customers._id, reminder.customerId)).limit(1);
      if (!customer) continue;
      if (customer.phone || customer.email) {
        const values = { "membership.plan": reminder.name, "membership.ends": noticeDay(reminder.endsOn) };
        const smsNotice = customer.phone ? await laneNoticeText({ event: "membership_ending", channel: "sms", customerId: customer.id, locationId: reminder.locationId, values }) : null;
        const emailNotice = customer.email ? await laneNoticeText({ event: "membership_ending", channel: "email", customerId: customer.id, locationId: reminder.locationId, values }) : null;
        const result = await dispatchNotification({
          type: "membership_notice" as never,
          channels: { inApp: false, sms: true, email: true },
          settings,
          recipients: [{ customerId: customer.id, name: customer.name, ...(customer.phone ? { phone: customer.phone } : {}), ...(customer.email ? { email: customer.email } : {}), ...(customer.language ? { locale: customer.language } : {}) }],
          data: { holdingId: reminder.holdingId, kind: reminder.kind },
          dedupeKey: `membership_reminder:${reminder.holdingId}`,
          customerMessage: { kind: "service", event: "membershipReminder" as never },
          render: (t) => {
            const text = t("cg3MbMsg.reminder", "{shop}: your {name} ends on {date}. Visit us or call {phone} to keep it going.", { shop, name: reminder.name, date: reminder.endsOn, phone });
            const own = { title: t("cg3MbMsg.reminderTitle", "Your {name} ends soon", { name: reminder.name }), message: text, sms: text };
            return { ...own, ...(emailNotice ? { title: emailNotice.subject ?? own.title, message: emailNotice.text } : {}), sms: smsNotice?.text ?? own.sms };
          },
        });
        if (result.emails + result.texts > 0) sent += 1;
      }
      // WhatsApp and Telegram (the customer's consent decides; a holder with neither phone nor email may still have Telegram).
      await queueModuleNotice({ notice: "membership_ending", id: reminder.holdingId, ref: reminder.kind });
    } catch (error) {
      console.error("Memberships: a reminder could not be sent", reminder.holdingId, error);
    }
  }
  return sent;
}

/**
 * NT (D-660): after a sale that sold a plan committed, one notice per holding it made: a membership started (or renewed,
 * when it starts after the sale's day because the customer still held one), a package bought (not the package a
 * membership includes: the membership's notice covers it). Best effort, never throws.
 */
export async function queueHoldingNotices(saleId: string, now: Date = new Date()): Promise<number> {
  try {
    const db = getDb();
    const today = businessDay(now, resolveTimeZone((await getSettingsLean()).general?.timezone));
    const [members, packages] = await Promise.all([
      db.select({ id: memberships._id, startsOn: memberships.startsOn }).from(memberships).where(eq(memberships.saleId, saleId)),
      db.select({ id: customerPackages._id }).from(customerPackages).where(and(eq(customerPackages.saleId, saleId), isNull(customerPackages.membershipId))),
    ]);
    let queued = 0;
    for (const member of members) if (await queueModuleNotice({ notice: member.startsOn > today ? "membership_renewed" : "membership_started", id: member.id })) queued += 1;
    for (const held of packages) if (await queueModuleNotice({ notice: "package_bought", id: held.id })) queued += 1;
    return queued;
  } catch (error) {
    console.error("Memberships: the notices of sale", saleId, "could not be queued", error);
    return 0;
  }
}
