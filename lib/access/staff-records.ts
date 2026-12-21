import "server-only";
import { isValidId } from "@/lib/ids";

import { sql } from "drizzle-orm";
import { countByModel, foreignKeyPlaces, sqlPlace, type ReferencePlace } from "@/lib/locations/references";

/**
 * What a staff member has done in the business: every record that names them
 * by id. Sales, drawers, returns, stock moves, journals and the activity log
 * read a person's name from their account, so deleting an account that has
 * any of these leaves "—" where their name was (Q1, the owner's decision on
 * open question 4: such an account is suspended instead).
 *
 * The places are read from the schema (every foreign key to `users`), not
 * listed by hand, so a table added later is covered without anyone
 * remembering this file. Left out: what points at a person without being
 * their work — what is sent to them, how they reset a password, and their own
 * account (its branches, tills and roles, and what Better Auth keeps for it).
 * A texted code (PhoneOtp) counts, as it did on MongoDB.
 *
 * A person named inside a JSON document has no key to find them by; those
 * places are listed in `JSON_PLACES`.
 */
const NOT_THEIR_WORK = new Set(["User", "Notification", "PasswordReset"]);

/**
 * The person's own account, and what Better Auth keeps for it: never their records.
 * HRM (docs/HRM_PLAN.md §4.1): their HR file (which keeps going without the login,
 * SET NULL), their commission history and the commission rules made for them alone.
 */
const OWN_ACCOUNT_TABLES: ReadonlySet<string> = new Set([
  "users",
  "user_locations",
  "user_registers",
  "user_extra_roles",
  "user_branch_roles",
  "auth_sessions",
  "auth_accounts",
  "auth_two_factors",
  "employees",
  "staff_commission_rates",
  "commission_rules",
  // CRM 2 P51: the browsers they get push notifications in.
  "push_devices",
]);

const json = (fragment: unknown) => sql`${JSON.stringify(fragment)}::jsonb`;

/** Where a user id stands inside a JSON column: an approval, a cashier's closing totals, a document's history. */
const JSON_PLACES: ReadonlyArray<() => ReferencePlace> = [
  () => sqlPlace("sales", "Sale", (id) => sql`tax_exemption @> ${json({ by: id })} or approvals @> ${json([{ by: id }])}`),
  () => sqlPlace("sale_returns", "SaleReturn", (id) => sql`approval @> ${json({ by: id })}`),
  () => sqlPlace("register_cash_events", "RegisterSession", (id) => sql`approval @> ${json({ by: id })}`),
  () => sqlPlace("register_session_closings", "RegisterSession", (id) => sql`by_cashier @> ${json([{ cashierId: id }])}`),
  () => sqlPlace("transfers", "Transfer", (id) => sql`events @> ${json([{ actor: { userId: id } }])}`),
  () => sqlPlace("purchase_orders", "PurchaseOrder", (id) => sql`events @> ${json([{ actor: { userId: id } }])}`),
  () => sqlPlace("quotations", "Quotation", (id) => sql`events @> ${json([{ actor: { userId: id } }])}`),
];

/** Every place a record of someone's work names them, outside NOT_THEIR_WORK. */
export function userRecordPlaces(): ReferencePlace[] {
  return [
    ...foreignKeyPlaces("users", { includeCascade: true, skipTables: OWN_ACCOUNT_TABLES }),
    ...JSON_PLACES.map((place) => place()),
  ].filter((place) => !NOT_THEIR_WORK.has(place.model));
}

/** The kinds of record (MongoDB's model names) that hold a record in this person's name; empty when they have none. */
export async function staffRecords(userId: string): Promise<string[]> {
  if (!isValidId(userId)) return [];
  const counts = await countByModel(userRecordPlaces(), userId);
  return counts
    .filter(({ count }) => count > 0)
    .map(({ model }) => model)
    .sort();
}
