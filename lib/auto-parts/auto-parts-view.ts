import type { CoreDeposit, CustomerVehicle } from "./auto-parts-api";

/**
 * POS-107 3D: what the auto parts pages show, worked out apart from the screens so it can be tested. None of it records
 * anything: the server settles a core deposit and keeps the sums.
 */

const round4 = (value: number) => Math.round(value * 10_000) / 10_000;
const number = (value: string | number | null | undefined) => (value === null || value === undefined || value === "" ? 0 : Number(value));

export interface CoreBack {
  /** Units of the part still to come back. */
  left: number;
  /** Whether `qty` is a number of units the deposit can take back (more than none, no more than are left). */
  ok: boolean;
  /** What goes back for those units, never more than the deposit holds; the last units take what is left (as the server does). */
  amount: number;
  /** What is held. */
  held: number;
}

/** The units and money of giving a core back: the server's own rule (`returnCore`), told before it is asked. */
export function coreBackOf(deposit: Pick<CoreDeposit, "qty" | "returnedQty" | "unitAmount" | "heldAmount">, qty: number): CoreBack {
  const left = round4(number(deposit.qty) - number(deposit.returnedQty));
  const held = number(deposit.heldAmount);
  const ok = Number.isFinite(qty) && qty > 0 && qty <= left;
  if (!ok) return { left, ok, amount: 0, held };
  return { left, ok, amount: qty === left ? held : Math.min(held, round4(qty * number(deposit.unitAmount))), held };
}

export type NextService = { kind: "none" } | { kind: "day"; day: string } | { kind: "km"; km: number } | { kind: "both"; day: string; km: number };

/** What a vehicle's next service is waiting on: a day, a distance, both, or nothing the vehicle has said. A missing half is never written as a dash. */
export function nextServiceOf(vehicle: Pick<CustomerVehicle, "nextServiceOn" | "nextServiceKm">): NextService {
  const day = vehicle.nextServiceOn;
  const km = vehicle.nextServiceKm;
  if (day && km) return { kind: "both", day, km };
  if (day) return { kind: "day", day };
  if (km) return { kind: "km", km };
  return { kind: "none" };
}

/** The last `count` months, newest first, as the first day of each (`2026-12-01`). */
export function monthsBack(today: string, count: number): string[] {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7)) - 1;
  return Array.from({ length: count }, (_, index) => {
    const at = new Date(Date.UTC(year, month - index, 1));
    return at.toISOString().slice(0, 10);
  });
}

/** The day after a month's first day (the server's cost read ends on a day it does not include). */
export function monthEnd(firstDay: string): string {
  const at = new Date(`${firstDay}T00:00:00Z`);
  at.setUTCMonth(at.getUTCMonth() + 1);
  return at.toISOString().slice(0, 10);
}

export interface Spot {
  callout: string;
  x: number;
  y: number;
  productId: string;
  productName: string;
}

const clamp = (value: number) => Math.min(100, Math.max(0, Math.round(value * 100) / 100));

/** A number on a drawing moved by a step in percent (the arrow keys), kept inside the drawing. */
export function nudged(spot: Pick<Spot, "x" | "y">, dx: number, dy: number): { x: number; y: number } {
  return { x: clamp(spot.x + dx), y: clamp(spot.y + dy) };
}

/** A number taken away: the ones after it close up, so the drawing never skips one. */
export function withoutSpot(spots: readonly Spot[], index: number): Spot[] {
  return spots.filter((_, at) => at !== index).map((spot, at) => ({ ...spot, callout: String(at + 1) }));
}

/** A reminder's words with sample values in place of `{customer}`, `{vehicle}`, `{due}` and `{shop}` (what the person would send, as the server fills them). */
export function reminderPreview(template: string, values: { customer: string; vehicle: string; due: string; shop: string }): string {
  return template.replace(/\{(customer|vehicle|due|shop)\}/g, (_, name: keyof typeof values) => values[name]);
}
