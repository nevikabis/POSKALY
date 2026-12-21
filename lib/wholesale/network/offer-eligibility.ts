/**
 * BT W1 Wholesale (D-763; 04-wholesale.md "Dealer/distributor offers"): an offer kept to some trade types and/or
 * territories. Pure: `apply-promotions.ts` asks it once per offer (`promotionHolds`), with what `withNetworkEligibility`
 * (network-offers.ts) put on the offer (`network`) and on the shopper (`tradeType`, `territoryId`).
 *
 * - No `network` on the offer, or both lists empty: it holds for everyone, as before.
 * - A list given: the shopper must be a named customer whose trade (or territory) is in it; both given: both must hold.
 */

export interface NetworkEligibility {
  tradeTypes: readonly string[];
  territoryIds: readonly string[];
}

export interface NetworkShopperFacts {
  tradeType?: string | null;
  territoryId?: string | null;
}

export function networkOfferHolds(definition: { id: string; network?: NetworkEligibility | null }, shopper: ({ tierName: string | null } & NetworkShopperFacts) | null): boolean {
  const network = definition.network;
  if (!network || (network.tradeTypes.length === 0 && network.territoryIds.length === 0)) return true;
  if (!shopper) return false;
  if (network.tradeTypes.length > 0 && !(shopper.tradeType && network.tradeTypes.includes(shopper.tradeType))) return false;
  if (network.territoryIds.length > 0 && !(shopper.territoryId && network.territoryIds.includes(shopper.territoryId))) return false;
  return true;
}
