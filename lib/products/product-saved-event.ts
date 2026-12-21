/**
 * D-804: the product page's Save says so to the cards that keep their own drafts (the Units card's packs), so a pack row
 * added but not saved on its own is saved with the product instead of lost behind "Product saved".
 */
export const PRODUCT_SAVED_EVENT = "posify:product-saved";

export function announceProductSaved(productId: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(PRODUCT_SAVED_EVENT, { detail: { productId } }));
}
