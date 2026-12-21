import "server-only";

import { eq } from "drizzle-orm";
import { audit, createSystemAuditContext } from "@/lib/audit";
import { setMarketingConsent } from "@/lib/customers/marketing-consent";
import type { ConsentChannel } from "@/lib/marketing/marketing-values";
import { getDb } from "@/lib/pg/client";
import { campaignRecipients, customerMessages } from "@/lib/pg/schema/marketing";
import { customers } from "@/lib/pg/schema/parties";
import { runTransaction } from "@/lib/pg/transaction";

/**
 * What the outboxes learn about a customer's address, written to their
 * consent (docs/CRM_PLAN.md P17, §4.2):
 *
 * - Twilio refuses a text to a number that replied STOP (error 21610). Before
 *   this, the refusal only failed that one message and every campaign tried
 *   the number again, paying for nothing. Now the customer's SMS consent
 *   becomes `unsubscribed` (source `carrier_stop`), and the campaign's
 *   recipient row says why it was not sent.
 * - A mail server refuses an address for good (a hard bounce): their email
 *   consent becomes `invalid` (source `system`) until the address changes.
 *
 * Both reach the customer through the history row the message carries
 * (`customer_message_id`). Never throws: a bookkeeping write must not fail
 * the outbox that called it.
 */

async function customerOfMessage(customerMessageId: string) {
  const [row] = await getDb()
    .select({ customerId: customerMessages.customerId, name: customers.name })
    .from(customerMessages)
    .innerJoin(customers, eq(customers._id, customerMessages.customerId))
    .where(eq(customerMessages._id, customerMessageId))
    .limit(1);
  return row ?? null;
}

async function recordSignal(
  customerMessageId: string | null | undefined,
  channel: ConsentChannel,
  change: { to: "unsubscribed" | "invalid"; source: "carrier_stop" | "system"; summary: (name: string) => string },
): Promise<boolean> {
  if (!customerMessageId) return false;
  try {
    const customer = await customerOfMessage(customerMessageId);
    if (!customer) return false;
    const result = await runTransaction("marketing.consent.signal", (tx) =>
      setMarketingConsent(tx, { customerId: customer.customerId, channel, to: change.to, source: change.source }),
    );
    if (change.to === "unsubscribed") {
      await getDb()
        .update(campaignRecipients)
        .set({ status: "skipped", skipReason: "unsubscribed", updatedAt: new Date() })
        .where(eq(campaignRecipients.customerMessageId, customerMessageId));
    }
    if (result.changed) {
      await audit(createSystemAuditContext(), {
        action: "UPDATE",
        resource: "customer",
        resourceId: customer.customerId,
        resourceName: customer.name,
        changes: {
          summary: change.summary(customer.name),
          before: { [`${channel}Consent`]: result.from },
          after: { [`${channel}Consent`]: result.to },
        },
        metadata: { kind: "marketing_consent", channel, source: change.source, customerMessageId },
      });
    }
    return result.changed;
  } catch (error) {
    console.error(`the ${channel} consent signal could not be recorded:`, error);
    return false;
  }
}

/** Twilio 21610: the number replied STOP. Their SMS consent becomes `unsubscribed`. */
export function recordCarrierStop(customerMessageId: string | null | undefined): Promise<boolean> {
  return recordSignal(customerMessageId, "sms", {
    to: "unsubscribed",
    source: "carrier_stop",
    summary: (name) => `${name} replied STOP to a text: no more offers by SMS`,
  });
}

/** A hard bounce: the mail server refused the address for good. Their email consent becomes `invalid`. */
export function recordHardBounce(customerMessageId: string | null | undefined): Promise<boolean> {
  return recordSignal(customerMessageId, "email", {
    to: "invalid",
    source: "system",
    summary: (name) => `The mail server refused ${name}'s email address: no offers by email until it changes`,
  });
}

/** Whether a provider's refusal is Twilio's "this number replied STOP". */
export function isCarrierStop(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code !== undefined && Number(code) === 21610;
}
