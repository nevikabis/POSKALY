/**
 * BT T2 Electronics (D-770): the rules of product specifications, pure (the screens check the same before they send).
 *
 * A shop's field is a number with its unit ("RAM", GB), a word ("Processor"), one of a list ("Network": 4G, 5G) or yes/no
 * ("Dual SIM"). Its key (`ram_gb`) names the value in a product's specification and never changes. A template is a set of
 * fields a type starts from, added by the owner's one click (the electronics one; Hardware's dimensions and Auto Parts'
 * fitment come to the same base later). A product's specification is saved whole: a value per field said, none for the rest.
 */

import { SHARED_SPEC_TEMPLATES } from "../specs/spec-templates";

export const SPEC_FIELD_KINDS = ["number", "text", "choice", "yes_no"] as const;
export type SpecFieldKind = (typeof SPEC_FIELD_KINDS)[number];
export type SpecValue = number | string | boolean;

export const SPEC_LIMITS = { key: 40, label: 80, unit: 16, choice: 40, choices: 40, text: 200, fields: 100, number: 1_000_000_000 } as const;

export interface SpecFieldShape {
  key: string;
  label: string;
  kind: SpecFieldKind;
  unit?: string | null;
  choices?: string[];
}

export interface SpecTemplateField extends SpecFieldShape {
  unit: string | null;
  choices: string[];
}

const field = (key: string, label: string, kind: SpecFieldKind, unit: string | null = null, choices: string[] = []): SpecTemplateField => ({ key, label, kind, unit, choices });

/** The fields a shop of a type may start from; the key is the template's name. */
export const SPEC_TEMPLATES: Readonly<Record<string, readonly SpecTemplateField[]>> = Object.freeze({
  electronics: Object.freeze([
    field("ram_gb", "RAM", "number", "GB"),
    field("storage_gb", "Storage", "number", "GB"),
    field("display_in", "Display", "number", "in"),
    field("refresh_hz", "Refresh rate", "number", "Hz"),
    field("battery_mah", "Battery", "number", "mAh"),
    field("main_camera_mp", "Main camera", "number", "MP"),
    field("front_camera_mp", "Front camera", "number", "MP"),
    field("processor", "Processor", "text"),
    field("os", "Operating system", "choice", null, ["Android", "iOS", "HarmonyOS", "Windows", "macOS", "Linux", "Other"]),
    field("network", "Network", "choice", null, ["2G", "3G", "4G", "5G"]),
    field("dual_sim", "Dual SIM", "yes_no"),
  ]),
  // BT A shared (D-774): hardware's dimensions and auto parts' oil, tyre and battery fields (../specs/spec-templates.ts).
  ...SHARED_SPEC_TEMPLATES,
});

export type SpecTemplateName = keyof typeof SPEC_TEMPLATES;

/** A real calendar day as YYYY-MM-DD ("2024-02-30" is not). */
export function isCalendarDay(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const at = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === value;
}

const KEY = /^[a-z][a-z0-9_]{0,39}$/;
const clean = (value: unknown) => (typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "");

/** A typed label as a key ("Main camera" → `main_camera`), for a new field whose key was not said. */
export function specKeyOf(label: string): string {
  const key = label
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^[^a-z]+/, "")
    .replace(/_+$/, "")
    .slice(0, SPEC_LIMITS.key);
  return key.replace(/_+$/, "");
}

/** A field as it is kept, or every problem by field. */
export function specFieldProblems(input: { key?: unknown; label?: unknown; kind?: unknown; unit?: unknown; choices?: unknown }) {
  const errors: Record<string, string[]> = {};
  const add = (name: string, message: string) => (errors[name] ??= []).push(message);
  const label = clean(input.label);
  if (!label) add("label", "Give the field a name");
  else if (label.length > SPEC_LIMITS.label) add("label", `At most ${SPEC_LIMITS.label} characters`);
  const key = clean(input.key) || specKeyOf(label);
  if (!KEY.test(key)) add("key", "Small letters, digits and _, starting with a letter, at most 40");
  const kind = SPEC_FIELD_KINDS.includes(input.kind as SpecFieldKind) ? (input.kind as SpecFieldKind) : null;
  if (!kind) add("kind", `One of ${SPEC_FIELD_KINDS.join(", ")}`);
  const unit = kind === "number" ? clean(input.unit) || null : null;
  if (unit && unit.length > SPEC_LIMITS.unit) add("unit", `At most ${SPEC_LIMITS.unit} characters`);
  const raw = Array.isArray(input.choices) ? input.choices.map(clean).filter(Boolean) : [];
  const choices = kind === "choice" ? [...new Map(raw.map((choice) => [choice.toLowerCase(), choice])).values()] : [];
  if (kind === "choice") {
    if (choices.length === 0) add("choices", "Give at least one choice");
    if (choices.length > SPEC_LIMITS.choices) add("choices", `At most ${SPEC_LIMITS.choices} choices`);
    if (choices.some((choice) => choice.length > SPEC_LIMITS.choice)) add("choices", `A choice is at most ${SPEC_LIMITS.choice} characters`);
  }
  return { values: { key, label, kind: kind ?? "text", unit, choices }, errors };
}

/** A number as kept: finite, 0 to a billion, at most 6 decimals (a typed "6.5" counts). */
function numberOf(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value.trim()) : Number.NaN;
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > SPEC_LIMITS.number) return null;
  return Number(parsed.toFixed(6));
}

/**
 * A product's values as kept, for the shop's active fields: each said value checked against its field (a number, a word,
 * one of the field's choices as it is written there, yes/no), none for an empty one. An unknown key is a problem.
 */
export function specValuesProblems(fields: readonly SpecFieldShape[], input: Record<string, unknown>) {
  const errors: Record<string, string[]> = {};
  const values: Record<string, SpecValue> = {};
  const byKey = new Map(fields.map((each) => [each.key, each]));
  for (const [key, raw] of Object.entries(input ?? {})) {
    const own = byKey.get(key);
    if (!own) {
      (errors[key] ??= []).push("Unknown specification field");
      continue;
    }
    if (raw === null || raw === undefined || raw === "") continue;
    if (own.kind === "number") {
      const number = numberOf(raw);
      if (number === null) (errors[key] ??= []).push(`A number, 0 to ${SPEC_LIMITS.number}`);
      else values[key] = number;
    } else if (own.kind === "yes_no") {
      if (typeof raw === "boolean") values[key] = raw;
      else (errors[key] ??= []).push("Yes or no");
    } else if (own.kind === "choice") {
      const word = clean(raw).toLowerCase();
      const found = (own.choices ?? []).find((choice) => choice.toLowerCase() === word);
      if (found) values[key] = found;
      else (errors[key] ??= []).push(`One of ${(own.choices ?? []).join(", ")}`);
    } else {
      const text = clean(raw);
      if (text.length > SPEC_LIMITS.text) (errors[key] ??= []).push(`At most ${SPEC_LIMITS.text} characters`);
      else if (text) values[key] = text;
    }
  }
  return { values, errors };
}

/** A value as the comparison and the product page print it ("8 GB", "Yes", "5G"). */
export function specValueText(field: Pick<SpecFieldShape, "kind" | "unit">, value: SpecValue | null | undefined, words: { yes: string; no: string } = { yes: "Yes", no: "No" }): string {
  if (value === null || value === undefined || value === "") return "";
  if (field.kind === "yes_no") return value === true ? words.yes : words.no;
  if (field.kind === "number") return field.unit ? `${value} ${field.unit}` : String(value);
  return String(value);
}

/** The rows of a comparison whose values are not all the same (an empty value counts as one). */
export function differingKeys(keys: readonly string[], products: ReadonlyArray<{ values: Record<string, SpecValue> }>): Set<string> {
  const out = new Set<string>();
  for (const key of keys) {
    const seen = new Set(products.map((product) => JSON.stringify(product.values[key] ?? null)));
    if (seen.size > 1) out.add(key);
  }
  return out;
}
