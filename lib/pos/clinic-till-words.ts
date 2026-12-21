/**
 * Clinic port D (posmic CLN-D, D-944): the till's words and glyphs in a clinic (business type `clinic`), from the owner's QA of a clinic's till. A service
 * line's person is the doctor, not a stylist; a category icon that is a salon's glyph (the "services" scissors the clinic preset
 * gave Lab test, a salon's personal care, beauty and make-up) is drawn as a clinic's: a flask for the services, a stethoscope
 * for the rest. Only how the till draws them: the stored icon is not changed. Every other type's till is as before. Pure.
 */

/** The clinic glyph a category icon is drawn as in a clinic's till, or null to draw the category's own. */
export type ClinicGlyph = "lab" | "doctor";

const CLINIC_GLYPHS: Readonly<Record<string, ClinicGlyph>> = {
  services: "lab",
  "personal-care": "doctor",
  beauty: "doctor",
  makeup: "doctor",
};

export function clinicGlyphOf(industry: string | undefined, icon: string | null | undefined): ClinicGlyph | null {
  if (industry !== "clinic" || !icon || !Object.hasOwn(CLINIC_GLYPHS, icon)) return null;
  return CLINIC_GLYPHS[icon]!;
}

/** The i18n key and English words of the person on a service line: a clinic's doctor, else the stylist (SAL-B, D-936). */
export function serviceLinePersonLabel(industry: string | undefined): { key: string; fallback: string } {
  return industry === "clinic" ? { key: "pos.stylist.doctorLabel", fallback: "Doctor" } : { key: "pos.stylist.label", fallback: "Stylist" };
}

/**
 * The return reasons the till offers in a clinic, with their English words (`pos.returns.reasons.<code>`): a service not given or
 * charged wrongly, never a size or a description. A clinic starts on "Charged by mistake"; "Other" asks for a note as before.
 */
export const CLINIC_RETURN_REASONS = ["test_not_done", "patient_left", "doctor_unavailable", "charged_by_mistake", "other"] as const;

export const CLINIC_RETURN_REASON_WORDS: Readonly<Record<(typeof CLINIC_RETURN_REASONS)[number], string>> = {
  test_not_done: "Test not done",
  patient_left: "Patient left before the service",
  doctor_unavailable: "Doctor unavailable",
  charged_by_mistake: "Charged by mistake",
  other: "Other",
};

/** The reasons the return dialog offers: a clinic's, else the shop's own list (`shop`). */
export function returnReasonsFor<T extends string>(industry: string | undefined, shop: readonly T[]): readonly string[] {
  return industry === "clinic" ? CLINIC_RETURN_REASONS : shop;
}

/** The reason the return dialog starts on. */
export function defaultReturnReason(industry: string | undefined): string {
  return industry === "clinic" ? "charged_by_mistake" : "changed_mind";
}

/**
 * Whether the return dialog says items go back into the counter's stock: always as before, but in a clinic only while a line
 * that can come back is stock (a consultation or a test goes back into no stock).
 */
export function restockHintShown(industry: string | undefined, lines: ReadonlyArray<{ kind?: string | null }>): boolean {
  if (lines.length === 0) return false;
  return industry !== "clinic" || lines.some((line) => line.kind === "stock");
}
