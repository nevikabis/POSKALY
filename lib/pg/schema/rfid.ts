import { sql } from "drizzle-orm";
import { check, foreignKey, index, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { at, idPk, idRef, timestamps, table } from "../columns";
import { locations, products, productVariants } from "./catalog";

/**
 * BT T3 Fashion (D-767; docs/business-types/00-shared-foundations.md "RFID bulk count ও exit alert"): a shared feature any
 * shop may switch on (Settings → Inventory "RFID"; a fashion shop starts with it on).
 *
 * - `rfid_tags`: one tag (its EPC, upper-case hex) on one piece of an item: where it is (a branch), and whether it is in
 *   stock, sold (deactivated at the till) or void (the tag cut off or lost). An EPC is the business's once.
 * - `rfid_gate_events`: what the exit gate read: a tag in stock leaving (an alert), a sold one (fine), one the business
 *   never registered, or a void one. Append-only.
 */

export const RFID_TAG_STATUSES = ["in_stock", "sold", "void"] as const;
export type RfidTagStatus = (typeof RFID_TAG_STATUSES)[number];
export const RFID_GATE_OUTCOMES = ["alert", "sold", "unknown", "void"] as const;
export type RfidGateOutcome = (typeof RFID_GATE_OUTCOMES)[number];

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const rfidTags = table(
  "rfid_tags",
  {
    _id: idPk(),
    epc: varchar({ length: 64 }).notNull(),
    productId: idRef().notNull(),
    /** Null: a product without variants. */
    variantId: idRef(),
    locationId: idRef().notNull(),
    status: text().$type<RfidTagStatus>().notNull().default("in_stock"),
    saleId: idRef(),
    soldAt: at(),
    lastSeenAt: at(),
    ...timestamps(),
  },
  (t) => [
    check("rfid_tags_status_check", oneOf(t.status, RFID_TAG_STATUSES)),
    check("rfid_tags_epc_check", sql`${t.epc} ~ '^[0-9A-F]{8,64}$'`),
    uniqueIndex("rfid_tags_epc_key").on(t.epc),
    index("rfid_tags_item_idx").on(t.productId, t.variantId),
    index("rfid_tags_location_idx").on(t.locationId, t.status),
    foreignKey({ name: "rfid_tags_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
    foreignKey({ name: "rfid_tags_variant_id_fkey", columns: [t.variantId], foreignColumns: [productVariants._id] }),
    foreignKey({ name: "rfid_tags_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
  ],
);

export const rfidGateEvents = table(
  "rfid_gate_events",
  {
    _id: idPk(),
    locationId: idRef().notNull(),
    epc: varchar({ length: 64 }).notNull(),
    tagId: idRef(),
    productId: idRef(),
    variantId: idRef(),
    outcome: text().$type<RfidGateOutcome>().notNull(),
    readAt: at().notNull(),
    ...timestamps(),
  },
  (t) => [
    check("rfid_gate_events_outcome_check", oneOf(t.outcome, RFID_GATE_OUTCOMES)),
    index("rfid_gate_events_location_idx").on(t.locationId, t.readAt),
    foreignKey({ name: "rfid_gate_events_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
  ],
);
