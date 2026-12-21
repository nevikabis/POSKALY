import { kindIsTaxable } from "@/lib/products/product-kinds";

/**
 * Which tax group a product is sold at — main-app's rate resolution
 * (lib/tax/tax-rates.ts there), carried over to groups:
 *
 * 1. "Charge tax" off (`chargeTax: false`), or a gift card: tax-free.
 * 2. The product's own group (its tax class).
 * 3. Its category's, then the nearest parent's that sets one.
 * 4. The branch's default group (M2 stores it on the branch).
 * 5. The business's default group (Settings → Tax).
 * 6. None of those: tax-free — a business with no rates prices exactly as
 *    it did before tax existed.
 *
 * Then the branch may swap the group it landed on for another (G14, a
 * branch's tax override: "food is 7% here, tax-free in the other state").
 *
 * A zero-rated group anywhere on that path sells the product tax-free, as a
 * 0% rate did in main-app. Pure and client-safe: the tree and the defaults
 * are data (lib/tax/tax-data.ts loads them on the server; the till carries
 * them in its offline snapshot).
 */

/** How far up the category tree a product's group is looked for; guards a cycle. */
const MAX_CATEGORY_WALK = 5;

export type CategoryTaxNode = { id: string; groupId: string | null; parent: string | null };
export type CategoryTaxTree = Map<string, CategoryTaxNode>;

export interface TaxDefaults {
  /** The branch's default group, when the sale or purchase has a branch. */
  branchGroupId?: string | null;
  /** Settings → Tax default group. */
  storeGroupId?: string | null;
  /**
   * The branch's overrides (G14): a group → the group charged instead at this
   * branch, or null for tax-free there. Absent or empty: none.
   */
  overrides?: ReadonlyMap<string, string | null> | null;
}

export interface TaxableProduct {
  kind?: string | null;
  chargeTax?: boolean | null;
  taxGroupId?: unknown;
  categoryId?: unknown;
}

const idOf = (value: unknown): string | null => {
  if (value === null || value === undefined || value === "") return null;
  const id = String((value as { _id?: unknown })._id ?? value);
  return /^[a-f0-9]{24}$/i.test(id) ? id : null;
};

/** The product's group from its own class and its category chain only; null when neither sets one. */
export function productOwnTaxGroupId(product: TaxableProduct, tree: CategoryTaxTree): string | null {
  const own = idOf(product.taxGroupId);
  if (own) return own;
  let id = idOf(product.categoryId);
  for (let depth = 0; id && depth < MAX_CATEGORY_WALK; depth += 1) {
    const node = tree.get(id);
    if (!node) return null;
    if (node.groupId) return node.groupId;
    id = node.parent;
  }
  return null;
}

/**
 * The group a product is taxed at, or null for tax-free. `defaults` are the
 * fallbacks below the category chain.
 */
export function resolveProductTaxGroupId(
  product: TaxableProduct,
  tree: CategoryTaxTree,
  defaults: TaxDefaults = {},
): string | null {
  if (product.chargeTax === false || !kindIsTaxable(product.kind)) return null;
  const groupId = productOwnTaxGroupId(product, tree) ?? idOf(defaults.branchGroupId) ?? idOf(defaults.storeGroupId);
  return groupId ? branchTaxGroupId(groupId, defaults.overrides) : null;
}

/** The group charged at a branch for `groupId` (G14): its override there, when it has one. */
export function branchTaxGroupId(groupId: string | null, overrides: TaxDefaults["overrides"]): string | null {
  if (!groupId || !overrides || !overrides.has(groupId)) return groupId;
  return idOf(overrides.get(groupId));
}

/** Builds the tree from category rows (`_id`, `parentId`, `taxGroupId`). */
export function buildCategoryTaxTree(
  rows: ReadonlyArray<{ _id: unknown; parentId?: unknown; taxGroupId?: unknown }>,
): CategoryTaxTree {
  return new Map(
    rows.map((row) => {
      const id = String(row._id);
      return [id, { id, groupId: idOf(row.taxGroupId), parent: idOf(row.parentId) }];
    }),
  );
}
