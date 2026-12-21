import { isId, moneyOk, problemsBag, textOrNull, wholeIn } from "../catering-actor";

/**
 * BT C1 Catering (D-805): the rules of a menu package (pure). A package is sold per guest; its sections ("Curry: choose 2")
 * offer dishes, each with a portion per guest (C3 scales the recipe by it) and an extra price per guest over the package
 * (0: in the price).
 */

export interface PackageItemInput {
  /** Given: the item kept (changed in place); absent: a new one. */
  id?: string | null;
  productId: string;
  variantId?: string | null;
  portionPerGuest: number;
  extraPrice?: number | null;
}

export interface PackageSectionInput {
  id?: string | null;
  name: string;
  minChoose: number;
  maxChoose: number;
  items?: readonly PackageItemInput[] | null;
}

export interface PackageInput {
  name: string;
  description?: string | null;
  pricePerGuest: number;
  minGuests?: number | null;
  /** The bill item (a service product); none: one is made with the package. */
  productId?: string | null;
  sortOrder?: number | null;
  sections: readonly PackageSectionInput[];
}

export const MAX_SECTIONS = 20;
export const MAX_ITEMS_PER_SECTION = 60;

const portionOk = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 100_000;

/** The problems of a package as sent, by field (pure). */
export function packageProblems(input: PackageInput): Record<string, string[]> {
  const { problems, add } = problemsBag();
  const name = textOrNull(input?.name, 120);
  if (!name) add("name", "Enter the package's name");
  if (!moneyOk(input?.pricePerGuest)) add("pricePerGuest", "Enter the price for one guest");
  if (input?.minGuests !== undefined && input.minGuests !== null && !wholeIn(input.minGuests, 1, 100_000)) add("minGuests", "1 to 100,000 guests");
  if (input?.productId && !isId(input.productId)) add("productId", "Choose the bill item");
  if (input?.sortOrder !== undefined && input.sortOrder !== null && !wholeIn(input.sortOrder, 0, 10_000)) add("sortOrder", "0 to 10,000");
  const sections = Array.isArray(input?.sections) ? input.sections : null;
  if (!sections) {
    add("sections", "Add the package's sections");
    return problems;
  }
  if (sections.length > MAX_SECTIONS) add("sections", `At most ${MAX_SECTIONS} sections`);
  const names = new Set<string>();
  sections.forEach((section, index) => {
    const at = `sections.${index}`;
    const sectionName = textOrNull(section?.name, 80);
    if (!sectionName) add(`${at}.name`, "Enter the section's name");
    else if (names.has(sectionName.toLowerCase())) add(`${at}.name`, "Each section's name once");
    else names.add(sectionName.toLowerCase());
    if (section?.id && !isId(section.id)) add(`${at}.id`, "Not this package's section");
    if (!wholeIn(section?.minChoose, 0, 50)) add(`${at}.minChoose`, "0 to 50 dishes");
    if (!wholeIn(section?.maxChoose, 1, 50)) add(`${at}.maxChoose`, "1 to 50 dishes");
    else if (wholeIn(section?.minChoose, 0, 50) && section.maxChoose < section.minChoose) add(`${at}.maxChoose`, "At least the fewest chosen");
    const items = section?.items ?? [];
    if (!Array.isArray(items) || items.length > MAX_ITEMS_PER_SECTION) {
      add(`${at}.items`, `At most ${MAX_ITEMS_PER_SECTION} dishes`);
      return;
    }
    const dishes = new Set<string>();
    items.forEach((item, itemIndex) => {
      const itemAt = `${at}.items.${itemIndex}`;
      if (item?.id && !isId(item.id)) add(`${itemAt}.id`, "Not this section's dish");
      if (!isId(item?.productId)) add(`${itemAt}.productId`, "Choose the dish");
      if (item?.variantId && !isId(item.variantId)) add(`${itemAt}.variantId`, "Choose the dish's variant");
      if (!portionOk(item?.portionPerGuest)) add(`${itemAt}.portionPerGuest`, "Enter how much one guest is served");
      if (item?.extraPrice !== undefined && item.extraPrice !== null && !moneyOk(item.extraPrice)) add(`${itemAt}.extraPrice`, "Enter the extra price for one guest, or 0");
      const key = `${String(item?.productId ?? "").toLowerCase()}:${String(item?.variantId ?? "").toLowerCase()}`;
      if (dishes.has(key)) add(`${itemAt}.productId`, "Each dish once in a section");
      dishes.add(key);
    });
    if (wholeIn(section?.minChoose, 0, 50) && items.length > 0 && items.length < section.minChoose) add(`${at}.items`, "Fewer dishes than must be chosen");
  });
  return problems;
}

/** A chosen dish of a section, as a menu sends it. */
export interface SectionChoice {
  sectionId: string;
  productId: string;
  variantId?: string | null;
}

/**
 * The problems of a session's choices for a package (pure): each section between its fewest and most, each dish one of
 * the section's.
 */
export function choiceProblems(
  sections: ReadonlyArray<{ id: string; name: string; minChoose: number; maxChoose: number; items: ReadonlyArray<{ productId: string; variantId: string | null }> }>,
  choices: readonly SectionChoice[],
): string[] {
  const problems: string[] = [];
  for (const section of sections) {
    const chosen = choices.filter((choice) => choice.sectionId === section.id);
    if (chosen.length < section.minChoose) problems.push(`${section.name}: choose at least ${section.minChoose}`);
    if (chosen.length > section.maxChoose) problems.push(`${section.name}: choose at most ${section.maxChoose}`);
    const keys = new Set<string>();
    for (const choice of chosen) {
      const offered = section.items.some((item) => item.productId === choice.productId && (item.variantId ?? null) === (choice.variantId ?? null));
      if (!offered) problems.push(`${section.name}: a dish the section does not offer`);
      const key = `${choice.productId}:${choice.variantId ?? ""}`;
      if (keys.has(key)) problems.push(`${section.name}: a dish chosen twice`);
      keys.add(key);
    }
  }
  if (choices.some((choice) => !sections.some((section) => section.id === choice.sectionId))) problems.push("A choice for a section the package does not have");
  return problems;
}
