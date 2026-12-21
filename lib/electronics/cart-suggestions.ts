import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { crossSellLinks, locations, products, stockLevels } from "@/lib/pg/schema";
import { ValidationError } from "@/lib/api/errors";
import { crossSellOn } from "@/lib/cross-sell/cross-sell";
import { isValidId } from "@/lib/ids";
import { availableSql } from "@/lib/inventory/stock-ledger-reservations";
import { CART_SUGGESTION_ITEMS, CART_SUGGESTION_LIMIT, orderCartSuggestions, suggestable } from "./till-device-rules";

/**
 * BT Wave 2 Lane E2 Electronics (D-749): the till's suggestion panel under the sale's lines, read by the server for the
 * cart's items at the till's branch. The suggestions are D-771's cross-sell links (the product page's Cross-sell card;
 * D-774's relations read shows them as the `cross_sell` kind): the latest-added item's first in the owner's order, each
 * once, none already in the cart, active and for sale, and **in stock at this branch** (an item whose stock is not counted,
 * a fitting service, always is), at most `CART_SUGGESTION_LIMIT`. Each names the cart item that suggested it.
 *
 * The owner switches it off in Settings → POS "Cross-sell": the answer is then `on: false` with nothing, at once (the till
 * does not wait for its catalogue to refresh). One click adds a suggestion as a tap on its card would (the till's own
 * add); it is never a price: the item sells at its own price, through the same sale.
 */

export interface CartSuggestion {
  productId: string;
  name: string;
  sku: string | null;
  price: number;
  /** Available here; null for an item whose stock is not counted. */
  stockHere: number | null;
  /** The cart item that suggested it. */
  forProductId: string;
  forName: string;
}

export interface CartSuggestionsView {
  on: boolean;
  suggestions: CartSuggestion[];
}

export async function cartSuggestions(query: { productIds: readonly string[]; locationId: string }): Promise<CartSuggestionsView> {
  if (!isValidId(query.locationId)) throw new ValidationError({ locationId: ["Unknown branch"] });
  const locationId = query.locationId.toLowerCase();
  const cartIds = query.productIds.map((id) => id.toLowerCase());
  if (cartIds.length > CART_SUGGESTION_ITEMS) throw new ValidationError({ productIds: [`At most ${CART_SUGGESTION_ITEMS} items`] });
  if (cartIds.some((id) => !isValidId(id))) throw new ValidationError({ productIds: ["Unknown product"] });
  if (!(await crossSellOn())) return { on: false, suggestions: [] };
  const [branch] = await db.select({ id: locations._id }).from(locations).where(eq(locations._id, locationId)).limit(1);
  if (!branch) throw new ValidationError({ locationId: ["Unknown branch"] });
  const unique = [...new Set(cartIds)];
  if (unique.length === 0) return { on: true, suggestions: [] };

  const links = await db
    .select({ productId: crossSellLinks.productId, suggestedId: crossSellLinks.suggestedProductId, sort: crossSellLinks.sort })
    .from(crossSellLinks)
    .where(inArray(crossSellLinks.productId, unique));
  const ordered = orderCartSuggestions(
    cartIds,
    links.map((link) => ({ productId: String(link.productId), suggestedId: String(link.suggestedId), sort: Number(link.sort) })),
  );
  if (ordered.length === 0) return { on: true, suggestions: [] };

  const here = sql<string | null>`(select sum(${availableSql()}) from ${stockLevels} where ${stockLevels.productId} = ${products._id} and ${stockLevels.locationId} = ${locationId})`;
  const ids = [...new Set([...ordered.map((each) => each.productId), ...unique])];
  const rows = await db
    .select({ id: products._id, name: products.name, sku: products.sku, price: products.price, status: products.status, notForSale: sql<boolean>`false`, kind: products.kind, trackStock: products.trackStock, stockHere: here })
    .from(products)
    .where(inArray(products._id, ids));
  const byId = new Map(rows.map((row) => [String(row.id), row]));

  const suggestions: CartSuggestion[] = [];
  for (const each of ordered) {
    const row = byId.get(each.productId);
    if (!row || row.status !== "active" || row.notForSale) continue;
    const countsStock = row.kind === "stock" && row.trackStock === true;
    const stockHere = Number(Number(row.stockHere ?? 0).toFixed(6));
    if (!suggestable({ countsStock, stockHere })) continue;
    suggestions.push({
      productId: each.productId,
      name: row.name,
      sku: row.sku ?? null,
      price: Number(row.price),
      stockHere: countsStock ? stockHere : null,
      forProductId: each.forProductId,
      forName: byId.get(each.forProductId)?.name ?? "",
    });
    if (suggestions.length >= CART_SUGGESTION_LIMIT) break;
  }
  return { on: true, suggestions };
}
