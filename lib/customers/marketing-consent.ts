import "server-only";

import { eq } from "drizzle-orm";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { isValidId } from "@/lib/ids";
import { decideConsentChange, type ConsentChange } from "@/lib/customers/marketing-consent-rules";
import type { ConsentState } from "@/lib/marketing/marketing-values";
import { customerConsentEvents, customers } from "@/lib/pg/schema";
import type { Tx } from "@/lib/pg/transaction";

/**
 * The one way a customer's marketing consent is written (docs/CRM_PLAN.md
 * §4.2): the customer form, the till's quick add and its offline replay, the
 * import, the unsubscribe page, Twilio's STOP (21610) and a bounce all call
 * this, never the columns. In the caller's transaction it locks the
 * customer's row, decides by lib/customers/marketing-consent-rules.ts, writes
 * the change to `customer_consent_events` and moves the customer's
 * `<channel>_consent` and `<channel>_consent_at`.
 *
 * A caller whose save also changes the phone number or the email address
 * writes that first, in the same transaction, and passes `addressChanged`.
 * The activity log is the caller's (it knows the request); this writes none.
 */

export interface ConsentWrite extends ConsentChange {
  customerId: string;
  /** Who made it; null or absent: posify itself. */
  actor?: { id: string } | null;
}

export type ConsentResult =
  | { changed: true; from: ConsentState; to: ConsentState; eventId: string }
  | { changed: false; state: ConsentState; reason: "same" | "never_subscribed" | "stale" };

/** Applies one consent change in `tx`. Throws ValidationError for a change the rules refuse, NotFoundError for no customer. */
export async function setMarketingConsent(tx: Tx, input: ConsentWrite): Promise<ConsentResult> {
  if (!isValidId(input.customerId)) throw new NotFoundError("Customer");
  const id = input.customerId.toLowerCase();
  const [row] = await tx
    .select({
      phone: customers.phone,
      email: customers.email,
      smsConsent: customers.smsConsent,
      smsConsentAt: customers.smsConsentAt,
      emailConsent: customers.emailConsent,
      emailConsentAt: customers.emailConsentAt,
    })
    .from(customers)
    .where(eq(customers._id, id))
    .for("update");
  if (!row) throw new NotFoundError("Customer");

  const sms = input.channel === "sms";
  const decision = decideConsentChange(
    {
      state: sms ? row.smsConsent : row.emailConsent,
      at: sms ? row.smsConsentAt : row.emailConsentAt,
      hasAddress: Boolean(sms ? row.phone : row.email),
    },
    input,
  );
  if (decision.kind === "refuse") throw new ValidationError({ [decision.field]: [decision.message] });
  if (decision.kind === "skip") return { changed: false, state: decision.from, reason: decision.reason };

  const [event] = await tx
    .insert(customerConsentEvents)
    .values({
      customerId: id,
      channel: input.channel,
      fromState: decision.from,
      toState: decision.to,
      source: input.source,
      note: decision.note,
      byUserId: input.actor?.id ?? null,
      at: decision.at,
    })
    .returning({ _id: customerConsentEvents._id });
  await tx
    .update(customers)
    .set(sms ? { smsConsent: decision.to, smsConsentAt: decision.at } : { emailConsent: decision.to, emailConsentAt: decision.at })
    .where(eq(customers._id, id));
  return { changed: true, from: decision.from, to: decision.to, eventId: event!._id };
}
