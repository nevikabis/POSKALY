import { sql } from "drizzle-orm";
import { check, date, foreignKey, index, integer, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { at, idPk, idRef, money, qty, rate, timestamps, table } from "../columns";
import { CONTRACT_STATUSES, type ContractStatus } from "../vocab/sales/contract-prices";
import { products, productVariants } from "./catalog";
import { users as staff } from "./identity";
import { customers } from "./parties";

/**
 * CG-43 (D-496, docs/client-gap-plan.md, lane CG-CP): customer contract prices, the client's PDF §6 (wholesale).
 *
 * - `customer_contracts`: a named agreement ("2027 supply agreement"): draft → active → expired, or archived (never
 *   deleted). Pinned by `version` on every write.
 * - `customer_contract_lines`: its prices: a product (`variant_id` and `pack_unit_id` null), a variant, or a pack of the
 *   item (`pack_unit_id`, no foreign key: a pack save rewrites the item's packs under the same ids, and a line naming a
 *   pack that is gone simply matches nothing), each at a price or a percent off the list price, from an optional minimum
 *   quantity (in the pack for a pack's line), valid from a business day to another (none: no end). Saved whole with the
 *   contract; their history is the audit row.
 * - `customer_contract_customers`: which customers a contract prices, one row per assignment; taken off by stamping
 *   `removed_at` (a new assignment is a new row), so who held it when stays.
 */

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const customerContracts = table(
  "customer_contracts",
  {
    _id: idPk(),
    name: varchar({ length: 120 }).notNull(),
    notes: varchar({ length: 1000 }),
    status: text().$type<ContractStatus>().notNull().default("draft"),
    version: integer().notNull().default(1),
    activatedAt: at(),
    expiredAt: at(),
    archivedAt: at(),
    createdBy: idRef(),
    updatedBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    index("customer_contracts_status_idx").on(t.status, t.updatedAt),
    check("customer_contracts_status_check", oneOf(t.status, CONTRACT_STATUSES)),
    check("customer_contracts_name_check", sql`btrim(${t.name}) <> ''`),
    check("customer_contracts_version_check", sql`${t.version} > 0`),
    foreignKey({ name: "customer_contracts_created_by_fkey", columns: [t.createdBy], foreignColumns: [staff.id] }),
    foreignKey({ name: "customer_contracts_updated_by_fkey", columns: [t.updatedBy], foreignColumns: [staff.id] }),
  ],
);

export const customerContractLines = table(
  "customer_contract_lines",
  {
    _id: idPk(),
    contractId: idRef().notNull(),
    position: integer().notNull(),
    productId: idRef().notNull(),
    /** Null: the product, every variant without a line of its own. */
    variantId: idRef(),
    /** A pack of the item (`product_units`); null: the item's own unit. */
    packUnitId: idRef(),
    /** The agreed price (one pack's for a pack's line); null: `percent_off` prices it. */
    price: money(),
    /** Percent off the list price at the branch (before any group price); null: `price` prices it. */
    percentOff: rate(),
    /** The least quantity of the sale line it prices (packs for a pack's line); null: any. */
    minQty: qty(),
    validFrom: date({ mode: "string" }).notNull(),
    /** The last business day it prices; null: no end. */
    validTo: date({ mode: "string" }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("customer_contract_lines_position_key").on(t.contractId, t.position),
    index("customer_contract_lines_product_idx").on(t.productId),
    check("customer_contract_lines_price_check", sql`(${t.price} is null) <> (${t.percentOff} is null) and (${t.price} is null or ${t.price} >= 0)`),
    check("customer_contract_lines_percent_check", sql`${t.percentOff} is null or (${t.percentOff} > 0 and ${t.percentOff} <= 100)`),
    check("customer_contract_lines_min_qty_check", sql`${t.minQty} is null or ${t.minQty} > 0`),
    check("customer_contract_lines_dates_check", sql`${t.validTo} is null or ${t.validTo} >= ${t.validFrom}`),
    check("customer_contract_lines_position_check", sql`${t.position} >= 0`),
    foreignKey({ name: "customer_contract_lines_contract_id_fkey", columns: [t.contractId], foreignColumns: [customerContracts._id] }).onDelete(
      "cascade",
    ),
    foreignKey({ name: "customer_contract_lines_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }).onDelete("cascade"),
    foreignKey({ name: "customer_contract_lines_variant_id_fkey", columns: [t.variantId], foreignColumns: [productVariants._id] }).onDelete(
      "cascade",
    ),
  ],
);

export const customerContractCustomers = table(
  "customer_contract_customers",
  {
    _id: idPk(),
    contractId: idRef().notNull(),
    customerId: idRef().notNull(),
    assignedAt: at().notNull().defaultNow(),
    assignedBy: idRef(),
    /** Taken off the contract; null while it prices their sales. */
    removedAt: at(),
    removedBy: idRef(),
  },
  (t) => [
    // A customer once on a contract at a time.
    uniqueIndex("customer_contract_customers_live_key").on(t.contractId, t.customerId).where(sql`${t.removedAt} is null`),
    index("customer_contract_customers_customer_idx").on(t.customerId).where(sql`${t.removedAt} is null`),
    check("customer_contract_customers_removed_check", sql`${t.removedBy} is null or ${t.removedAt} is not null`),
    foreignKey({
      name: "customer_contract_customers_contract_id_fkey",
      columns: [t.contractId],
      foreignColumns: [customerContracts._id],
    }).onDelete("cascade"),
    foreignKey({ name: "customer_contract_customers_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }).onDelete(
      "cascade",
    ),
    foreignKey({ name: "customer_contract_customers_assigned_by_fkey", columns: [t.assignedBy], foreignColumns: [staff.id] }),
    foreignKey({ name: "customer_contract_customers_removed_by_fkey", columns: [t.removedBy], foreignColumns: [staff.id] }),
  ],
);
