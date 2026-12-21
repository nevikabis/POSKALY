import { lookupPartNumber, type PartLookupView, type RelationItem } from "@/lib/product-relations/product-relations";
import type { PartCondition } from "@/lib/auto-parts/specs/part-spec-rules";
import { partSpecSummaries } from "@/lib/auto-parts/specs/part-specs";

/**
 * BT Wave 2 Lane HP2 (D-750; 10-auto-parts.md "OEM, aftermarket ও supersession"): the till's Part number dialog. D-774's
 * lookup ("this number → the current part and its alternates") with each part's condition and spec line, so the cashier
 * sees "Genuine" against "Aftermarket" before adding one. The current part is the one the dialog adds first; an old part
 * shows the chain it came by.
 */

export type TillLookupItem = RelationItem & { condition: PartCondition | null; spec: string };

export interface TillPartLookup {
  number: string;
  normalized: string;
  results: Array<{
    matched: TillLookupItem & { via: "sku" | "barcode" | "part_number"; partNumber: PartLookupView["results"][number]["matched"]["partNumber"] };
    chain: TillLookupItem[];
    current: TillLookupItem;
    alternates: TillLookupItem[];
    compatible: TillLookupItem[];
    partNumbers: PartLookupView["results"][number]["partNumbers"];
  }>;
}

export async function tillPartLookup(input: { number: string; locationId?: string | null }): Promise<TillPartLookup> {
  const found = await lookupPartNumber(input);
  const ids = found.results.flatMap((result) => [result.matched.id, result.current.id, ...result.chain.map((each) => each.id), ...result.alternates.map((each) => each.id), ...result.compatible.map((each) => each.id)]);
  const specs = await partSpecSummaries(ids);
  const withSpec = <T extends RelationItem>(item: T): T & { condition: PartCondition | null; spec: string } => ({ ...item, condition: specs.get(item.id)?.condition ?? null, spec: specs.get(item.id)?.spec ?? "" });
  return {
    number: found.number,
    normalized: found.normalized,
    results: found.results.map((result) => ({
      matched: withSpec(result.matched),
      chain: result.chain.map(withSpec),
      current: withSpec(result.current),
      alternates: result.alternates.map(withSpec),
      compatible: result.compatible.map(withSpec),
      partNumbers: result.partNumbers,
    })),
  };
}
