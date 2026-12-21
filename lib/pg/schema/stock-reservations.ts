import { sql } from "drizzle-orm";
import { check, foreignKey, index, text, type PgColumn } from "drizzle-orm/pg-core";

function oneOf(name: string, column: PgColumn, values: readonly string[]) {
  return check(name, sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`);
}
import { at, idPk, idRef, qty, table, timestamps } from "../columns";
import { locations, products, productVariants } from "./catalog";

/** posify-cloud (reserved seam 3): what holds a reservation. */
// posify-cloud (CG-44, D-497): + warranty_claim, the faulty unit a replacement took in, held off sale.
// CG3 (W3-T1): + installment_contract, the goods held from approval to the down payment. (W3-T5): + service_job, a job card's parts. (W3-T9): + sales_order, the units an order holds for its customer.
export const RESERVATION_HOLDER_KINDS = ["sale_draft", "transfer", "manual", "warranty_claim", "installment_contract", "service_job", "sales_order"] as const;

/**
 * posify-cloud (reserved seam 3): units of an item at a branch held for an
 * order that is not a sale yet (an online order, a layaway, a transfer
 * being picked). Written only by the stock ledger's single writer, which
 * moves `stock_levels.reserved` by the same amount in the same transaction;
 * released when the holder completes, is cancelled or `expiresAt` passes.
 */
export const stockReservations = table(
  "stock_reservations",
  {
    _id: idPk(),
    locationId: idRef().notNull(),
    productId: idRef().notNull(),
    /** Null for a product without variants. */
    variantId: idRef(),
    qty: qty().notNull(),
    holderKind: text().$type<(typeof RESERVATION_HOLDER_KINDS)[number]>().notNull(),
    holderId: idRef().notNull(),
    expiresAt: at(),
    releasedAt: at(),
    ...timestamps(),
  },
  (t) => [
    // What an item holds at a branch: the writer sums the live ones.
    index("stock_reservations_item_idx")
      .on(t.productId, t.variantId, t.locationId)
      .where(sql`${t.releasedAt} is null`),
    // One holder's reservations, released together.
    index("stock_reservations_holder_idx").on(t.holderKind, t.holderId),
    // The sweep that releases expired holds.
    index("stock_reservations_expires_at_idx").on(t.expiresAt).where(sql`${t.releasedAt} is null and ${t.expiresAt} is not null`),
    check("stock_reservations_qty_check", sql`${t.qty} > 0`),
    oneOf("stock_reservations_holder_kind_check", t.holderKind, RESERVATION_HOLDER_KINDS),
    foreignKey({
      name: "stock_reservations_location_id_fkey",
      columns: [t.locationId],
      foreignColumns: [locations._id],
    }),
    foreignKey({
      name: "stock_reservations_product_id_fkey",
      columns: [t.productId],
      foreignColumns: [products._id],
    }),
    foreignKey({
      name: "stock_reservations_variant_id_fkey",
      columns: [t.variantId],
      foreignColumns: [productVariants._id],
    }),
  ],
);
