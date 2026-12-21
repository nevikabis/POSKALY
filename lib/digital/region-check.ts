import { regionWarns, type DigitalRegion } from "@/lib/digital/region-words";

/** BT T3 Digital Goods (D-773): what the till knows of a digital item's region and daily limit (`POSProduct.digitalTerms`). */
export interface TillDigitalTerms {
  region: Exclude<DigitalRegion, "global"> | null;
  regionNote: string | null;
  dailyLimit: number | null;
}

/**
 * Whether the till asks before adding the item (pure): it works only in a region, the sale does not hold it yet and the cashier
 * has not confirmed it for this sale. Kept apart from the dialog, which the till loads only when it is needed.
 */
export function needsRegionCheck(terms: TillDigitalTerms | undefined, alreadyOnSale: boolean, confirmed: boolean): boolean {
  return Boolean(terms && regionWarns(terms.region)) && !alreadyOnSale && !confirmed;
}
