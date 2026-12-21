import { sql, type SQL } from "drizzle-orm";
import { productPartNumbers, productRelations, products } from "@/lib/pg/schema";
import { normalizePartNumber } from "@/lib/product-relations/relation-rules";

/**
 * BT Wave 2 Lane HP2 (D-750; 10-auto-parts.md "OEM, aftermarket ও supersession"): a product search's part number condition
 * (the till's online search, `pos/list-products.ts`, and the product list's, `products/product-service.ts`, one spread
 * each). A typed number (as written: "04465-KWB-901", "04465kwb901", or its start, at least 4 letters or digits) finds:
 *
 *   - the part that holds the number (OEM, aftermarket, old, maker's), and
 *   - every part that replaces it now or later down the supersession chain (D-774 `product_relations` `supersedes`),
 *
 * so an old OEM number brings up the current part at the counter. Its alternates come with the lookup dialog
 * (`lookupPartNumber`); the list search keeps to the chain. Null (no condition) for a shorter search; nothing to switch
 * on: a shop that keeps no numbers matches none.
 */
export function partNumberMatches(productId: SQL | typeof products._id, search: string): SQL | null {
  const normalized = normalizePartNumber(search);
  if (normalized.length < 4) return null;
  const prefix = `${normalized}%`;
  return sql`exists (
    with recursive chain(id) as (
      select ${productPartNumbers.productId} from ${productPartNumbers}
       where ${productPartNumbers.numberNormalized} like ${prefix} and ${productPartNumbers.status} = 'active'
      union
      select r.product_id from ${productRelations} r join chain c on r.related_product_id = c.id
       where r.kind = 'supersedes' and r.status = 'active'
    )
    select 1 from chain where chain.id = ${productId}
  )`;
}

/** The search's part number condition, spread into an `or(...)`; none for a short search. */
export function partNumberSearchConditions(productId: SQL | typeof products._id, search: string): SQL[] {
  const condition = search.trim() ? partNumberMatches(productId, search) : null;
  return condition ? [condition] : [];
}
