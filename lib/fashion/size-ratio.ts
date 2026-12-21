/**
 * BT T2 Fashion (D-766): buying a style by size ratio and sending it out to branches, worked the same in the browser
 * (the preview) and on the server (the check).
 *
 * - A ratio is whole or decimal weights ("1:2:2:1"); a total split by it gives whole pieces that add up to the total
 *   exactly: each its share rounded down, the pieces left over to the largest remainders (the larger weight first on a
 *   tie, then the earlier one). S:M:L:XL = 1:2:2:1 of 60 is 10/20/20/10; of 10, 2/3/3/2.
 * - A distribution splits each variant's pieces over the branches by their own ratio, the same way, so every size's
 *   pieces add up to what was there to send.
 *
 * Pure and runtime-free.
 */

/** The most weights a ratio takes (a style's sizes, or the branches). */
export const MAX_RATIO_PARTS = 40;

/** "1:2:2:1", "1 2 2 1", "1,2,2,1" as weights; null when one is not a number ≥ 0 or all are 0. */
export function parseRatio(text: string): number[] | null {
  const parts = text.trim().split(/[\s:,;/]+/).filter(Boolean);
  if (parts.length === 0 || parts.length > MAX_RATIO_PARTS) return null;
  const weights = parts.map(Number);
  if (weights.some((weight) => !Number.isFinite(weight) || weight < 0)) return null;
  return weights.some((weight) => weight > 0) ? weights : null;
}

/** The ratio written back ("1:2:2:1"). */
export const ratioText = (weights: readonly number[]) => weights.map((weight) => String(weight)).join(":");

/**
 * A whole total split by the weights into whole pieces that add up to it (largest remainder). Throws for a total that is
 * not a whole number ≥ 0, a weight below 0 or not a number, or weights that are all 0.
 */
export function splitByRatio(total: number, weights: readonly number[]): number[] {
  if (!Number.isInteger(total) || total < 0) throw new RangeError("The total must be a whole number of pieces, 0 or more");
  if (weights.length === 0 || weights.some((weight) => !Number.isFinite(weight) || weight < 0)) throw new RangeError("Each part of the ratio must be a number, 0 or more");
  const sum = weights.reduce((total_, weight) => total_ + weight, 0);
  if (sum <= 0) throw new RangeError("The ratio must have a part above 0");
  const quotas = weights.map((weight) => (total * weight) / sum);
  const pieces = quotas.map((quota) => Math.floor(quota + 1e-9));
  let left = total - pieces.reduce((total_, piece) => total_ + piece, 0);
  const order = quotas
    .map((quota, index) => ({ index, remainder: quota - pieces[index]!, weight: weights[index]! }))
    .filter((entry) => entry.weight > 0)
    .sort((a, b) => b.remainder - a.remainder || b.weight - a.weight || a.index - b.index);
  for (let at = 0; left > 0; at = (at + 1) % order.length, left -= 1) pieces[order[at]!.index]! += 1;
  return pieces;
}

export interface DistributionInput {
  /** What there is to send of each variant (whole pieces). */
  pieces: ReadonlyArray<{ variantId: string; quantity: number }>;
  /** Each branch's weight. */
  branches: ReadonlyArray<{ locationId: string; weight: number }>;
}

/** Each branch's pieces of each variant, the variants' pieces split by the branches' ratio; a branch given none is left out. */
export function distributeByRatio(input: DistributionInput): Array<{ locationId: string; lines: Array<{ variantId: string; quantity: number }> }> {
  const weights = input.branches.map((branch) => branch.weight);
  const byBranch = input.branches.map((branch) => ({ locationId: branch.locationId, lines: [] as Array<{ variantId: string; quantity: number }> }));
  for (const piece of input.pieces) {
    const split = splitByRatio(piece.quantity, weights);
    split.forEach((quantity, index) => {
      if (quantity > 0) byBranch[index]!.lines.push({ variantId: piece.variantId, quantity });
    });
  }
  return byBranch.filter((branch) => branch.lines.length > 0);
}

// ── The size chart's units ──────────────────────────────────────────────────

const CM_PER_INCH = 2.54;

/** A value written in one unit, in the other: every number in it converted ("96–100" cm is "37.8–39.4" in), one decimal. */
export function convertMeasure(value: string, from: "cm" | "in", to: "cm" | "in"): string {
  if (from === to) return value;
  return value.replace(/\d+(?:[.,]\d+)?/g, (number) => {
    const amount = Number(number.replace(",", "."));
    const converted = from === "cm" ? amount / CM_PER_INCH : amount * CM_PER_INCH;
    return String(Math.round(converted * 10) / 10);
  });
}
