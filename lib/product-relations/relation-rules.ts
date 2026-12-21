/**
 * BT A shared (D-774; 00-shared F4): the rules of product relations, pure (the relation card checks the same before it
 * sends).
 *
 * `compatible_with` and `alternate` read the same from either side, so a pair is kept once with the smaller id first.
 * `supersedes` has a direction: the current part replaces the old one. An old part has one replacement at a time, so a
 * part's line of replacements is a chain; a new link that would make the chain turn back on itself is refused.
 */

export const RELATION_KINDS = ["compatible_with", "supersedes", "alternate"] as const;
export type RelationKind = (typeof RELATION_KINDS)[number];
export const SYMMETRIC_KINDS: ReadonlySet<RelationKind> = new Set(["compatible_with", "alternate"]);
export const PART_NUMBER_KINDS = ["oem", "aftermarket", "old", "maker"] as const;
export type PartNumberKind = (typeof PART_NUMBER_KINDS)[number];

export const RELATION_LIMITS = { note: 200, number: 60, maker: 80, perProduct: 200, chain: 50 } as const;

/** A link as it is kept: a symmetric pair the smaller id first; a supersession as said (current, old). */
export function storedPair(kind: RelationKind, productId: string, relatedProductId: string): { productId: string; relatedProductId: string } {
  const a = productId.toLowerCase();
  const b = relatedProductId.toLowerCase();
  if (SYMMETRIC_KINDS.has(kind) && b < a) return { productId: b, relatedProductId: a };
  return { productId: a, relatedProductId: b };
}

/** A part number as looked up: upper case, letters and digits only ("04152-yzza6" → "04152YZZA6"). */
export function normalizePartNumber(value: unknown): string {
  return String(value ?? "")
    .toUpperCase()
    .normalize("NFKD")
    .replace(/[^A-Z0-9]+/g, "")
    .slice(0, RELATION_LIMITS.number);
}

/**
 * Whether `current` superseding `old` would close a loop, given each old part's replacement (`replacedBy`: old → current).
 * It would when `old` is `current` itself or is reached by following `current`'s own replacements forward.
 */
export function supersessionCycle(replacedBy: ReadonlyMap<string, string>, current: string, old: string): boolean {
  if (current === old) return true;
  const seen = new Set<string>();
  let at: string | undefined = current;
  while (at && !seen.has(at)) {
    if (at === old) return true;
    seen.add(at);
    at = replacedBy.get(at);
  }
  return false;
}

/** The chain from a part to the part that replaces it now (`replacedBy`: old → current), the part first; loops stop. */
export function supersessionChain(replacedBy: ReadonlyMap<string, string>, start: string, limit: number = RELATION_LIMITS.chain): string[] {
  const chain = [start];
  const seen = new Set(chain);
  let at = replacedBy.get(start);
  while (at && !seen.has(at) && chain.length <= limit) {
    chain.push(at);
    seen.add(at);
    at = replacedBy.get(at);
  }
  return chain;
}
