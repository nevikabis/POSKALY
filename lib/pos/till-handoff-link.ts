/**
 * Gym & Club fixes (B5, B7, F23): the till opened for a person, with what they are buying: `/pos?customer=<id>` and, when given,
 * a plan line (`plan=<membership or package plan id>`, or the service `product=<id>` it is sold as). The till's handoff
 * (components/pos/till-customer-handoff.tsx) attaches the customer and puts the line in at the till's own price; the sale hooks do
 * the rest (a plan change completes when the new plan is sold to its customer, lib/gym/members/gym-sale-hooks.ts). Pure, so the
 * screens and the tests share it.
 */

export interface TillHandoffQuery {
  customerId: string;
  planId?: string | null;
  productId?: string | null;
  /** B7: the customer holds store credit from a plan change: the till says so. */
  credit?: boolean;
}

const ID = /^[0-9a-f]{24}$/i;

export function tillLinkFor(query: TillHandoffQuery): string {
  const params = new URLSearchParams({ customer: query.customerId });
  if (query.planId) params.set("plan", query.planId);
  if (query.productId) params.set("product", query.productId);
  if (query.credit) params.set("credit", "1");
  return `/pos?${params.toString()}`;
}

/** What a till address asks for (null: no customer handoff, or a malformed id). */
export function readTillHandoff(search: URLSearchParams): TillHandoffQuery | null {
  const customerId = search.get("customer");
  if (!customerId || !ID.test(customerId)) return null;
  const planId = search.get("plan");
  const productId = search.get("product");
  return {
    customerId: customerId.toLowerCase(),
    planId: planId && ID.test(planId) ? planId.toLowerCase() : null,
    productId: productId && ID.test(productId) ? productId.toLowerCase() : null,
    credit: search.get("credit") === "1",
  };
}

export const TILL_HANDOFF_PARAMS = ["customer", "plan", "product", "credit"] as const;
