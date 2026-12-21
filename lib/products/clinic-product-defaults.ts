/**
 * Clinic port D (posmic CLN-D, D-944): what a new product starts with in a clinic (business type `clinic`), from the owner's QA of a clinic's catalogue.
 * A clinic's catalogue is mostly consultations, procedures and tests, so the form opens on Kind = Service. A test of the
 * "Lab test" category (the clinic preset's) is ordered by a doctor and billed at the desk, never booked as a slot: a new one
 * starts not bookable (CBC and X-ray had appeared on the public booking page at 30 minutes). The person may change both
 * before saving. Every other type starts as before. Pure.
 */

/** The kind a new product opens on: the page's `?kind=` when it names one, else a clinic's Service, else the form's own default. */
export function newProductKindFor<K extends string>(industry: string | undefined, asked: K | undefined): K | "service" | undefined {
  if (asked !== undefined) return asked;
  return industry === "clinic" ? "service" : undefined;
}

/** The names of the categories whose new services start not bookable in a clinic (lower case, trimmed). */
const NOT_BOOKABLE_CATEGORIES: readonly string[] = ["lab test", "lab tests"];

/**
 * Whether a new service in the category (by id, up to its parents) starts bookable: false for a clinic's lab tests, true
 * otherwise (D-938's default). `categories`: the form's options.
 */
export function newServiceBookableFor(
  industry: string | undefined,
  categoryId: string | null | undefined,
  categories: ReadonlyArray<{ _id: string; name: string; parentId: string | null }>,
): boolean {
  if (industry !== "clinic" || !categoryId) return true;
  const byId = new Map(categories.map((category) => [category._id, category]));
  let cursor = byId.get(categoryId);
  for (let depth = 0; cursor && depth < 5; depth += 1) {
    if (NOT_BOOKABLE_CATEGORIES.includes(cursor.name.trim().toLowerCase())) return false;
    cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
  }
  return true;
}
