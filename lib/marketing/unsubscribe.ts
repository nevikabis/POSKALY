import "server-only";

import { eq } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { ValidationError } from "@/lib/api/errors";
import { audit, createSystemAuditContext } from "@/lib/audit";
import { setMarketingConsent } from "@/lib/customers/marketing-consent";
import type { ConsentChannel, ConsentState } from "@/lib/marketing/marketing-values";
import { readUnsubscribeToken } from "@/lib/marketing/unsubscribe-token";
import { getDb } from "@/lib/pg/client";
import { customers } from "@/lib/pg/schema/parties";
import { runTransaction } from "@/lib/pg/transaction";

/**
 * The unsubscribe link (docs/CRM_PLAN.md P17): opening it, or a mail client's
 * one-click "Unsubscribe" (RFC 8058), stops a customer's offers on that
 * channel (`unsubscribed`, source `unsubscribe_link`); the page's "Subscribe
 * again" takes it back, with no note needed (they did it themselves, §4.2
 * rule 3). Nobody is signed in: the sealed token is the only key, and it says
 * nothing about the customer to whoever holds it.
 *
 * Someone who never agreed stays `not_asked`, and a number or address marked
 * not working stays `invalid`: offers do not go to either, so the page says
 * the same to both.
 */

/** What the page and the API answer. */
export type UnsubscribeOutcome =
  | { valid: false }
  | { valid: true; channel: ConsentChannel; state: ConsentState; receivesOffers: boolean };

/** The token the "Send me a test" email links to: a page that changes nothing. */
export const TEST_UNSUBSCRIBE_TOKEN = "test";

async function customerOf(token: string) {
  const target = readUnsubscribeToken(token);
  if (!target) return null;
  const [row] = await getDb()
    .select({ id: customers._id, name: customers.name, smsConsent: customers.smsConsent, emailConsent: customers.emailConsent })
    .from(customers)
    .where(eq(customers._id, target.customerId))
    .limit(1);
  return row ? { ...row, channel: target.channel } : null;
}

function outcome(channel: ConsentChannel, state: ConsentState): UnsubscribeOutcome {
  return { valid: true, channel, state, receivesOffers: state === "subscribed" };
}

/** Where a link's customer stands, changing nothing. */
export async function unsubscribeState(token: string): Promise<UnsubscribeOutcome> {
  const customer = await customerOf(token);
  if (!customer) return { valid: false };
  return outcome(customer.channel, customer.channel === "sms" ? customer.smsConsent : customer.emailConsent);
}

async function change(token: string, to: "subscribed" | "unsubscribed", request?: NextRequest): Promise<UnsubscribeOutcome> {
  const customer = await customerOf(token);
  if (!customer) return { valid: false };
  const channel = customer.channel;
  let result;
  try {
    result = await runTransaction("marketing.unsubscribe", (tx) =>
      setMarketingConsent(tx, { customerId: customer.id, channel, to, source: "unsubscribe_link" }),
    );
  } catch (error) {
    // A number or address marked not working: no offers go, and the link cannot change that.
    if (error instanceof ValidationError) return unsubscribeState(token);
    throw error;
  }
  if (result.changed) {
    const label = channel === "sms" ? "SMS" : "email";
    await audit(
      { ...createSystemAuditContext(), ...(request ? { request } : {}) },
      {
        action: "UPDATE",
        resource: "customer",
        resourceId: customer.id,
        resourceName: customer.name,
        changes: {
          summary:
            to === "unsubscribed"
              ? `${customer.name} unsubscribed from offers by ${label}, from the link in an offer`
              : `${customer.name} subscribed again to offers by ${label}, from their unsubscribe link`,
          before: { [`${channel}Consent`]: result.from },
          after: { [`${channel}Consent`]: result.to },
        },
        metadata: { kind: "marketing_consent", channel, source: "unsubscribe_link" },
      },
    );
    return outcome(channel, result.to);
  }
  return outcome(channel, result.state);
}

/** The link opened, or a mail client's one-click: no more offers on that channel. */
export function unsubscribeByToken(token: string, request?: NextRequest): Promise<UnsubscribeOutcome> {
  return change(token, "unsubscribed", request);
}

/** "Subscribe again" on the page. */
export function resubscribeByToken(token: string, request?: NextRequest): Promise<UnsubscribeOutcome> {
  return change(token, "subscribed", request);
}
