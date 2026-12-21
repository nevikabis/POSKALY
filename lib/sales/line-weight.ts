import { TARE_SOURCES, type LineWeight, type ReturnedWeight, type TareSource } from "@/lib/pg/vocab/sales/line-weights";
import { isValidQuantity, MAX_UNIT_DECIMALS } from "../catalog/unit-rules";

/**
 * posify-cloud (BT P2, D-768, the shared feature `weights`): the rule a weighed sale line is held to. The till weighs the
 * item with its container (the gross), takes a tare off it and sells the rest (the net) as the line's `qty`; the server
 * checks what the till sent against the item's unit and its own tare, so the stock, the price, the tax and the discounts
 * keep reading the line's `qty` alone. Pure and client-safe: createSale runs it, and a till may run it before it sends.
 *
 * - net = gross − tare, each in the item's unit and to its decimals (a gram item in whole grams, a kilogram one to 3);
 * - the tare is at least 0 and below the gross (a net of nothing is no sale);
 * - a scale label's line (`label`) takes no tare: the label already prints the net;
 * - a `product` tare is the product's own, as it stands now (an offline sale already happened, so its tare stands);
 * - a `manual` tare other than the product's (none counts as 0) needs `pos.tare_override` (`tareOverride`);
 * - `scale` (a tare read from a scale wired to the till) is reserved: nothing sends it yet, so it is refused.
 */

/** What a till sends beside a weighed line's `qty` (the net). */
export interface LineWeightInput {
  gross?: number | null;
  /** Absent: none (0). */
  tare?: number | null;
  tareSource?: string | null;
}

export type LineWeightRefusal = "source" | "gross" | "tare" | "tare_not_below_gross" | "label_tare" | "product_tare" | "net";

export type LineWeightCheck =
  | { ok: true; weight: LineWeight; tareOverride: boolean }
  | { ok: false; reason: LineWeightRefusal; message: string };

/** The tare sources a till may send now (`scale` is reserved). */
export const SENT_TARE_SOURCES: readonly TareSource[] = TARE_SOURCES.filter((source) => source !== "scale");

function placesOf(decimals: number): number {
  return Math.max(0, Math.min(MAX_UNIT_DECIMALS, Math.trunc(Number(decimals) || 0)));
}

/** A quantity in whole steps of the unit (10^decimals per unit), so a gross less a tare never drifts in floating point. */
function stepsOf(quantity: number, places: number): number {
  return Math.round(quantity * 10 ** places);
}

function fitsPlaces(quantity: number, places: number): boolean {
  const scaled = quantity * 10 ** places;
  return Math.abs(scaled - Math.round(scaled)) < 1e-9;
}

/**
 * Checks one weighed line. `qty` is the line's quantity as sent (the net), `unitDecimals` its unit's, `productTare` the
 * product's own tare now (null: none); `offlineReplay` lets a product tare that changed since the till cached it stand.
 */
export function checkLineWeight(
  input: LineWeightInput,
  line: { qty: number; unitDecimals: number; unitSymbol?: string; productTare?: number | null; offlineReplay?: boolean },
): LineWeightCheck {
  const places = placesOf(line.unitDecimals);
  const unit = line.unitSymbol ? ` ${line.unitSymbol}` : "";
  const fits = places > 0 ? `${places} decimals${unit ? ` of${unit}` : ""}` : `whole${unit ? `${unit}` : " units"}`;
  const source = typeof input.tareSource === "string" ? input.tareSource.trim() : "";
  if (!(SENT_TARE_SOURCES as readonly string[]).includes(source)) {
    return { ok: false, reason: "source", message: source === "scale" ? "A tare read from a scale is not taken yet" : "Say where the tare came from: label, product or manual" };
  }
  const tareSource = source as TareSource;
  const gross = Number(input.gross);
  if (!isValidQuantity(gross, places)) return { ok: false, reason: "gross", message: `The gross weight must be above 0 and fit ${fits}` };
  const tare = input.tare === undefined || input.tare === null ? 0 : Number(input.tare);
  if (!Number.isFinite(tare) || tare < 0 || !fitsPlaces(tare, places)) return { ok: false, reason: "tare", message: `The tare must be 0 or more and fit ${fits}` };
  const grossSteps = stepsOf(gross, places);
  const tareSteps = stepsOf(tare, places);
  if (tareSteps >= grossSteps) return { ok: false, reason: "tare_not_below_gross", message: "The tare must be less than the gross weight" };
  if (tareSource === "label" && tareSteps !== 0) return { ok: false, reason: "label_tare", message: "A scale label's weight is already net: it takes no tare" };
  const productTare = line.productTare !== undefined && line.productTare !== null && Number(line.productTare) > 0 ? Number(line.productTare) : null;
  const productSteps = productTare === null ? 0 : stepsOf(productTare, places);
  if (tareSource === "product" && !line.offlineReplay && (productTare === null || productSteps !== tareSteps)) {
    return {
      ok: false,
      reason: "product_tare",
      message: productTare === null ? "This item has no tare of its own: type the tare" : `This item's tare is ${productSteps / 10 ** places}${unit}: weigh it again`,
    };
  }
  const netSteps = grossSteps - tareSteps;
  if (stepsOf(Number(line.qty), places) !== netSteps || !fitsPlaces(Number(line.qty), places)) {
    return { ok: false, reason: "net", message: `The quantity must be the net weight: gross less tare, ${netSteps / 10 ** places}${unit}` };
  }
  return {
    ok: true,
    weight: { gross: grossSteps / 10 ** places, tare: tareSteps / 10 ** places, tareSource },
    tareOverride: tareSource === "manual" && tareSteps !== productSteps,
  };
}

/**
 * A returned part of a weighed line: its share of the line's gross and tare, so the parts of a line returned bit by bit add
 * up to the line (each share is the tare up to the units back now less the tare up to those back before, rounded to the
 * unit's steps). `qty` is the net coming back, which is what goes back on the shelf.
 */
export function returnedWeightOf(
  weight: Pick<LineWeight, "tare">,
  line: { soldQty: number; returnedBefore: number; qty: number; unitDecimals: number },
): ReturnedWeight {
  const places = placesOf(line.unitDecimals);
  const sold = stepsOf(line.soldQty, places);
  const before = stepsOf(line.returnedBefore, places);
  const back = stepsOf(line.qty, places);
  const tare = stepsOf(weight.tare, places);
  const tareUpTo = (steps: number) => (sold > 0 ? Math.round((tare * Math.min(steps, sold)) / sold) : 0);
  const tareBack = tareUpTo(before + back) - tareUpTo(before);
  return { gross: (back + tareBack) / 10 ** places, tare: tareBack / 10 ** places };
}
