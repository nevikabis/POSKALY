/**
 * How the till lays itself out on a wide screen, remembered per device like
 * the register (lib/pos/register-device.ts): one cashier likes the cart on
 * the left, the next counter stands on the right.
 *
 * - `beam`: the product grid, the cart on the right (the default).
 * - `lane`: the same, the cart on the left.
 * - `counter`: a category list, a product list with quick picks, the cart.
 * - `aisle`: the cart's lines across the middle; products drop down from a
 *   category or a search, and the business's promotion banners (Settings →
 *   POS) turn over the totals.
 *
 * Every one of them stands beside the till's rail (components/pos/pos-till-rail.tsx):
 * the categories, the way back to the dashboard and the header's tools, in
 * the header's place. Below `lg` the till is one column with a products/cart
 * switch and the header, whatever is stored here. Client-safe: no imports.
 */
export const POS_TILL_LAYOUTS = ["beam", "lane", "counter", "aisle"] as const;
export type POSTillLayout = (typeof POS_TILL_LAYOUTS)[number];

const STORAGE_KEY = "pos:layout";

export function readTillLayout(): POSTillLayout {
  if (typeof window === "undefined") return "beam";
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return POS_TILL_LAYOUTS.includes(stored as POSTillLayout) ? (stored as POSTillLayout) : "beam";
  } catch {
    return "beam";
  }
}

export function writeTillLayout(layout: POSTillLayout): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, layout);
  } catch {
    // Storage full or blocked: the layout applies for this session only.
  }
}
