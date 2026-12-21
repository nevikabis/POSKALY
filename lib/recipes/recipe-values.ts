/**
 * CG-32 (D-465): how an ingredient's take is named in the stock ledger. Selling a made item (or an option with
 * ingredients) writes one movement per ingredient under its sale line's reference and `.i<n>`
 * (`<sale stockKey>:<line id>.i0`, `.i1`, …), in the sale's own ledger call; a void puts each back under the same
 * reference (`void:<sale id>:<line id>.i0`), which the stock true-up reads back to the sale's movement. The usage
 * report and the journal's cost of goods find them by that suffix.
 */

/** The reference of a sale line's `n`th ingredient take. */
export function ingredientRef(lineId: string, n: number): string {
  return `${lineId}.i${n}`;
}

const INGREDIENT_REF = /^([0-9a-f]{24})\.i(\d+)$/;

/** The sale line an ingredient take's reference names; null for any other reference. */
export function ingredientOwnerOf(ref: string): string | null {
  const match = INGREDIENT_REF.exec(ref);
  return match ? match[1]! : null;
}

/** A stock movement's key that is an ingredient's take, as a PostgreSQL regular expression. */
export const INGREDIENT_KEY_PATTERN = "\\.i[0-9]+$";

/** The audit resource a recipe's change is recorded under: the product it makes. */
export const RECIPE_AUDIT_RESOURCE = "product";
