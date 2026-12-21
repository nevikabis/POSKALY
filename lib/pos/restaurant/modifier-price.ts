import { quantizeToCurrency } from "@/lib/intl/money";

/**
 * rst-t1 (posmic till-core `modifiedUnitPrice`): a unit's price with its options, the till's copy of the server's sum
 * (lib/restaurant/line-modifiers.ts is server-only). The product's price plus the options' changes, to the currency.
 */
export function modifiedUnitPrice(basePrice: number, priceDeltas: readonly number[], currency: string): number {
  const delta = quantizeToCurrency(priceDeltas.reduce((sum, change) => sum + change, 0), currency);
  return delta === 0 ? basePrice : quantizeToCurrency(basePrice + delta, currency);
}

/** The cart line id of an item with options: one line per set of options ("burger~hot~egg"). */
export function modifierLineId(baseId: string, modifiers: ReadonlyArray<{ optionId: string }> | null | undefined): string {
  return modifiers?.length ? `${baseId}~${modifiers.map((modifier) => modifier.optionId).join("~")}` : baseId;
}
