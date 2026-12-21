import "server-only";

import { desc, eq } from "drizzle-orm";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { resolveLocaleRouting } from "@/lib/i18n/locale-prefix";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { customerConsentEvents, customers, users } from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { setMarketingConsent } from "@/lib/customers/marketing-consent";
import {
  CONSENT_HISTORY_SHOWN,
  type CustomerBirthday,
  type CustomerMarketingView,
  type StaffConsentState,
} from "@/lib/customers/customer-marketing-fields";
import { CONSENT_CHANNELS, type ConsentChannel, type ConsentSource, type ConsentState } from "@/lib/marketing/marketing-values";

/**
 * A customer's marketing side (docs/CRM_PLAN.md §4.2, P2–P5) around the one
 * consent writer, `setMarketingConsent`: what the profile's Marketing card
 * reads, the consent a customer save carries (the form, the till's quick add,
 * the import), and the business's languages a customer may be given.
 */

/** The languages the business serves (Settings → General), its default first. */
export async function businessLanguages(): Promise<{ languages: string[]; defaultLanguage: string }> {
  const settings = await getSettingsLean();
  const routing = resolveLocaleRouting(settings.general as Parameters<typeof resolveLocaleRouting>[0]);
  return {
    languages: [routing.storeDefault, ...routing.enabled.filter((locale) => locale !== routing.storeDefault)],
    defaultLanguage: routing.storeDefault,
  };
}

/** Refuses a language the business does not serve (P5); null and absent pass. */
export async function assertBusinessLanguage(language: string | null | undefined): Promise<void> {
  if (!language) return;
  const { languages } = await businessLanguages();
  if (!languages.includes(language)) throw new ValidationError({ language: ["Choose one of the business's languages"] });
}

/** The columns a birthday writes; null clears all three. */
export function birthdayColumns(birthday: CustomerBirthday | null): {
  birthdayMonth: number | null;
  birthdayDay: number | null;
  birthYear: number | null;
} {
  return {
    birthdayMonth: birthday?.month ?? null,
    birthdayDay: birthday?.day ?? null,
    birthYear: birthday?.year ?? null,
  };
}

/** One channel's consent moved by a save, for the activity log. */
export interface ConsentMove {
  channel: ConsentChannel;
  from: ConsentState;
  to: ConsentState;
}

/**
 * The consent a customer save carries, in the save's transaction and after
 * its phone and email are written (`setMarketingConsent` reads them):
 *
 * - A channel the save ticks (`wanted`) moves there, by the rules.
 * - A channel whose number or address the save changed and did not tick
 *   starts again at `not_asked`: the new number's owner never agreed (§4.2).
 *
 * A refusal (subscribing someone who unsubscribed, without a note) throws,
 * and the save rolls back with it, unless `lenient`: the till and the import
 * then leave that channel as it is and carry on.
 */
export async function applySaveConsent(
  tx: Tx,
  input: {
    customerId: string;
    wanted: Partial<Record<ConsentChannel, StaffConsentState>>;
    addressChanged?: Partial<Record<ConsentChannel, boolean>>;
    source: ConsentSource;
    note?: string | null;
    actor?: { id: string } | null;
    /** When it was agreed: an offline till's own time. */
    at?: Date;
    lenient?: boolean;
    /** With `lenient`: told each channel the rules refused. */
    onRefused?: (channel: ConsentChannel) => void;
  },
): Promise<ConsentMove[]> {
  const moves: ConsentMove[] = [];
  for (const channel of CONSENT_CHANNELS) {
    const addressChanged = input.addressChanged?.[channel] === true;
    const to: ConsentState | undefined = input.wanted[channel] ?? (addressChanged ? "not_asked" : undefined);
    if (!to) continue;
    try {
      const result = await setMarketingConsent(tx, {
        customerId: input.customerId,
        channel,
        to,
        source: input.source,
        note: input.note ?? null,
        addressChanged,
        actor: input.actor && isValidId(input.actor.id) ? { id: input.actor.id.toLowerCase() } : null,
        ...(input.at ? { at: input.at } : {}),
      });
      if (result.changed) moves.push({ channel, from: result.from, to: result.to });
    } catch (error) {
      if (input.lenient && error instanceof ValidationError) {
        input.onRefused?.(channel);
        continue;
      }
      throw error;
    }
  }
  return moves;
}

/** The activity log's before and after for consent moves: `{ smsConsent: … }`. */
export function consentAuditSides(moves: readonly ConsentMove[]): { before: Record<string, ConsentState>; after: Record<string, ConsentState> } {
  const before: Record<string, ConsentState> = {};
  const after: Record<string, ConsentState> = {};
  for (const move of moves) {
    before[`${move.channel}Consent`] = move.from;
    after[`${move.channel}Consent`] = move.to;
  }
  return { before, after };
}

/**
 * One channel's consent from the profile's Marketing card (P3): a note is
 * needed to subscribe someone who unsubscribed. Returns the move, or null
 * when nothing changed (already so, or "no" from someone never asked).
 */
export async function changeCustomerConsent(
  customerId: string,
  input: { channel: ConsentChannel; to: StaffConsentState; note?: string },
  actor: { id: string },
): Promise<{ move: ConsentMove | null; name: string }> {
  if (!isValidId(customerId)) throw new NotFoundError("Customer");
  const id = customerId.toLowerCase();
  return withTransaction("customer.consent", async (tx) => {
    const [customer] = await tx.select({ name: customers.name }).from(customers).where(eq(customers._id, id)).limit(1);
    if (!customer) throw new NotFoundError("Customer");
    const result = await setMarketingConsent(tx, {
      customerId: id,
      channel: input.channel,
      to: input.to,
      source: "in_store",
      note: input.note ?? null,
      actor: isValidId(actor.id) ? { id: actor.id.toLowerCase() } : null,
    });
    return {
      move: result.changed ? { channel: input.channel, from: result.from, to: result.to } : null,
      name: customer.name,
    };
  });
}

/** What the profile's Marketing card shows of a customer, or null. */
export async function readCustomerMarketing(customerId: string): Promise<CustomerMarketingView | null> {
  if (!isValidId(customerId)) return null;
  const id = customerId.toLowerCase();
  const db = getDb();
  const [[row], events, languages] = await Promise.all([
    db
      .select({
        phone: customers.phone,
        email: customers.email,
        smsConsent: customers.smsConsent,
        smsConsentAt: customers.smsConsentAt,
        emailConsent: customers.emailConsent,
        emailConsentAt: customers.emailConsentAt,
        birthdayMonth: customers.birthdayMonth,
        birthdayDay: customers.birthdayDay,
        birthYear: customers.birthYear,
        language: customers.language,
      })
      .from(customers)
      .where(eq(customers._id, id))
      .limit(1),
    db
      .select({
        id: customerConsentEvents._id,
        channel: customerConsentEvents.channel,
        from: customerConsentEvents.fromState,
        to: customerConsentEvents.toState,
        source: customerConsentEvents.source,
        note: customerConsentEvents.note,
        byName: users.name,
        at: customerConsentEvents.at,
      })
      .from(customerConsentEvents)
      .leftJoin(users, eq(users.id, customerConsentEvents.byUserId))
      .where(eq(customerConsentEvents.customerId, id))
      .orderBy(desc(customerConsentEvents.at), desc(customerConsentEvents._id))
      .limit(CONSENT_HISTORY_SHOWN),
    businessLanguages(),
  ]);
  if (!row) return null;
  return {
    sms: { state: row.smsConsent, at: row.smsConsentAt?.toISOString() ?? null },
    email: { state: row.emailConsent, at: row.emailConsentAt?.toISOString() ?? null },
    hasPhone: Boolean(row.phone),
    hasEmail: Boolean(row.email),
    birthday:
      row.birthdayMonth !== null && row.birthdayDay !== null
        ? { month: row.birthdayMonth, day: row.birthdayDay, ...(row.birthYear !== null ? { year: row.birthYear } : {}) }
        : null,
    language: row.language,
    events: events.map((event) => ({
      id: event.id,
      channel: event.channel,
      from: event.from,
      to: event.to,
      source: event.source,
      note: event.note,
      byName: event.byName ?? null,
      at: event.at.toISOString(),
    })),
    languages: languages.languages,
    defaultLanguage: languages.defaultLanguage,
  };
}
