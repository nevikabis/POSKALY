import { partConditionOf, partSpecLine, type PartCondition } from "@/lib/auto-parts/specs/part-spec-rules";
import { AUTO_PARTS_SPEC_TEMPLATE } from "@/lib/specs/spec-templates";

/**
 * Ported from posmic (D-835, D-836; packages/core/src/product-profiles/profile-catalogue.ts): what the products list and the
 * till's "Product details" show by business type, for the two types posify ports the profile of: an electronics shop
 * (`electronics.devices`) and an auto parts shop (`autoparts.vehicles`). Pure and client-safe.
 */
export type ProductFactsKind = "electronics" | "auto_parts";

/** The shop's kind from its type-only features; null: neither (the till offers no details). */
export function productFactsKindOf(features: { devices: boolean; parts: boolean }): ProductFactsKind | null {
  if (features.devices) return "electronics";
  if (features.parts) return "auto_parts";
  return null;
}

/** Each kind's till facts (the profile's `tillFacts`), in order; price, SKU and barcode come around them. */
export const TILL_FACTS: Readonly<Record<ProductFactsKind, readonly string[]>> = Object.freeze({
  electronics: ["spec:ram_gb", "spec:storage_gb", "spec:network", "warrantyMonths"],
  auto_parts: ["brand", "spec:part_condition", "spec:viscosity", "spec:tyre_size", "warrantyMonths"],
});

/** The kind when the caller does not say it: the shop that holds the part condition field is an auto parts shop. */
export function factsKindOfFields(fieldKeys: readonly string[]): ProductFactsKind {
  return fieldKeys.includes("part_condition") ? "auto_parts" : "electronics";
}

export interface TillFact {
  /** `brand`, `warrantyMonths` or `spec:<key>`. */
  key: string;
  /** A specification field's name as the shop calls it; null for brand and warranty (the screen names them). */
  label: string | null;
  value: string | number | boolean;
  unit: string | null;
}

/** One product's till facts by its kind, in order; a fact it has no value for is left out. */
export function tillFacts(
  kind: ProductFactsKind,
  source: { brand?: string | null; warrantyMonths?: number | null; values: Readonly<Record<string, unknown>>; fields: ReadonlyArray<{ key: string; label: string; unit: string | null }> },
): TillFact[] {
  return TILL_FACTS[kind].flatMap((key): TillFact[] => {
    if (key === "brand") return source.brand ? [{ key, label: null, value: source.brand, unit: null }] : [];
    if (key === "warrantyMonths") return source.warrantyMonths ? [{ key, label: null, value: source.warrantyMonths, unit: null }] : [];
    const specKey = key.slice("spec:".length);
    const value = source.values[specKey];
    if (value === undefined || value === null || value === "" || (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean")) return [];
    const field = source.fields.find((each) => each.key === specKey);
    return [{ key, label: field?.label ?? specKey, value, unit: field?.unit ?? null }];
  });
}

/** The keys of the auto parts template (lib/specs/spec-templates.ts): an auto parts shop's file has a column for each it holds. */
export const AUTO_PARTS_SPEC_KEYS: ReadonlySet<string> = new Set(AUTO_PARTS_SPEC_TEMPLATE.map((field) => field.key));

/** The list's viscosity filter: the template's choices. */
export const VISCOSITY_CHOICES: readonly string[] = AUTO_PARTS_SPEC_TEMPLATE.find((field) => field.key === "viscosity")?.choices ?? [];

/** An auto parts shop's list facts of one product: its condition (the badge) and its specification line ("10W-40 · API SN"). */
export function partListFacts(values: Readonly<Record<string, unknown>> | null | undefined): { condition: PartCondition | null; line: string } {
  return { condition: partConditionOf(values), line: partSpecLine(values) };
}
