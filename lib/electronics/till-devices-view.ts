/**
 * BT E2 Electronics (D-749): the pure steps of the till's device tools on the web: the cart's items as the suggestion read
 * asks them, the RAM and storage chips' words and the find's body. The server holds the rules (core
 * `electronics/till-device-rules.ts`); these only shape what is sent and shown.
 */

export interface CartSuggestion {
  productId: string;
  name: string;
  sku: string | null;
  price: string | number;
  stockHere: string | number | null;
  forProductId: string;
  forName: string;
}

export type TillFacetKey = "ram_gb" | "storage_gb";

export interface TillFacet {
  key: TillFacetKey;
  label: string;
  unit: string | null;
  values: number[];
}

export interface TillFindDraft {
  q: string;
  ramGb: number | null;
  storageGb: number | null;
  inStock: boolean;
}

export const blankTillFind = (): TillFindDraft => ({ q: "", ramGb: null, storageGb: null, inStock: false });

/** The cart's items in the order they were first added (a product on two lines asked once). */
export function cartProductIds(cart: ReadonlyArray<{ productId: string }>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of cart) {
    if (!line.productId || seen.has(line.productId)) continue;
    seen.add(line.productId);
    out.push(line.productId);
  }
  return out.slice(-60);
}

/** A chip's words: "8 GB", "1 TB" for 1024 GB and up in whole terabytes. */
export function facetWord(value: number, unit: string | null): string {
  if (unit === "GB" && value >= 1024 && value % 1024 === 0) return `${value / 1024} TB`;
  return unit ? `${value} ${unit}` : String(value);
}

/** A chip tapped again is let go; another value replaces it. */
export function toggleFacet(current: number | null, value: number): number | null {
  return current === value ? null : value;
}

/** The find's body for the till's branch. */
export function tillFindBody(draft: TillFindDraft, locationId: string) {
  const q = draft.q.trim();
  return { q: q || null, ramGb: draft.ramGb, storageGb: draft.storageGb, locationId, inStock: draft.inStock };
}

/** The compare query: two to four ids, in the order picked. */
export function compareIdsOf(picked: readonly string[]): string | null {
  return picked.length >= 2 && picked.length <= 4 ? picked.join(",") : null;
}
