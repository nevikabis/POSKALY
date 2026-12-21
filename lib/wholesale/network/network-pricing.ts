import type { PriceListRule } from "@/lib/till-core/pricing/price-list";
import { tenantHasFeature } from "@/lib/port-shims/entitlements";

/**
 * BT W1 Wholesale (D-763): the type-only feature of the dealer network (platform feature-catalogue.ts, industries
 * ["wholesale"], D-751), and where the trade's price list sits among a document's lists.
 *
 * `network-rules.ts` writes the order down: contract > trade terms' price list > group > list. D-750 put the trade's list at
 * the channel's level (after the group's list and price); with `wholesale.network` it moves to the customer's own level
 * (`price-list-pricing.ts` `withTradeList`, one call), so a Dealer's trade list wins over their group's; the contract
 * line still wins over every list (line-price.ts). Without the feature nothing changes.
 */

export const WHOLESALE_NETWORK_FEATURE = "wholesale.network";

export async function wholesaleNetworkOn(): Promise<boolean> {
  return tenantHasFeature(WHOLESALE_NETWORK_FEATURE);
}

/** The trade's list placed for this customer: at their own level with the network, else as given (the channel's). */
export async function placeTradeList(rule: PriceListRule, customerId: string): Promise<PriceListRule> {
  if (!(await wholesaleNetworkOn())) return rule;
  return { ...rule, customerIds: [customerId.toLowerCase()], groupIds: [], channels: [], branchIds: [] };
}
