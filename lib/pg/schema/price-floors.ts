import { sql } from "drizzle-orm";
import { check, foreignKey, index, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { idPk, table, idRef, money, timestamps } from "../columns";
import { locations, products } from "./catalog";

/**
 * BT A shared (D-774; docs/business-types/00-shared-foundations.md "Price floor ও bulk price change", F3).
 *
 * - `price_floors`: a product's minimum sale price, for every branch (`location_id` null) or one branch (over the
 *   every-branch one). Held at the till, on quotations and on sales orders while Settings → POS "Price floor" is on; below
 *   it only with a manager's approval (`pos.below_floor`), written on the document and in the Activity log. A changed
 *   floor voids the old row and adds a new one, so who set which floor stays readable.
 * - `trade_type_terms`: what a customer's trade type gives them (Settings → POS "Customer trade type"): the price list,
 *   the credit limit and the payment terms a customer of that trade starts with; null: nothing said. One row per trade.
 */

export const PRICE_FLOOR_STATUSES = ["active", "void"] as const;
export type PriceFloorStatus = (typeof PRICE_FLOOR_STATUSES)[number];

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const priceFloors = table(
  "price_floors",
  {
    _id: idPk(),
    productId: idRef().notNull(),
    /** Null: every branch; a branch's own floor wins over it there. */
    locationId: idRef(),
    minPrice: money().notNull(),
    note: varchar({ length: 200 }),
    status: text().$type<PriceFloorStatus>().notNull().default("active"),
    setBy: idRef(),
    voidedBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("price_floors_status_check", oneOf(t.status, PRICE_FLOOR_STATUSES)),
    check("price_floors_min_price_check", sql`${t.minPrice} >= 0`),
    uniqueIndex("price_floors_product_location_key").on(t.productId, sql`coalesce(${t.locationId}, '')`).where(sql`${t.status} = 'active'`),
    index("price_floors_location_idx").on(t.locationId),
    foreignKey({ name: "price_floors_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
    foreignKey({ name: "price_floors_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
  ],
);

