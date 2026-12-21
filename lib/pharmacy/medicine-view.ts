import type * as z from "zod";
import type { MedicineProfileSchema, MedicineGenericSchema, MedicineAlternativesSchema, FridgeListSchema, MedicineMarksSchema } from "@/lib/contracts/pharmacy";

/**
 * BT T1 Pharmacy (D-757): the Medicine card's and the generic index's model, as the API answers them (`pharmacy.*`): the
 * drafts the card edits, the body a save sends and the checks the server would make. Client-safe and pure. The lists are
 * the contracts' (packages/contracts/src/routes/pharmacy.ts); the web's test holds them equal.
 */

export type MedicineProfile = z.output<typeof MedicineProfileSchema>;
export type MedicineGeneric = z.output<typeof MedicineGenericSchema>;
/** BT T2 (D-758): the other brands of a medicine, with every branch's stock. */
export type MedicineAlternatives = z.output<typeof MedicineAlternativesSchema>;
export type MedicineAlternative = MedicineAlternatives["alternatives"][number];
/** BT T3 (D-759): a branch's fridge list, and the marks receiving shows beside its lines. */
export type FridgeList = z.output<typeof FridgeListSchema>;
export type MedicineMarks = z.output<typeof MedicineMarksSchema>["medicines"][number];

export const DOSAGE_FORMS = [
  "tablet",
  "capsule",
  "syrup",
  "suspension",
  "solution",
  "drops",
  "injection",
  "infusion",
  "inhaler",
  "nasal_spray",
  "cream",
  "ointment",
  "gel",
  "lotion",
  "powder",
  "sachet",
  "suppository",
  "patch",
  "other",
] as const;
export type DosageForm = (typeof DOSAGE_FORMS)[number];
export const STRENGTH_UNITS = ["mg", "g", "mcg", "ml", "mg/ml", "mg/5ml", "iu", "%", "mmol"] as const;
export type StrengthUnit = (typeof STRENGTH_UNITS)[number];
/** The units as printed (core's medicine-label.ts writes the same): symbols, the same in every language. */
export const STRENGTH_UNIT_TEXT: Record<StrengthUnit, string> = { mg: "mg", g: "g", mcg: "mcg", ml: "ml", "mg/ml": "mg/ml", "mg/5ml": "mg/5 ml", iu: "IU", "%": "%", mmol: "mmol" };
export const MAX_INGREDIENTS = 8;
/** BT T3 (D-759): where a medicine is kept (the contracts' list); the cold chain is the last two. */
export const STORAGE_CONDITIONS = ["room", "refrigerated", "frozen"] as const;
export type StorageCondition = (typeof STORAGE_CONDITIONS)[number];
/** BT T2 (D-758): a product's look-alikes at most (core's MAX_LOOK_ALIKES). */
export const MAX_LOOK_ALIKES = 10;

/** An ingredient as the card edits it: the generic's name as typed, the strength as typed. */
export interface IngredientDraft {
  key: string;
  name: string;
  strength: string;
  unit: StrengthUnit | "";
}

/** BT T2 (D-758): a product it looks or sounds like, as the card lists it. */
export interface LookAlikeDraft {
  productId: string;
  name: string;
}

export interface MedicineDraft {
  dosageForm: DosageForm | "";
  ingredients: IngredientDraft[];
  /** BT T2 (D-758): the marks and the look-alikes. */
  prescriptionRequired: boolean;
  controlled: boolean;
  highRisk: boolean;
  lookAlikes: LookAlikeDraft[];
  /** BT T3 (D-759): "" is not said. */
  storage: StorageCondition | "";
}

let keys = 0;
const nextKey = () => `ingredient-${++keys}`;

export function emptyIngredient(): IngredientDraft {
  return { key: nextKey(), name: "", strength: "", unit: "mg" };
}

export function medicineDraftOf(
  profile: Pick<MedicineProfile, "dosageForm" | "ingredients"> & Partial<Pick<MedicineProfile, "prescriptionRequired" | "controlled" | "highRisk" | "lookAlikes" | "storage">>,
): MedicineDraft {
  return {
    dosageForm: profile.dosageForm ?? "",
    prescriptionRequired: profile.prescriptionRequired ?? false,
    controlled: profile.controlled ?? false,
    highRisk: profile.highRisk ?? false,
    lookAlikes: (profile.lookAlikes ?? []).map((other) => ({ productId: other.productId, name: other.name })),
    storage: profile.storage ?? "",
    ingredients: profile.ingredients.map((ingredient) => ({
      key: nextKey(),
      name: ingredient.name,
      strength: ingredient.strength === null ? "" : String(Number(ingredient.strength)),
      unit: ingredient.strength === null ? "" : (ingredient.strengthUnit ?? ""),
    })),
  };
}

/** What the draft says, without its keys: two drafts that say the same are unchanged. */
export function medicineSignature(draft: MedicineDraft): string {
  return JSON.stringify([
    draft.dosageForm,
    draft.ingredients.map((ingredient) => [ingredient.name.trim().replace(/\s+/g, " ").toLowerCase(), ingredient.strength.trim(), ingredient.strength.trim() ? ingredient.unit : ""]),
    [draft.prescriptionRequired, draft.controlled, draft.highRisk],
    draft.lookAlikes.map((other) => other.productId).sort(),
    draft.storage,
  ]);
}

/** BT T2 (D-758): the badges a medicine carries, in the order they are shown (the till's line and the product page's). */
export type MedicineBadge = "rx" | "controlled" | "highRisk" | "lasa" | "fridge" | "frozen";

export function medicineBadgesOf(
  medicine: { prescriptionRequired?: boolean; controlled?: boolean; highRisk?: boolean; lookAlikes?: readonly unknown[]; storage?: string | null } | null | undefined,
): MedicineBadge[] {
  if (!medicine) return [];
  const badges: MedicineBadge[] = [];
  if (medicine.prescriptionRequired) badges.push("rx");
  if (medicine.controlled) badges.push("controlled");
  if (medicine.highRisk) badges.push("highRisk");
  if ((medicine.lookAlikes?.length ?? 0) > 0) badges.push("lasa");
  // BT T3 (D-759): the cold chain.
  if (medicine.storage === "refrigerated") badges.push("fridge");
  if (medicine.storage === "frozen") badges.push("frozen");
  return badges;
}

export type MedicineProblem = "nameMissing" | "nameTwice" | "strengthInvalid" | "unitMissing" | "tooMany" | "tooManyLookAlikes";

/** The checks the server makes, so the card says them before a save. */
export function medicineDraftProblems(draft: MedicineDraft): MedicineProblem[] {
  const problems = new Set<MedicineProblem>();
  if (draft.ingredients.length > MAX_INGREDIENTS) problems.add("tooMany");
  if (draft.lookAlikes.length > MAX_LOOK_ALIKES) problems.add("tooManyLookAlikes");
  const seen = new Set<string>();
  for (const ingredient of draft.ingredients) {
    const key = ingredient.name.trim().replace(/\s+/g, " ").toLowerCase();
    if (!key) problems.add("nameMissing");
    else if (seen.has(key)) problems.add("nameTwice");
    seen.add(key);
    const strength = ingredient.strength.trim();
    if (strength) {
      const amount = Number(strength);
      if (!Number.isFinite(amount) || amount <= 0) problems.add("strengthInvalid");
      if (!ingredient.unit) problems.add("unitMissing");
    }
  }
  return [...problems];
}

/** Posmic D-835: what a new product's save sends of its medicine; no body when nothing was said (a pharmacy's soap). An empty ingredient row is none. */
export function newMedicineBodyOf(
  draft: MedicineDraft,
  generics: readonly Pick<MedicineGeneric, "id" | "name">[],
): { problems: MedicineProblem[]; body: ReturnType<typeof medicineBodyOf> | null } {
  const said = { ...draft, ingredients: draft.ingredients.filter((ingredient) => ingredient.name.trim() || ingredient.strength.trim()) };
  const nothing = medicineSignature(said) === medicineSignature(medicineDraftOf({ dosageForm: null, ingredients: [] }));
  return { problems: medicineDraftProblems(said), body: nothing ? null : medicineBodyOf(said, generics) };
}

/** The save's body: a typed name the index has goes by its generic's id (matched in any case), any other by its name. */
export function medicineBodyOf(draft: MedicineDraft, generics: readonly Pick<MedicineGeneric, "id" | "name">[]) {
  const byKey = new Map(generics.map((generic) => [generic.name.trim().replace(/\s+/g, " ").toLowerCase(), generic.id]));
  return {
    dosageForm: draft.dosageForm || null,
    ingredients: draft.ingredients.map((ingredient) => {
      const name = ingredient.name.trim().replace(/\s+/g, " ");
      const genericId = byKey.get(name.toLowerCase());
      const strength = ingredient.strength.trim();
      return {
        ...(genericId ? { genericId } : { genericName: name }),
        strength: strength ? strength : null,
        strengthUnit: strength && ingredient.unit ? ingredient.unit : null,
      };
    }),
    prescriptionRequired: draft.prescriptionRequired,
    controlled: draft.controlled,
    highRisk: draft.highRisk,
    lookAlikeIds: draft.lookAlikes.map((other) => other.productId),
    storage: draft.storage || null,
  };
}
