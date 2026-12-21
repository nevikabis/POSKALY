/**
 * Where other records point at a product, so a product with history is never
 * hard-deleted from under them (it is archived instead: `status: "archived"`
 * keeps old sales, purchases and stock movements readable) — and a variant
 * with history is never dropped from its product by an edit.
 *
 * Append-only for the sessions that own those records (BRIEF §12): a stock
 * movement, a sale line, a purchase line… adds its table, the column that
 * holds the product id, and (when its rows name a variant) the column that
 * holds the variant id. The product service checks each with one indexed
 * `select … limit 1` (`(product_id, variant_id)` indexes, lib/pg/schema).
 * Plain table names, so the check needs none of those modules loaded. The
 * foreign keys on those columns refuse the delete too, should a line land
 * between the check and the delete.
 *
 * The field names are the MongoDB era's (`collection` held the collection);
 * they now name the PostgreSQL table and its columns.
 */
export interface ProductReference {
  /** The table holding the records. */
  collection: string;
  /** Its column holding the product id. */
  field: string;
  /** Its column holding the variant id, when the records name one. */
  variantField?: string;
  /** What the refusal names: "stock movements", "sales". */
  label: string;
}

export const PRODUCT_REFERENCES: ProductReference[] = [
  // I1: the stock ledger. A level that was only ever zero has no history; a movement is history.
  { collection: "stock_movements", field: "product_id", variantField: "variant_id", label: "stock movements" },
  { collection: "stock_adjustment_lines", field: "product_id", variantField: "variant_id", label: "stock adjustments" },
  { collection: "transfer_items", field: "product_id", variantField: "variant_id", label: "stock transfers" },
  { collection: "stock_count_lines", field: "product_id", variantField: "variant_id", label: "stock counts" },
  // P1: purchasing documents name the products they bought.
  { collection: "purchase_order_lines", field: "product_id", variantField: "variant_id", label: "purchase orders" },
  { collection: "goods_receipt_lines", field: "product_id", variantField: "variant_id", label: "goods receipts" },
  { collection: "supplier_bill_lines", field: "product_id", variantField: "variant_id", label: "supplier bills" },
  { collection: "purchase_return_lines", field: "product_id", variantField: "variant_id", label: "purchase returns" },
  // T1: a sale line and a return line are history the back office reads back.
  { collection: "sale_lines", field: "product_id", variantField: "variant_id", label: "sales" },
  { collection: "sale_return_lines", field: "product_id", variantField: "variant_id", label: "sale returns" },
  // A combo sold: its parts' lines name the parts, this row the combo (docs/COMBO_PLAN.md §4.2).
  { collection: "sale_combos", field: "product_id", label: "sales" },
  // A quotation's lines name what was offered (docs/QUOTATION_PLAN.md §4.2); a combo's parts sit in its JSON.
  { collection: "quotation_lines", field: "product_id", variantField: "variant_id", label: "quotations" },
];
