import "server-only";

import { and, eq, sql } from "drizzle-orm";
import { AuthorizationError, ValidationError } from "@/lib/api/errors";
import { canAccessLocation } from "@/lib/access/scope";
import { db } from "@/lib/pg/client";
import { saleDraftLines, saleDrafts } from "@/lib/pg/schema";
import { normalizeRestaurantSettings } from "@/lib/settings/sections/restaurant";
import { getSettingsLean } from "@/lib/settings/settings-store";
import type { TabActor } from "./restaurant-actor";
import { kitchenRouterAt } from "./stations";
import { sentItemsOf } from "./tab-lines";
import { TAB_SOURCE, isId, readTabs, scopeOfActor } from "./tab-store";

/**
 * The courses a tab holds back (Posmic CG-47, D-500), as the kitchen display shows them greyed under the tab's tickets
 * until they are fired ("call away"). A tab's line carries its course (`extensions.course`); a send that holds the later
 * courses marks their items held (tab-lines.ts `sendTab` with `holdLaterCourses`), and "fire course N" sends them by
 * course, as a ticket of their own under the branch's next number. Nothing here is written: the held items are read from
 * the open tabs and routed to their stations by the one routing rule.
 */

export interface HeldCourseItem {
  name: string;
  qty: number;
  modifiers: string[];
  note: string | null;
  seat: number | null;
}

export interface HeldCourseView {
  tabId: string;
  label: string;
  stationId: string;
  course: number;
  /** The business's name for it (Settings → Restaurant), a built-in key (`starter`, `main`, `dessert`) or its own word. */
  courseName: string | null;
  items: HeldCourseItem[];
}

/** The open tabs' courses held back at a branch, by tab, station and course (one station's alone when named). */
export async function heldCoursesAt(actor: Pick<TabActor, "operator">, query: { locationId: string; stationId?: string | null }): Promise<HeldCourseView[]> {
  const locationId = String(query.locationId ?? "").trim().toLowerCase();
  if (!isId(locationId)) throw new ValidationError({ locationId: ["Choose the branch"] });
  if (!canAccessLocation(scopeOfActor(actor), locationId)) throw new AuthorizationError("You do not work at this branch");
  const stationId = query.stationId ? String(query.stationId).trim().toLowerCase() : null;
  const rows = await db
    .selectDistinct({ id: saleDrafts._id })
    .from(saleDraftLines)
    .innerJoin(saleDrafts, eq(saleDrafts._id, saleDraftLines.draftId))
    .where(
      and(
        eq(saleDrafts.locationId, locationId),
        eq(saleDrafts.source, TAB_SOURCE),
        eq(saleDrafts.status, "open"),
        eq(saleDraftLines.status, "open"),
        sql`${saleDraftLines.extensions} ->> 'held' = 'true'`,
        sql`${saleDraftLines.extensions} ? 'course'`,
      ),
    );
  if (rows.length === 0) return [];
  const tabs = [...(await readTabs(rows.map((row) => row.id))).values()];
  const held = tabs.flatMap((tab) => tab.lines.filter((line) => line.status === "open" && line.held && line.course !== null).map((line) => ({ tab, line })));
  const items = held.flatMap(({ tab, line }) => sentItemsOf(line).map((item) => ({ tab, course: line.course!, item })));
  const router = await kitchenRouterAt(locationId, items.map(({ item }) => item.productId));
  const courses = normalizeRestaurantSettings(((await getSettingsLean()) as { restaurant?: unknown }).restaurant).courses;
  const groups = new Map<string, HeldCourseView>();
  for (const { tab, course, item } of items) {
    for (const station of router.stationsOf(item.productId)) {
      if (stationId && station.id !== stationId) continue;
      const key = `${tab.id}:${station.id}:${course}`;
      const group = groups.get(key) ?? { tabId: tab.id, label: tab.label, stationId: station.id, course, courseName: courses[course - 1] ?? null, items: [] };
      group.items.push({ name: item.name, qty: item.qty, modifiers: [...item.modifiers], note: item.note ?? null, seat: item.seat ?? null });
      groups.set(key, group);
    }
  }
  return [...groups.values()].sort((a, b) => a.label.localeCompare(b.label) || a.tabId.localeCompare(b.tabId) || a.course - b.course || a.stationId.localeCompare(b.stationId));
}
