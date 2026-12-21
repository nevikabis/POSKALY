/**
 * BT Lane H Hardware (D-776; docs/business-types/08-hardware.md "Cut-to-size, wastage ও remnant"): the cut plan, pure and
 * client-safe (the back office's Cut dialog and the till show the same figures the server keeps).
 *
 * A piece of `startLength` is cut into `cuts` (in order). Each cut takes the blade's kerf (`kerf`, the saw loss per cut;
 * the last cut takes none when it uses up the piece). What is left is the remnant: kept as its own piece when it is at
 * least `minRemnant` long, else written off as wastage with any offcut the cutter threw away (`wastage`). The figures are
 * worked in millionths (the stock ledger's six places), so they add up exactly: start = cuts + saw loss + wastage + remnant.
 */

export const MAX_CUTS = 50;
/** The shortest remnant kept as a piece unless the caller says otherwise (in the item's unit: 10 cm of a metre item). */
export const DEFAULT_MIN_REMNANT = 0.1;

const SCALE = 1_000_000;
export const toMicro = (value: number): number => Math.round(Number(value) * SCALE);
export const fromMicro = (value: number): number => value / SCALE;

export interface CutPlanInput {
  startLength: number;
  cuts: readonly number[];
  /** Saw loss per cut (the blade's width), 0 or more. */
  kerf?: number;
  /** An offcut thrown away besides the cuts, 0 or more. */
  wastage?: number;
  /** A remnant shorter than this is wastage; 0 keeps any remnant. */
  minRemnant?: number;
  /** The unit's decimals (a metre item with 3: millimetres); the figures must fit them. */
  decimals?: number;
}

export interface CutPlan {
  startLength: number;
  cuts: number[];
  cutTotal: number;
  sawLoss: number;
  wastage: number;
  remnant: number;
  /** The remnant is kept as a piece. */
  keepsRemnant: boolean;
}

export type CutPlanResult = { ok: true; plan: CutPlan } | { ok: false; errors: Record<string, string[]> };

function fitsDecimals(value: number, decimals: number): boolean {
  const scaled = value * 10 ** decimals;
  return Math.abs(scaled - Math.round(scaled)) < 1e-6;
}

/** The plan, or why it cannot be cut. */
export function planCut(input: CutPlanInput): CutPlanResult {
  const errors: Record<string, string[]> = {};
  const add = (field: string, message: string) => (errors[field] ??= []).push(message);
  const decimals = Math.max(0, Math.min(6, Math.trunc(input.decimals ?? 6)));
  const start = toMicro(input.startLength);
  const kerf = toMicro(input.kerf ?? 0);
  const extra = toMicro(input.wastage ?? 0);
  const minRemnant = toMicro(input.minRemnant ?? DEFAULT_MIN_REMNANT);
  const cuts = input.cuts.map((cut) => Number(cut));

  if (!(start > 0)) add("startLength", "The piece has no length");
  if (cuts.length === 0) add("cuts", "Enter at least one length to cut");
  if (cuts.length > MAX_CUTS) add("cuts", `At most ${MAX_CUTS} cuts from one piece`);
  if (cuts.some((cut) => !Number.isFinite(cut) || cut <= 0)) add("cuts", "Each cut is longer than nothing");
  else if (cuts.some((cut) => !fitsDecimals(cut, decimals))) add("cuts", `Each cut in at most ${decimals} decimals`);
  if (!Number.isFinite(kerf) || kerf < 0) add("kerf", "The saw loss is 0 or more");
  else if (!fitsDecimals(fromMicro(kerf), decimals)) add("kerf", `The saw loss in at most ${decimals} decimals`);
  if (!Number.isFinite(extra) || extra < 0) add("wastage", "The wastage is 0 or more");
  else if (!fitsDecimals(fromMicro(extra), decimals)) add("wastage", `The wastage in at most ${decimals} decimals`);
  if (!Number.isFinite(minRemnant) || minRemnant < 0) add("minRemnant", "The shortest remnant is 0 or more");
  if (Object.keys(errors).length > 0) return { ok: false, errors };

  const cutTotal = cuts.reduce((sum, cut) => sum + toMicro(cut), 0);
  // Every cut takes the kerf; the last cut takes none when nothing is left after it.
  let sawLoss = kerf * cuts.length;
  let left = start - cutTotal - sawLoss - extra;
  if (left < 0 && left + kerf >= 0) {
    sawLoss -= kerf;
    left += kerf;
  }
  if (left < 0) return { ok: false, errors: { cuts: [`The cuts need ${fromMicro(start - left)} and the piece is ${fromMicro(start)}`] } };

  const keepsRemnant = left > 0 && left >= minRemnant;
  const wastage = extra + (keepsRemnant ? 0 : left);
  const remnant = keepsRemnant ? left : 0;
  return {
    ok: true,
    plan: {
      startLength: fromMicro(start),
      cuts: cuts.map((cut) => fromMicro(toMicro(cut))),
      cutTotal: fromMicro(cutTotal),
      sawLoss: fromMicro(sawLoss),
      wastage: fromMicro(wastage),
      remnant: fromMicro(remnant),
      keepsRemnant,
    },
  };
}

/** Sum of lengths, exactly (millionths). */
export function sumLengths(lengths: readonly number[]): number {
  return fromMicro(lengths.reduce((sum, length) => sum + toMicro(length), 0));
}

/** The cutting fee: per cut, or a flat fee, never below 0 (rounded to the currency's 2 places). */
export function cuttingFeeOf(input: { cuts: number; perCut?: number | null; flat?: number | null }): number {
  const perCut = Math.max(0, Number(input.perCut ?? 0)) * Math.max(0, Math.trunc(input.cuts));
  const flat = Math.max(0, Number(input.flat ?? 0));
  return Math.round((perCut + flat) * 100) / 100;
}
