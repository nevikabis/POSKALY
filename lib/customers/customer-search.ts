import "server-only";

import { and, asc, desc, eq, or, type SQL } from "drizzle-orm";
import { normalizePartyPhone, normalizeEmail } from "@/lib/parties/contact";
import { readPartyDefaults } from "@/lib/parties/party-settings";
import { partySearchCondition } from "@/lib/parties/party-store";
import { foldName } from "@/lib/parties/search-keys";
import { getDb } from "@/lib/pg/client";
import { customers } from "@/lib/pg/schema";
import { toSaleView } from "@/lib/customers/customers";
import { customerRecordOf, type CustomerRecord } from "@/lib/customers/customer-record";
import { groupPricingOf } from "@/lib/customers/customer-group-pricing";
import { getSettingsLean } from "@/lib/settings/settings-store";
import type { CustomerSaleView } from "@/lib/customers/customer-types";

/**
 * Who the till can ring a sale up for (main-app's `searchPOSCustomers`, on
 * one customer list instead of accounts and guest rows).
 *
 * Fast on purpose: every branch of the query is a prefix range on an index
 * (the name and phone search keys, the email), never a scan — a cashier
 * types with a queue in front of them. A number is also tried as typed and
 * read to E.164, so "01711-223344" finds "+8801711223344" exactly.
 *
 * Results: an exact phone or email match first, then names that start with
 * what was typed, then the rest; archived customers only when asked.
 */

const DEFAULT_LIMIT = 10;
/** Read a few more than shown, so the ranking has something to choose from. */
const READ_AHEAD = 3;

export async function searchCustomers(
  rawTerm: string,
  options: { limit?: number; includeArchived?: boolean } = {},
): Promise<CustomerSaleView[]> {
  const term = rawTerm.trim();
  if (term.length < 2) return [];
  const limit = Math.min(25, Math.max(1, options.limit ?? DEFAULT_LIMIT));
  const prefix = partySearchCondition("customer", term);
  if (!prefix) return [];

  const { defaultCountry } = await readPartyDefaults();
  const e164 = /\d{5,}/.test(term.replace(/\D/g, "")) ? normalizePartyPhone(term, { defaultCountry }) : undefined;
  const email = normalizeEmail(term);
  const exact: SQL[] = [];
  if (e164) exact.push(eq(customers.phone, e164));
  if (email) exact.push(eq(customers.email, email));

  const active = options.includeArchived ? undefined : eq(customers.isActive, true);
  const matches = exact.length > 0 ? or(...exact, prefix) : prefix;
  // The order MongoDB returned them in when nothing sorted them: as they were added.
  const found = (
    await getDb()
      .select()
      .from(customers)
      .where(and(active, matches))
      .orderBy(asc(customers._id))
      .limit(limit * READ_AHEAD)
  ).map(customerRecordOf);

  const folded = foldName(term);
  const rank = (customer: CustomerRecord): number => {
    if ((e164 && customer.phone === e164) || (email && customer.email === email)) return 0;
    const name = foldName(customer.name);
    if (name.startsWith(folded)) return 1;
    return 2;
  };
  const shown = found
    .map((customer) => ({ customer, rank: rank(customer) }))
    .sort((a, b) => a.rank - b.rank || a.customer.name.localeCompare(b.customer.name))
    .slice(0, limit)
    .map(({ customer }) => customer);
  // Their group's name, discount and colour (the till prices for them, lib/customers/group-pricing.ts) and their tier (CRM P6).
  const [groups, { loyalty }] = await Promise.all([groupPricingOf(shown.map((customer) => customer.groupId)), getSettingsLean()]);
  return shown.map((customer) => toSaleView(customer, groups, loyalty));
}

/**
 * The customers an offline till carries (T1's snapshot): the most recently
 * active first, the sale shape only.
 */
export async function listRecentCustomersForTill(limit = 500): Promise<CustomerSaleView[]> {
  const rows = (
    await getDb()
      .select()
      .from(customers)
      .where(eq(customers.isActive, true))
      .orderBy(desc(customers.updatedAt), desc(customers._id))
      .limit(Math.min(5000, Math.max(1, limit)))
  ).map(customerRecordOf);
  const [groups, { loyalty }] = await Promise.all([groupPricingOf(rows.map((customer) => customer.groupId)), getSettingsLean()]);
  return rows.map((customer) => toSaleView(customer, groups, loyalty));
}
