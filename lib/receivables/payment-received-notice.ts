import "server-only";

import { eq } from "drizzle-orm";
import { resolveTimeZone } from "@/lib/dates/business-time";
import { formatCurrency } from "@/lib/intl/money";
import { commonTemplateValues, customerNoticeContent, loadAutomaticTemplate, renderTemplateWith } from "@/lib/marketing/templates";
import { dispatchNotification } from "@/lib/notifications/dispatch";
import { db } from "@/lib/pg/client";
import { customers } from "@/lib/pg/schema/parties";
import type { CustomerReceiptRecord } from "@/lib/receivables/receipt-records";
import { normalizeNotificationSettings } from "@/lib/settings/sections/notifications";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * "Payment received" (docs/CRM_PLAN.md P14): when a customer pays what they
 * owe, a thank-you saying how much arrived, on which day, and what they still
 * owe. Settings → Notifications → Customers switches it on (off for a new
 * business), in the words of its template (Marketing → Templates), in the
 * customer's language. Sent once per receipt (its dedupe key), after the
 * receipt is saved; never fails the receipt.
 */
export async function sendPaymentReceivedNotice(receipt: Pick<CustomerReceiptRecord, "_id" | "customerId" | "amount" | "currency" | "receivedAt">) {
  const settings = await getSettingsLean();
  const channels = normalizeNotificationSettings(settings.notifications).customers.paymentReceived;
  if (!channels.email && !channels.sms) return null;
  const [customer] = await db
    .select({
      name: customers.name,
      email: customers.email,
      phone: customers.phone,
      language: customers.language,
      isActive: customers.isActive,
      balanceDue: customers.balanceDue,
    })
    .from(customers)
    .where(eq(customers._id, receipt.customerId))
    .limit(1);
  if (!customer?.isActive || (!customer.email && !customer.phone)) return null;
  const timeZone = resolveTimeZone(settings.general?.timezone);
  const template = await loadAutomaticTemplate("paymentReceived");
  return dispatchNotification({
    type: "payment_received",
    customerNotice: "paymentReceived",
    settings,
    recipients: [
      {
        customerId: receipt.customerId,
        name: customer.name,
        email: customer.email ?? undefined,
        phone: customer.phone ?? undefined,
        locale: customer.language ?? undefined,
      },
    ],
    data: { customerId: receipt.customerId, receiptId: receipt._id, amount: receipt.amount },
    dedupeKey: `payment_received:${receipt._id}`,
    customerMessage: { kind: "automatic", event: "paymentReceived" },
    render: (t) =>
      customerNoticeContent(
        t,
        renderTemplateWith({
          event: "paymentReceived",
          t,
          defaultLocale: settings.general?.defaultLanguage,
          values: {
            ...commonTemplateValues({ settings, customerName: customer.name }),
            amount: formatCurrency(receipt.amount, receipt.currency),
            due: formatCurrency(Math.max(0, customer.balanceDue), receipt.currency),
            date: new Intl.DateTimeFormat(t.locale, { dateStyle: "medium", timeZone }).format(receipt.receivedAt),
          },
          template,
        }),
        customer.name,
      ),
  });
}
