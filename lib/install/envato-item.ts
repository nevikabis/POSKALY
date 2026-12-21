/**
 * This product's Envato item id, written here once CodeCanyon assigns it
 * (docs/PACKAGING.md §1, checked by `pnpm check:release`). Until then
 * `ENVATO_ITEM_ID` in `.env` supplies it; once this is set, it wins, so an
 * `.env` cannot pass this product off as another of the author's items.
 *
 * A module of its own so the license tests can stand in for it: filling it in
 * keeps the suite green.
 */
export const POSIFY_ENVATO_ITEM_ID: string | null = null;
