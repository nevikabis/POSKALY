import type { DosageForm, StrengthUnit } from "@/lib/pg/vocab/products/medicines";

/**
 * BT T1 Pharmacy (D-757): how a medicine reads beside its brand, the same on the product page, the generic index and
 * the till: its ingredients with their strengths, joined by " + " ("Paracetamol 500 mg + Caffeine 65 mg"). Pure, so the
 * web and the till word it as the server does.
 */

export interface LabelIngredient {
  name: string;
  strength: number | null;
  strengthUnit: StrengthUnit | null;
}

const UNIT_TEXT: Record<StrengthUnit, string> = {
  mg: "mg",
  g: "g",
  mcg: "mcg",
  ml: "ml",
  "mg/ml": "mg/ml",
  "mg/5ml": "mg/5 ml",
  iu: "IU",
  "%": "%",
  mmol: "mmol",
};

/** "500 mg", "1 %", "125 mg/5 ml"; empty without a strength. At most six decimals, none trailing. */
export function strengthText(strength: number | null, unit: StrengthUnit | null): string {
  if (strength === null || unit === null || !Number.isFinite(strength)) return "";
  const amount = Number(strength.toFixed(6)).toString();
  return `${amount} ${UNIT_TEXT[unit] ?? unit}`;
}

export function ingredientText(ingredient: LabelIngredient): string {
  const strength = strengthText(ingredient.strength, ingredient.strengthUnit);
  return strength ? `${ingredient.name} ${strength}` : ingredient.name;
}

/** The ingredients as one line; empty when there are none. */
export function medicineLabel(ingredients: readonly LabelIngredient[]): string {
  return ingredients.map(ingredientText).join(" + ");
}

/** The words the till and the lists search a medicine by: its generics' names, lower case. */
export function medicineSearchWords(ingredients: readonly Pick<LabelIngredient, "name">[]): string[] {
  return ingredients.map((ingredient) => ingredient.name.toLowerCase());
}

export type { DosageForm, StrengthUnit };
