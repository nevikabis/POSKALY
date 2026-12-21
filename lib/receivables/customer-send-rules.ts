/**
 * Money review, C2 item 4 — "Send reminder" and "Send statement" from the
 * receivables row and the customer's Statement tab: who may, when it can
 * work, and how often. Runtime-free, so the screens disable the buttons with
 * the same reasons the routes refuse with (customer-notices.ts sends).
 *
 * - A reminder goes out on every channel the customer can be reached on and
 *   the business has set up: email once SMTP is configured, a text once SMS
 *   is on and its sender passed a test. It is the automatic reminder's own
 *   message (its template, lib/marketing/templates.ts), sent now.
 * - A statement is emailed as a PDF, so it needs email set up and the
 *   customer's address.
 *
 * Permission: anyone who reads a customer's dues — the whole list
 * (`STATEMENT_PERMISSIONS.receivablesAging`) or the one customer's statement
 * (`customerStatement`) — may send them; no narrower key exists for writing
 * to a customer (customers.* is the record itself, notifications.* the
 * settings). The routes also check that the customer owes something at the
 * sender's branches.
 */

export const CUSTOMER_SEND_PERMISSIONS =["accounting.view", "reports.finance", "sales.receipt"] as const;

/** Per customer, whoever presses: one manual reminder an hour; a few statements (different periods) an hour. */
export const CUSTOMER_SEND_LIMITS = {
  reminder: { windowMs: 60 * 60 * 1000, max: 1 },
  statement: { windowMs: 60 * 60 * 1000, max: 3 },
} as const;

export type CustomerSendKind = keyof typeof CUSTOMER_SEND_LIMITS;

/** The business's channels that can reach a customer now. */
export interface CustomerDeliveryReady {
  email: boolean;
  sms: boolean;
}

/** Why a send cannot work; null when it can. */
export type CustomerSendBlock = "nothing_owed" | "no_channel" | "no_contact" | "no_email_setup" | "no_email";

export interface CustomerContactFacts {
  hasEmail: boolean;
  hasPhone: boolean;
}

/** The channels a reminder would use for this customer. */
export function reminderChannels(ready: CustomerDeliveryReady, contact: CustomerContactFacts): CustomerDeliveryReady {
  return { email: ready.email && contact.hasEmail, sms: ready.sms && contact.hasPhone };
}

export function reminderBlock(ready: CustomerDeliveryReady, contact: CustomerContactFacts, owed: number): CustomerSendBlock | null {
  if (!(owed > 0)) return "nothing_owed";
  if (!ready.email && !ready.sms) return "no_channel";
  const channels = reminderChannels(ready, contact);
  return channels.email || channels.sms ? null : "no_contact";
}

export function statementBlock(ready: CustomerDeliveryReady, contact: Pick<CustomerContactFacts, "hasEmail">): CustomerSendBlock | null {
  if (!ready.email) return "no_email_setup";
  return contact.hasEmail ? null : "no_email";
}

/** The refusal code a route answers a block with, and a rate limit with (the screens word them). */
export const CUSTOMER_SEND_BLOCKED = "CUSTOMER_SEND_BLOCKED";
export const CUSTOMER_SEND_LIMITED = "CUSTOMER_SEND_LIMITED";
export const CUSTOMER_SEND_FAILED = "CUSTOMER_SEND_FAILED";
