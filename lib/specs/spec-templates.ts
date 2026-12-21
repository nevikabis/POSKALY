import type { SpecFieldKind, SpecTemplateField } from "../specifications/spec-rules";

/**
 * BT A shared (D-774; docs/business-types/00-shared-foundations.md F2): the specification templates of the hardware and
 * auto parts types, on D-770's typed base (`spec_fields`, `product_specs`). Pure and client-safe: the Fields tab lists them,
 * `addSpecTemplate` adds the fields a shop does not hold yet. Each field says whether the finder and the searches use it
 * (`filterable`) and whether the comparison sets it side by side (`comparable`); a DOT week is found, not compared.
 *
 * The electronics template stays D-770's (RAM, storage, display, refresh rate, battery, cameras, processor — the
 * chipset —, OS, network, dual SIM); both electronics types start from it.
 */

export interface SharedTemplateField extends SpecTemplateField {
  filterable: boolean;
  comparable: boolean;
}

const field = (key: string, label: string, kind: SpecFieldKind, options: { unit?: string; choices?: string[]; filterable?: boolean; comparable?: boolean } = {}): SharedTemplateField => ({
  key,
  label,
  kind,
  unit: options.unit ?? null,
  choices: options.choices ?? [],
  filterable: options.filterable ?? true,
  comparable: options.comparable ?? true,
});

export const PART_CONDITIONS = ["Genuine", "Aftermarket", "Used", "Reconditioned"] as const;

export const HARDWARE_SPEC_TEMPLATE: readonly SharedTemplateField[] = Object.freeze([
  field("length_mm", "Length", "number", { unit: "mm" }),
  field("width_mm", "Width", "number", { unit: "mm" }),
  field("thickness_mm", "Thickness", "number", { unit: "mm" }),
  field("diameter_mm", "Diameter", "number", { unit: "mm" }),
  field("material", "Material", "choice", { choices: ["Mild steel", "Stainless steel", "Galvanised iron", "Cast iron", "Brass", "Copper", "Aluminium", "PVC", "UPVC", "CPVC", "HDPE", "PPR", "Wood", "Other"] }),
  field("grade", "Grade / rating", "text"),
  field("finish", "Finish", "choice", { choices: ["Plain", "Galvanised", "Zinc plated", "Chrome", "Nickel", "Powder coated", "Painted", "Polished", "Black oxide", "Other"] }),
  field("pressure_bar", "Pressure rating", "number", { unit: "bar" }),
]);

export const AUTO_PARTS_SPEC_TEMPLATE: readonly SharedTemplateField[] = Object.freeze([
  field("viscosity", "Viscosity", "choice", { choices: ["0W-16", "0W-20", "0W-30", "5W-20", "5W-30", "5W-40", "10W-30", "10W-40", "15W-40", "20W-40", "20W-50", "SAE 30", "SAE 40", "SAE 50"] }),
  field("sae", "SAE grade", "text"),
  field("api_class", "API", "choice", { choices: ["SP", "SN Plus", "SN", "SM", "SL", "SJ", "CK-4", "CJ-4", "CI-4", "CH-4", "CF-4", "CF", "GL-4", "GL-5"] }),
  field("jaso", "JASO", "choice", { choices: ["MA", "MA1", "MA2", "MB", "FB", "FC", "FD"] }),
  field("tyre_size", "Tyre size", "text"),
  field("load_index", "Load index", "number"),
  field("speed_rating", "Speed rating", "choice", { choices: ["J", "K", "L", "M", "N", "P", "Q", "R", "S", "T", "U", "H", "V", "W", "Y", "Z"] }),
  field("dot_week_year", "DOT week/year", "text", { comparable: false }),
  field("battery_ah", "Battery", "number", { unit: "Ah" }),
  field("cca", "Cold cranking", "number", { unit: "A" }),
  field("terminal_layout", "Terminal layout", "choice", { choices: ["Right positive (0)", "Left positive (1)", "Side terminal", "Other"] }),
  field("part_condition", "Part condition", "choice", { choices: [...PART_CONDITIONS] }),
]);

/** The templates this lane adds beside D-770's electronics one (spec-rules.ts `SPEC_TEMPLATES` spreads them). */
export const SHARED_SPEC_TEMPLATES: Readonly<Record<string, readonly SharedTemplateField[]>> = Object.freeze({
  hardware: HARDWARE_SPEC_TEMPLATE,
  auto_parts: AUTO_PARTS_SPEC_TEMPLATE,
});

/** The template a business type starts from (its key in `SPEC_TEMPLATES`); null: none of its own. */
export const SPEC_TEMPLATE_BY_TYPE: Readonly<Record<string, string>> = Object.freeze({
  electronics: "electronics",
  electronics_installments: "electronics",
  hardware: "hardware",
  auto_parts: "auto_parts",
});

export function specTemplateForType(industry: string | null | undefined): string | null {
  return industry && Object.hasOwn(SPEC_TEMPLATE_BY_TYPE, industry) ? SPEC_TEMPLATE_BY_TYPE[industry]! : null;
}

/** Letters and digits only, lower case ("10W-40" → "10w40", "195/65 R15" → "19565r15"): how a typed search meets a value. */
export function specCompact(value: unknown): string {
  return String(value ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9.]+/g, "")
    .replace(/\.(?!\d)/g, "");
}

/** A typed number with its unit ("8gb", "6.5 in", "70 Ah") as the search reads it; null: not one. */
export function specNumberWithUnit(search: string): { value: number; unit: string } | null {
  const match = /^\s*(\d+(?:\.\d+)?)\s*([a-z]{1,6})\s*$/i.exec(search);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? { value, unit: match[2]!.toLowerCase() } : null;
}

/**
 * The words a product is found by, offline too (the till's snapshot): each filterable value compact ("10w40"), and a
 * number with its unit ("8gb", "70ah"). Pure; `fields` are the shop's active ones.
 */
export function specWordsOf(fields: ReadonlyArray<{ key: string; kind: SpecFieldKind; unit: string | null; filterable?: boolean }>, values: Record<string, unknown>): string[] {
  const words = new Set<string>();
  for (const each of fields) {
    if (each.filterable === false || each.kind === "yes_no") continue;
    const value = values[each.key];
    if (value === null || value === undefined || value === "") continue;
    const compact = specCompact(value);
    if (compact) words.add(compact);
    if (each.kind === "number" && each.unit) words.add(`${compact}${specCompact(each.unit)}`);
  }
  return [...words];
}

/** Whether an offline search meets a product's spec words (the server's `specMatches`, as far as words go). */
export function specWordsMatch(words: readonly string[] | undefined, search: string): boolean {
  if (!words?.length) return false;
  const needle = specCompact(search);
  if (needle.length < 2) return false;
  return words.some((word) => word.includes(needle));
}
