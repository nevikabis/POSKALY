import type { UnitDimension } from "@/lib/restaurant/till/unit-measures";
import { MAX_PACK_UNITS, measuredPackFactor, packFactorProblem, unitMeasureOf, type PackFactorProblem } from "./pack-unit-rules";
import type { ProductPackUnitsView } from "./pack-unit-store";

/**
 * Posmic CG-37 (D-490; apps/web/lib/pack-units/pack-unit-view.ts): the Units card's model, as the API answers a product's packs
 * (`GET /api/products/{id}/units`): the drafts the card edits, the rule a pack's unit and factor follow (the server's own,
 * ./pack-unit-rules.ts), and the body a save sends. Client-safe and pure.
 */

export type ProductPackUnits = ProductPackUnitsView;

/** A unit of the units list with its measure (Posify: its symbol's). */
export interface PackUnitOption {
  _id: string;
  name: string;
  symbol: string;
  decimals: number;
  dimension: UnitDimension;
  factor: number;
}

/** The units list as the card offers it: each with its symbol's measure. */
export function packUnitOptionsOf(units: ReadonlyArray<{ _id: string; name: string; symbol: string; decimals?: number | null }>): PackUnitOption[] {
  return units.map((unit) => {
    const measure = unitMeasureOf(unit);
    return { _id: unit._id, name: unit.name, symbol: unit.symbol, decimals: unit.decimals ?? 0, dimension: measure.dimension, factor: measure.factor };
  });
}

/** A pack as the card edits it: its inputs as typed. */
export interface PackDraft {
  key: string;
  /** The pack's id once saved: kept by the save. */
  id: string | null;
  variantId: string | null;
  unitId: string;
  factor: string;
  barcode: string;
  price: string;
  buy: boolean;
  sell: boolean;
  defaultBuy: boolean;
}

let sequence = 0;
const nextKey = () => `pack-${++sequence}`;

/** The saved packs as drafts. */
export function packDraftsOf(view: ProductPackUnits): PackDraft[] {
  return view.units.map((unit) => ({
    key: nextKey(),
    id: unit.id,
    variantId: unit.variantId,
    unitId: unit.unitId,
    factor: String(unit.factor),
    barcode: unit.barcode ?? "",
    price: unit.price === null ? "" : String(unit.price),
    buy: unit.buy,
    sell: unit.sell,
    defaultBuy: unit.defaultBuy,
  }));
}

/** A new pack: the first unit the product has none of, its measured factor when it has one. */
export function emptyPack(units: readonly PackUnitOption[], base: { _id: string | null; dimension: UnitDimension; factor: number }, taken: readonly PackDraft[], variantId: string | null = null): PackDraft {
  const used = new Set(taken.filter((pack) => pack.variantId === variantId).map((pack) => pack.unitId));
  const unit = units.find((option) => option._id !== base._id && !used.has(option._id) && packFactorProblem(option, base, measuredPackFactor(option, base) ?? 1) === null);
  const measured = unit ? measuredPackFactor(unit, base) : null;
  return { key: nextKey(), id: null, variantId, unitId: unit?._id ?? "", factor: measured !== null ? String(measured) : "", barcode: "", price: "", buy: true, sell: true, defaultBuy: false };
}

/** What a pack's unit fixes its factor to, if anything (a unit of the stock unit's own dimension). */
export function fixedFactorOf(unit: PackUnitOption | undefined, base: { dimension: UnitDimension; factor: number }): number | null {
  return unit ? measuredPackFactor(unit, base) : null;
}

export type PackDraftProblem = PackFactorProblem | "unit" | "twice" | "price" | "use" | "defaults" | "too_many";

/** Why the packs cannot be saved as typed, each once, in the order met; empty: they can. The server checks again. */
export function packDraftProblems(drafts: readonly PackDraft[], units: readonly PackUnitOption[], base: { _id: string | null; dimension: UnitDimension; factor: number }): PackDraftProblem[] {
  const problems = new Set<PackDraftProblem>();
  if (drafts.length > MAX_PACK_UNITS) problems.add("too_many");
  const seen = new Set<string>();
  const defaults = new Set<string>();
  for (const draft of drafts) {
    const unit = units.find((option) => option._id === draft.unitId);
    if (!unit) {
      problems.add("unit");
      continue;
    }
    const key = `${draft.variantId ?? ""}:${draft.unitId}`;
    if (seen.has(key)) problems.add("twice");
    seen.add(key);
    const why = packFactorProblem(unit, base, Number(draft.factor), unit._id === base._id);
    if (why) problems.add(why);
    if (draft.price.trim() && !(Number(draft.price) >= 0)) problems.add("price");
    if (!draft.buy && !draft.sell) problems.add("use");
    if (draft.defaultBuy) {
      if (!draft.buy || defaults.has(draft.variantId ?? "")) problems.add("defaults");
      defaults.add(draft.variantId ?? "");
    }
  }
  return [...problems];
}

/** The body a save sends. */
export function packBodyOf(drafts: readonly PackDraft[], version: number) {
  return {
    version,
    units: drafts.map((draft) => ({
      ...(draft.id ? { id: draft.id } : {}),
      variantId: draft.variantId,
      unitId: draft.unitId,
      factor: Number(draft.factor.trim()),
      barcode: draft.barcode.trim() || null,
      price: draft.price.trim() ? Number(draft.price.trim()) : null,
      buy: draft.buy,
      sell: draft.sell,
      defaultBuy: draft.defaultBuy && draft.buy,
    })),
  };
}

/** What the drafts hold, to tell a change from the saved packs. */
export function packSignature(drafts: readonly PackDraft[]): string {
  return JSON.stringify(drafts.map((draft) => [draft.id, draft.variantId, draft.unitId, draft.factor.trim(), draft.barcode.trim(), draft.price.trim(), draft.buy, draft.sell, draft.defaultBuy]));
}

/** The words each problem is refused with on the card, in English (the card's `tSafe` fallback). */
export const PACK_DRAFT_PROBLEM_TEXT: Readonly<Record<PackDraftProblem, string>> = Object.freeze({
  dimension: "A pack is a counted unit, or a unit of what the stock unit measures.",
  measured: "This unit's size is fixed by the stock unit.",
  range: "Enter how many of the stock unit one pack holds (more than 0).",
  same_unit: "The stock unit is not a pack of itself.",
  unit: "Choose a unit for every pack.",
  twice: "A unit is a pack once for the product or a variant.",
  price: "Enter a price of 0 or more, or leave it empty.",
  use: "A pack is bought in, sold in, or both.",
  defaults: "One default buying pack for the product or a variant, and it is bought in.",
  too_many: "At most 30 packs.",
});
