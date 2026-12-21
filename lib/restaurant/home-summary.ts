import "server-only";

import { and, eq, gte, inArray, isNotNull, lt, ne, sql } from "drizzle-orm";
import { addDays, dayStart } from "@/lib/dates/business-time";
import { db } from "@/lib/pg/client";
import { rstFloors, rstKitchenTickets, rstTables, rstTabs, saleDraftLines, saleDrafts, sales } from "@/lib/pg/schema";

/**
 * Posmic D-817 (the 7 Dec restaurant QA, R5): Home's restaurant summary: the tables open now (of all), the covers of the day
 * (the guests of the tabs paid today, plus those seated now), what the open tabs hold, and the kitchen's average time today
 * (sent to ready), for the branches the dashboard shows. Posmic's widget read the till's and the reports' routes from the
 * browser; Posify's Home is drawn on the server, so this reads the same tables directly. Nothing new is stored.
 */
export interface RestaurantHomeSummary {
  tables: number;
  occupied: number;
  seated: number;
  covers: number;
  openTabs: number;
  openTotal: number;
  /** Whole minutes; null when no ticket was made ready today. */
  kitchenMinutes: number | null;
}

export async function readRestaurantHomeSummary(branchIds: readonly string[], today: string, timezone: string): Promise<RestaurantHomeSummary> {
  const empty: RestaurantHomeSummary = { tables: 0, occupied: 0, seated: 0, covers: 0, openTabs: 0, openTotal: 0, kitchenMinutes: null };
  if (branchIds.length === 0) return empty;
  const ids = [...branchIds];
  const start = dayStart(today, timezone);
  const end = dayStart(addDays(today, 1), timezone);
  const count = sql<number>`count(*)::int`;
  // One after another: the request's connection runs one statement at a time.
  const [tables] = await db
    .select({ n: count })
    .from(rstTables)
    .innerJoin(rstFloors, eq(rstFloors._id, rstTables.floorId))
    .where(and(eq(rstTables.isActive, true), eq(rstFloors.isActive, true), inArray(rstTables.locationId, ids)));
  const [open] = await db
    .select({
      tabs: count,
      occupied: sql<number>`count(distinct ${rstTabs.tableId})::int`,
      seated: sql<number>`coalesce(sum(${rstTabs.guests}), 0)::int`,
    })
    .from(rstTabs)
    .innerJoin(saleDrafts, eq(saleDrafts._id, rstTabs.draftId))
    .where(and(eq(saleDrafts.status, "open"), inArray(rstTabs.locationId, ids)));
  const [held] = await db
    .select({ total: sql<number>`coalesce(sum(${saleDraftLines.qty} * ${saleDraftLines.unitPrice}), 0)`.mapWith(Number) })
    .from(saleDraftLines)
    .innerJoin(saleDrafts, eq(saleDrafts._id, saleDraftLines.draftId))
    .innerJoin(rstTabs, eq(rstTabs.draftId, saleDrafts._id))
    .where(and(eq(saleDrafts.status, "open"), ne(saleDraftLines.status, "void"), inArray(rstTabs.locationId, ids)));
  const [paid] = await db
    .select({ guests: sql<number>`coalesce(sum(${rstTabs.guests}), 0)::int` })
    .from(rstTabs)
    .innerJoin(sales, eq(sales.draftId, rstTabs.draftId))
    .where(and(inArray(rstTabs.locationId, ids), gte(sales.createdAt, start), lt(sales.createdAt, end)));
  const [kitchen] = await db
    .select({
      made: count,
      minutes: sql<number>`coalesce(sum(greatest(0, extract(epoch from (${rstKitchenTickets.readyAt} - ${rstKitchenTickets.firedAt})) / 60)), 0)`.mapWith(Number),
    })
    .from(rstKitchenTickets)
    .where(and(eq(rstKitchenTickets.kind, "order"), eq(rstKitchenTickets.businessDay, today), isNotNull(rstKitchenTickets.readyAt), inArray(rstKitchenTickets.locationId, ids)));
  const seated = Number(open?.seated ?? 0);
  return {
    tables: Number(tables?.n ?? 0),
    occupied: Number(open?.occupied ?? 0),
    seated,
    covers: Number(paid?.guests ?? 0) + seated,
    openTabs: Number(open?.tabs ?? 0),
    openTotal: Number(held?.total ?? 0),
    kitchenMinutes: Number(kitchen?.made ?? 0) > 0 ? Math.round(Number(kitchen!.minutes) / Number(kitchen!.made)) : null,
  };
}
