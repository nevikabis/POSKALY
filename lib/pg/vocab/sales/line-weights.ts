/**
 * posify-cloud (BT P2, D-768, the shared feature `weights`): a sale line weighed with its container. The line's own
 * quantity stays the NET weight (what is priced, taxed, discounted and taken from stock); beside it the line keeps the
 * gross weight read, the tare taken off it and where the tare came from. Client-safe: the schema, the server and the
 * tills share it.
 *
 * - `label`: a scale label's line; the label already prints the net, so the line takes no tare (tare 0, gross = net).
 * - `product`: the product's own fixed tare (`products.tare_qty`).
 * - `manual`: a tare typed at the till; one that differs from the product's needs `pos.tare_override`.
 * - `scale`: reserved for a tare read from a scale wired to the till; nothing sends it yet.
 */
export const TARE_SOURCES = ["label", "product", "manual", "scale"] as const;
export type TareSource = (typeof TARE_SOURCES)[number];

/** A weighed line's reading, in the line's own unit: `gross − tare` is the line's quantity. */
export interface LineWeight {
  gross: number;
  tare: number;
  tareSource: TareSource;
}

/** A returned part of a weighed line, its share of the sale line's gross and tare (`gross − tare` is what came back). */
export interface ReturnedWeight {
  gross: number;
  tare: number;
}

/** The permission a typed tare other than the product's own needs. */
export const TARE_OVERRIDE_PERMISSION = "pos.tare_override";
