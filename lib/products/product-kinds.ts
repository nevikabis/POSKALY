/**
 * What a product is, as the till, the stock ledger and the tax engine read
 * it. Runtime-free so the product form, the POS and the server agree.
 *
 * - `stock`     — goods on a shelf. Stock is tracked unless the product says
 *                 otherwise (`trackStock: false`).
 * - `service`   — sold, never stocked: a repair, an alteration, a delivery
 *                 charge. Never tracks stock, whatever `trackStock` says.
 * - `gift_card` — the line L1 sells at the till. No stock, no tax (its value
 *                 is taxed when it is spent, not when it is sold), and the
 *                 amount is chosen at the counter; `price` is only a
 *                 suggested amount (0 = any amount).
 * - `combo`     — a set of other products sold together at one price
 *                 (docs/COMBO_PLAN.md): its parts are `product_combo_items`.
 *                 No stock of its own (how many can be made is its parts'
 *                 stock, lib/products/combo-availability.ts) and no tax group
 *                 or loyalty % of its own: each part keeps its own. A sale
 *                 never records a `combo` line; it records one line per part.
 * - `digital`   — (BT port wave 3, posmic CG3 W2-T1) a download, a licence key or a top-up: no stock of its own (a
 *                 code pool is its own count, lib/digital). Taxed as a sale; behaves like `service` elsewhere.
 */
export const PRODUCT_KINDS = ["stock", "service", "gift_card", "combo", "digital"] as const;
export type ProductKind = (typeof PRODUCT_KINDS)[number];

/**
 * `active` sells at the till and shows on every list; `draft` is being set
 * up and never reaches the till; `archived` is kept for history (old sales
 * and reports still name it) but is hidden and cannot be sold.
 */
export const PRODUCT_STATUSES = ["active", "draft", "archived"] as const;
export type ProductStatus = (typeof PRODUCT_STATUSES)[number];

/** Whether this kind of product may ever carry stock. */
export function kindHoldsStock(kind: unknown): boolean {
  return kind === undefined || kind === null || kind === "stock";
}

/** Whether this kind of product is ever taxed when it is sold. A combo's parts are, each at its own rate. */
export function kindIsTaxable(kind: unknown): boolean {
  return kind !== "gift_card";
}

/** The kinds a combo may hold (P2): goods and services, never a gift card or another combo. */
export const COMBO_PART_KINDS = ["stock", "service"] as const satisfies readonly ProductKind[];

export function kindFitsInCombo(kind: unknown): boolean {
  return (COMBO_PART_KINDS as readonly unknown[]).includes(kind ?? "stock");
}
