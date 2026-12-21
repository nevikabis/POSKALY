import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { at, idPk, idRef, timestamps, table } from "../columns";
import { customers } from "./parties";

/**
 * posify-cloud (CG-39, D-492; the client's PDF §10 and §20): a customer signs in to their own page with a one-time code,
 * (BT port wave 3: only the B2B portal's sign-in codes; Posify has no customer erasure requests.)
 */

export const PORTAL_CODE_CHANNELS = ["sms", "email"] as const;
export type PortalCodeChannel = (typeof PORTAL_CODE_CHANNELS)[number];


const inList = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

/**
 * A sign-in code asked for on a business's customer page (`/{handle}/portal`). One row for every request the limits let
 * through, whether or not the number or address is a customer's: the same work and the same answer either way, and the
 * limits per number and address count both alike (packages/core/src/customers/portal-sign-in.ts). Only a customer's own
 * number or address is ever sent its code.
 *
 * - `address_hash`: an HMAC of the channel and the number (E.164) or address (lower case), keyed with the server's
 *   secret: the table keeps no one's number or address, and a stranger's typed number is never readable here.
 * - `code_hash`: an HMAC of the code, bound to the business and the address. Ten minutes, five tries, single use; a new
 *   code for the same address spends the one before.
 * - No customer is named: the customer is found again by the typed address when the code is checked.
 * - Deleted a day after they lapse by the tenant's housekeeping (cron `housekeeping`), as the platform's texted codes are.
 */
export const customerPortalCodes = table(
  "customer_portal_codes",
  {
    _id: idPk(),
    channel: text().$type<PortalCodeChannel>().notNull(),
    addressHash: varchar({ length: 64 }).notNull(),
    codeHash: varchar({ length: 64 }).notNull(),
    /** Tries so far, right or wrong; the code dies at `max_attempts`. */
    attempts: integer().notNull().default(0),
    maxAttempts: integer().notNull().default(5),
    expiresAt: at().notNull(),
    /** Spent by a right answer, or replaced by a newer code. */
    consumedAt: at(),
    ...timestamps(),
  },
  (t) => [
    // The live code of an address, and how many went to it in the last hour.
    index("customer_portal_codes_address_created_idx").on(t.addressHash, t.createdAt.desc().nullsFirst()),
    // Housekeeping: a day after `expires_at`.
    index("customer_portal_codes_expires_at_idx").on(t.expiresAt),
    check("customer_portal_codes_channel_check", inList(t.channel, PORTAL_CODE_CHANNELS)),
    check("customer_portal_codes_attempts_check", sql`${t.attempts} >= 0 and ${t.maxAttempts} between 1 and 10`),
  ],
);

