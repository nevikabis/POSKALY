import type { HotelMinibarCountLine } from "@/lib/pg/schema";
import { round4 } from "./folio-reconciliation-rules";
import type { PmsReport } from "./pms-reports";

/**
 * D-847 (a hotel's Reports tab): the figures of the hotel's new reports, pure (no database), so the reports and the tests
 * agree. The manager's day report reads two PMS windows (pms-reports.ts); the business mix sums room-nights by a key; the
 * guest register tells a foreign guest from the shop's country; the minibar sums its counts' lines by item.
 */

// ------------------------------------------------------------------ business mix

export interface MixInput {
  key: string;
  label: string;
  nights: number;
  revenue: number;
  bookings: number;
  /** The rooms of a room type (its occupancy); null where a key has no rooms of its own (a source, a rate plan). */
  rooms?: number | null;
}

export interface MixRow extends MixInput {
  adr: number;
  share: number;
  occupancyPercent: number | null;
}

const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

/**
 * Each key's nights and revenue with its ADR (revenue ÷ nights), its share of the period's room revenue (%), and, for a key
 * with rooms, its occupancy (nights ÷ rooms × the period's nights, %); the biggest revenue first.
 */
export function mixRows(groups: readonly MixInput[], periodNights: number): MixRow[] {
  const revenue = groups.reduce((sum, group) => sum + group.revenue, 0);
  return groups
    .map((group) => ({
      ...group,
      revenue: round4(group.revenue),
      adr: group.nights > 0 ? round4(group.revenue / group.nights) : 0,
      share: revenue > 0 ? round2((group.revenue / revenue) * 100) : 0,
      occupancyPercent: group.rooms === undefined || group.rooms === null ? null : group.rooms > 0 && periodNights > 0 ? round2((group.nights / (group.rooms * periodNights)) * 100) : 0,
    }))
    .sort((a, b) => b.revenue - a.revenue || b.nights - a.nights || a.label.localeCompare(b.label));
}

// ------------------------------------------------------------------ the manager's day report

export interface FlashMoney {
  collected: number;
  refunded: number;
}

type FlashFigures = Pick<PmsReport, "whole" | "movement">;

export interface FlashRow {
  window: "period" | "monthToDate";
  figures: {
    soldNights: number;
    availableNights: number;
    occupancyPercent: number;
    adr: number;
    revpar: number;
    roomRevenue: number;
    arrivals: number;
    departures: number;
    noShows: number;
    cancellations: number;
    netCollected: number;
  };
}

/** The day report's two rows: the period's figures and the month to date's (rooms, occupancy, ADR, RevPAR, revenue, movement, the front desk's net takings). */
export function flashRows(period: FlashFigures, month: FlashFigures, money: { period: FlashMoney; month: FlashMoney }): FlashRow[] {
  const row = (window: FlashRow["window"], figures: FlashFigures, takings: FlashMoney): FlashRow => ({
    window,
    figures: {
      soldNights: figures.whole.soldNights,
      availableNights: figures.whole.availableNights,
      occupancyPercent: figures.whole.occupancyPercent,
      adr: figures.whole.adr,
      revpar: figures.whole.revpar,
      roomRevenue: figures.whole.revenue,
      arrivals: figures.movement.arrivals,
      departures: figures.movement.departures,
      noShows: figures.movement.noShows,
      cancellations: figures.movement.cancellations,
      netCollected: round4(takings.collected - takings.refunded),
    },
  });
  return [row("period", period, money.period), row("monthToDate", month, money.month)];
}

/** The first day of the month the period ends in, the month to date's start. */
export function monthStartOf(day: string): string {
  return `${day.slice(0, 8)}01`;
}

// ------------------------------------------------------------------ guest register

/** A guest from abroad: a nationality given and not the shop's country (no shop country: any nationality given). */
export function isForeignGuest(nationality: string | null | undefined, shopCountry: string | null | undefined): boolean {
  if (!nationality) return false;
  return !shopCountry || nationality.toUpperCase() !== shopCountry.toUpperCase();
}

// ------------------------------------------------------------------ minibar

export interface MinibarItemRow {
  name: string;
  quantity: number;
  amount: number;
  rooms: number;
}

/** The counts' lines by item (product and variant): units taken, their amount, and the rooms they were taken in; most amount first. */
export function minibarByItem(counts: ReadonlyArray<{ roomId: string; lines: readonly HotelMinibarCountLine[] }>): MinibarItemRow[] {
  const byItem = new Map<string, { name: string; quantity: number; amount: number; rooms: Set<string> }>();
  for (const count of counts) {
    for (const line of count.lines) {
      if (!(Number(line.quantity) > 0)) continue;
      const key = `${line.productId}:${line.variantId ?? ""}`;
      const entry = byItem.get(key) ?? { name: line.name, quantity: 0, amount: 0, rooms: new Set<string>() };
      entry.quantity = round4(entry.quantity + Number(line.quantity));
      entry.amount = round4(entry.amount + Number(line.amount ?? Number(line.quantity) * Number(line.unitPrice)));
      entry.rooms.add(count.roomId);
      byItem.set(key, entry);
    }
  }
  return [...byItem.values()]
    .map((entry) => ({ name: entry.name, quantity: entry.quantity, amount: entry.amount, rooms: entry.rooms.size }))
    .sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));
}
