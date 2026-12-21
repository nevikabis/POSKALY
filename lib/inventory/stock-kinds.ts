/**
 * What a stock movement can be, and which way each kind may move a level
 * (PLAN §4.4). Client-safe: the movements screen, the till and the ledger
 * share these.
 */

export const STOCK_MOVEMENT_KINDS = [
  "opening",
  "sale",
  "sale_return",
  "purchase_receipt",
  "purchase_return",
  "adjustment",
  "count",
  "transfer_out",
  "transfer_in",
  // BT port wave 4: an item traded in at a sale (in; out at its void) and a warranty claim (the replacement out, the faulty unit in).
  "trade_in",
  "warranty",
] as const;
export type StockMovementKind = (typeof STOCK_MOVEMENT_KINDS)[number];

/** Kinds that only ever add units. */
export const INBOUND_KINDS: readonly StockMovementKind[] = [
  "opening",
  "sale_return",
  "purchase_receipt",
  "transfer_in",
];

/** Kinds that only ever remove units. */
export const OUTBOUND_KINDS: readonly StockMovementKind[] = ["sale", "purchase_return", "transfer_out"];

/** Kinds that correct a level either way: an adjustment and a count. */
export const CORRECTION_KINDS: readonly StockMovementKind[] = ["adjustment", "count"];

/**
 * Kinds whose document moves units both ways: a trade-in comes in at its sale and goes out at its void; a warranty
 * claim sends the replacement out and takes the faulty unit in.
 */
export const TWO_WAY_KINDS: readonly StockMovementKind[] = ["trade_in", "warranty"];

export function isStockMovementKind(value: unknown): value is StockMovementKind {
  return typeof value === "string" && (STOCK_MOVEMENT_KINDS as readonly string[]).includes(value);
}

/** +1 inbound, −1 outbound, 0 either way. */
export function directionOfKind(kind: StockMovementKind): 1 | -1 | 0 {
  if (INBOUND_KINDS.includes(kind)) return 1;
  if (OUTBOUND_KINDS.includes(kind)) return -1;
  return 0;
}

/** Whether the signed quantity points the way its kind says. */
export function quantityMatchesKind(kind: StockMovementKind, qty: number): boolean {
  if (!Number.isFinite(qty) || qty === 0) return false;
  const direction = directionOfKind(kind);
  return direction === 0 || Math.sign(qty) === direction;
}

/** The document a movement came from, for the movements screen's "Source" column. */
export const STOCK_SOURCE_KINDS = [
  "sale",
  "sale_return",
  "goods_receipt",
  "purchase_return",
  "stock_adjustment",
  "stock_count",
  "transfer",
  "opening_import",
  "trade_in",
  "warranty_claim",
  "manual",
  // BT port wave 2: a sales order's delivery (posmic CG3 W3-T9).
  "delivery",
] as const;
export type StockSourceKind = (typeof STOCK_SOURCE_KINDS)[number];
