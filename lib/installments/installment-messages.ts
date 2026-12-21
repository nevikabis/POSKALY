import { asc, eq } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { customers, installmentContracts, installmentScheduleLines, type InstallmentApplicationRow, type InstallmentContractRow } from "@/lib/pg/schema";
import { formatCurrency } from "@/lib/intl/money";
import { laneNoticeText, laneSendConnected } from "@/lib/port-shims/lane-notices";
import { dispatchNotification, staffRecipients, type NotificationContent } from "@/lib/notifications/dispatch";
import type { NotificationTranslator } from "@/lib/notifications/notification-text";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { INSTALLMENT_KEYS } from "./installment-gate";
import { liveLines, owedOn } from "./installment-rules";
import { installmentClock, lineMoneyOf, type InstallmentSettingsView } from "./installment-support";

/**
 * CG3 W3-T1 (IN-DG Messages I1–I5, F1 steps 3 and 5, F4 step 1): what installments tell people. Plain and respectful,
 * never threatening; amounts with the currency. Owner templates override them later (W4-T3). English text lives in
 * `packages/i18n/pending/C3IN.en.json` (`cg3InMsg.*`); the fallbacks here are the same words.
 *
 * Notification types `installment_application` (staff: an application waits) and `installment_notice` (the customer's
 * reminders and an application's decline) are added to the vocabulary by W3-J.
 */

export type ReminderStep = "before" | "day" | "late3" | "late7";

/** The day offset of each reminder step from the due date (IN14's four switches). */
export const REMINDER_OFFSETS: Readonly<Record<ReminderStep, number>> = { before: -3, day: 0, late3: 3, late7: 7 };

export function stepsOn(settings: Pick<InstallmentSettingsView, "remindBefore" | "remindOnDay" | "remindLate3" | "remindLate7">): ReminderStep[] {
  return [...(settings.remindBefore ? (["before"] as const) : []), ...(settings.remindOnDay ? (["day"] as const) : []), ...(settings.remindLate3 ? (["late3"] as const) : []), ...(settings.remindLate7 ? (["late7"] as const) : [])];
}

function shopOf(settings: Awaited<ReturnType<typeof getSettingsLean>>): { shop: string; phone: string } {
  const general = (settings.general ?? {}) as { storeName?: string; storePhone?: string };
  return { shop: general.storeName?.trim() || "Your shop", phone: general.storePhone?.trim() || "" };
}

export function reminderText(t: NotificationTranslator, step: ReminderStep, values: { shop: string; amount: string; goods: string; date: string; link: string | null; phone: string }): NotificationContent {
  const withLink = values.link !== null;
  const keyed = (key: string, fallback: string) => t(`cg3InMsg.reminder.${key}${withLink ? "" : "NoLink"}`, withLink ? fallback : fallback.replace(/ ?Pay here: \{link\}\.?| \{link\}/, ""), { ...values, link: values.link ?? "" });
  const text =
    step === "before"
      ? keyed("before", "{shop}: your payment of {amount} for {goods} is due on {date}. Pay here: {link}")
      : step === "day"
        ? keyed("day", "{shop}: your payment of {amount} is due today. Pay here: {link}")
        : step === "late3"
          ? keyed("late3", "{shop}: your payment of {amount} is 3 days late. Please pay to avoid a late fee: {link}")
          : keyed("late7", "{shop}: your payment of {amount} is 7 days late. Pay here: {link} or call us on {phone}.");
  return { title: t("cg3InMsg.reminder.title", "Payment reminder"), message: text, sms: text, ...(values.link ? { button: { label: t("cg3InMsg.reminder.pay", "Pay now"), url: values.link } } : {}) };
}

/** One reminder to the customer (F4 step 1). Answers whether something went or was queued. */
export async function sendReminder(input: { contract: InstallmentContractRow; lineId: string; step: ReminderStep; amount: number; dueOn: string; link: string | null; channels: readonly string[] }): Promise<boolean> {
  const settings = await getSettingsLean();
  const clock = await installmentClock();
  const [customer] = await getDb().select({ id: customers._id, name: customers.name, phone: customers.phone, email: customers.email, language: customers.language, off: customers.dueRemindersOff }).from(customers).where(eq(customers._id, input.contract.customerId)).limit(1);
  if (!customer || customer.off) return false;
  const { shop, phone } = shopOf(settings);
  // CG3 W4-J2 (W4-T3 wiring): the catalogue's words (branch version, business default, built-in) in place of the lane's own.
  const noticeEvent = input.step === "late3" || input.step === "late7" ? ("installment_late" as const) : ("installment_due" as const);
  const amountText = formatCurrency(input.amount, clock.currency);
  const noticeValues = { "installment.amount": amountText, "installment.dueDate": input.dueOn, "installment.contract": input.contract.number, "pay.link": input.link ?? "" };
  const smsNotice = input.channels.includes("sms") ? await laneNoticeText({ event: noticeEvent, channel: "sms", customerId: customer.id, locationId: input.contract.locationId, values: noticeValues }) : null;
  const emailNotice = input.channels.includes("email") ? await laneNoticeText({ event: noticeEvent, channel: "email", customerId: customer.id, locationId: input.contract.locationId, values: noticeValues }) : null;
  const result = await dispatchNotification({
    type: "installment_notice" as never,
    channels: { inApp: false, sms: input.channels.includes("sms"), email: input.channels.includes("email") },
    settings,
    recipients: [{ customerId: customer.id, name: customer.name, ...(customer.phone ? { phone: customer.phone } : {}), ...(customer.email ? { email: customer.email } : {}), ...(customer.language ? { locale: customer.language } : {}) }],
    data: { contractId: input.contract._id, lineId: input.lineId, step: input.step },
    dedupeKey: `installment_reminder:${input.lineId}:${input.step}`,
    customerMessage: { kind: "service", event: "installmentReminder" as never },
    render: (t) => {
      const own = reminderText(t, input.step, { shop, amount: amountText, goods: input.contract.goods[0]?.name ?? input.contract.number, date: input.dueOn, link: input.link, phone });
      if (!smsNotice && !emailNotice) return own;
      return { ...own, ...(emailNotice ? { title: emailNotice.subject ?? own.title, message: emailNotice.text } : {}), sms: smsNotice?.text ?? own.sms ?? own.message };
    },
  });
  // WhatsApp and Telegram, once per line and step (the `day` step shares its key with the handler's due-day notice).
  await laneSendConnected({ event: noticeEvent, customerId: customer.id, locationId: input.contract.locationId, values: noticeValues, dedupeKey: `installment:${input.contract._id}:reminder:${input.lineId}:${input.step}` });
  return result.emails + result.texts + result.duplicates > 0 || result.failed === 0;
}

/** F1 step 3: the approvers hear that an application waits (in-app; their own preferences push it). */
export async function notifyApprovers(application: Pick<InstallmentApplicationRow, "_id" | "number" | "locationId" | "goodsTotal">, customerName: string): Promise<void> {
  try {
    const clock = await installmentClock();
    const recipients = await staffRecipients({ permission: INSTALLMENT_KEYS.approve, locationId: application.locationId ?? null });
    await dispatchNotification({
      type: "installment_application" as never,
      channels: { inApp: true },
      recipients,
      link: `/installments/applications/${application._id}`,
      dedupeKey: `installment_application:${application._id}`,
      data: { applicationId: application._id },
      render: (t) => ({
        title: t("cg3InMsg.application.title", "Installment application {number}", { number: application.number }),
        message: t("cg3InMsg.application.message", "{customer} wants to buy {amount} on installments. It waits for your approval.", { customer: customerName, amount: formatCurrency(application.goodsTotal, clock.currency) }),
      }),
    });
  } catch (error) {
    console.error("Installments: the approvers could not be told", application._id, error);
  }
}

/** F1 step 5: the optional SMS of a decline. */
export async function sendDeclineMessage(application: Pick<InstallmentApplicationRow, "_id" | "number" | "customerId">): Promise<void> {
  if (!application.customerId) return;
  try {
    const settings = await getSettingsLean();
    const [customer] = await getDb().select({ id: customers._id, name: customers.name, phone: customers.phone, language: customers.language }).from(customers).where(eq(customers._id, application.customerId)).limit(1);
    if (!customer?.phone) return;
    const { shop, phone } = shopOf(settings);
    await dispatchNotification({
      type: "installment_notice" as never,
      channels: { inApp: false, sms: true, email: false },
      settings,
      recipients: [{ customerId: customer.id, name: customer.name, phone: customer.phone, ...(customer.language ? { locale: customer.language } : {}) }],
      dedupeKey: `installment_declined:${application._id}`,
      customerMessage: { kind: "service", event: "installmentDeclined" as never },
      render: (t) => {
        const text = t("cg3InMsg.declined", "{shop}: we could not approve your installment application {number} this time. Call us on {phone} to talk about it.", { shop, number: application.number, phone });
        return { title: t("cg3InMsg.declinedTitle", "Your installment application"), message: text, sms: text };
      },
    });
  } catch (error) {
    console.error("Installments: the decline message could not be sent", application._id, error);
  }
}

/**
 * I5: the receipt's schedule block for a sale that started a contract ("Installment contract IC-0042 · 6 × Br 3,000.00
 * monthly · first due 12 Dec · balance Br 18,000.00"); null for any other sale. The receipt model calls it (W3-J wiring).
 */
export async function installmentReceiptBlock(saleId: string, t?: NotificationTranslator): Promise<{ text: string; contractId: string; lines: Array<{ number: number; dueOn: string; amount: number }> } | null> {
  const [contract] = await getDb().select().from(installmentContracts).where(eq(installmentContracts.saleId, saleId)).limit(1);
  if (!contract) return null;
  const clock = await installmentClock();
  const rows = await getDb().select().from(installmentScheduleLines).where(eq(installmentScheduleLines.contractId, contract._id)).orderBy(asc(installmentScheduleLines.scheduleVersion), asc(installmentScheduleLines.number));
  const live = liveLines(rows.filter((row) => row.scheduleVersion === contract.scheduleVersion).map(lineMoneyOf));
  const first = live[0];
  const amount = first ? owedOn(first, clock.currency).total : 0;
  const values = {
    ref: contract.number,
    count: live.length,
    amount: formatCurrency(amount, clock.currency),
    frequency: contract.terms.frequency,
    date: first?.dueOn ?? contract.firstDueOn,
    balance: formatCurrency(contract.balance, clock.currency),
  };
  const fallback = `Installment contract ${values.ref} · ${values.count} × ${values.amount} ${values.frequency} · first due ${values.date} · balance ${values.balance}`;
  return {
    text: t ? t("cg3InMsg.receiptBlock", "Installment contract {ref} · {count} × {amount} {frequency} · first due {date} · balance {balance}", values) : fallback,
    contractId: contract._id,
    lines: live.map((line) => ({ number: line.number, dueOn: line.dueOn, amount: owedOn(line, clock.currency).total })),
  };
}
