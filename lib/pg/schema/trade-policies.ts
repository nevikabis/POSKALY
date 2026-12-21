import { sql } from "drizzle-orm";
import { check, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { idPk, table, idRef, timestamps } from "../columns";

/**
 * BT Wave 2 Lane HP2 (D-750; docs/business-types/08-hardware.md, 10-auto-parts.md): what a customer's trade type does to the
 * price floor (D-774). One row per trade type ("contractor", "garage", "insurance"…), beside D-774's `trade_type_terms`
 * (price list, credit, payment terms), kept apart so the terms stay the shared base's:
 *
 * - `ask`   (no row means the same): a line under its floor needs `pos.below_floor`, or a colleague's approval at the till.
 * - `allow` the trade's customers may be sold under the floor without asking (an insurance claim or a fleet contract priced
 *           elsewhere). A quotation or sales order under the floor is still audited (APPROVAL, the trade named); a till
 *           sale names its customer, whose trade allowed it.
 *
 * Configuration, not a ledger: a change updates the row and is audited (who set which policy stays in the Activity log).
 */

export const TRADE_FLOOR_POLICIES = ["ask", "allow"] as const;
export type TradeFloorPolicy = (typeof TRADE_FLOOR_POLICIES)[number];

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const tradeFloorPolicies = table(
  "trade_floor_policies",
  {
    _id: idPk(),
    /** The trade type's key, as on `customers.trade_type` and `trade_type_terms`. */
    tradeType: text().notNull(),
    policy: text().$type<TradeFloorPolicy>().notNull().default("ask"),
    note: varchar({ length: 200 }),
    setBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("trade_floor_policies_trade_type_check", sql`${t.tradeType} ~ '^[a-z][a-z0-9_]{0,39}$'`),
    check("trade_floor_policies_policy_check", oneOf(t.policy, TRADE_FLOOR_POLICIES)),
    uniqueIndex("trade_floor_policies_trade_type_key").on(t.tradeType),
  ],
);
