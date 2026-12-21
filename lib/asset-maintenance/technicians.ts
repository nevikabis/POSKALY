import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { users as staff, userLocations as staffLocations } from "@/lib/pg/schema";
import { isValidId } from "../ids";
import type { MaintenanceActor } from "./maintenance-store";

/**
 * BT Wave 2 Lane H3 (D-785): the staff picker for a ticket's technician. The API takes `technicianId` (a member of staff,
 * checked by maintenance-tickets.ts) or `technicianName` (someone from outside); the screens offer this list. Active staff who
 * work at the branch (or everywhere: no branches named), in name order; a member limited to some branches sees the staff of
 * those branches. Names and ids only.
 */

export interface TechnicianChoice {
  id: string;
  name: string;
}

export async function technicianChoices(query: { locationId?: string | null } = {}, viewer: { scope: MaintenanceActor["scope"] }): Promise<TechnicianChoice[]> {
  const people = await db.select({ id: staff.id, name: staff.name }).from(staff).where(eq(staff.status, "active")).orderBy(asc(staff.name)).limit(1000);
  if (!people.length) return [];
  const branchRows = await db
    .select({ userId: staffLocations.userId, locationId: staffLocations.locationId })
    .from(staffLocations)
    .where(and(inArray(staffLocations.userId, people.map((person) => person.id))));
  const branchesOf = new Map<string, string[]>();
  for (const row of branchRows) branchesOf.set(String(row.userId), [...(branchesOf.get(String(row.userId)) ?? []), String(row.locationId)]);
  const wanted = query.locationId && isValidId(query.locationId) ? query.locationId.toLowerCase() : null;
  const visible = viewer.scope.locationIds;
  return people
    .filter((person) => {
      const branches = branchesOf.get(String(person.id)) ?? [];
      if (branches.length === 0) return true;
      if (wanted && !branches.includes(wanted)) return false;
      return visible === null || branches.some((branch) => visible.includes(branch));
    })
    .map((person) => ({ id: String(person.id), name: person.name }));
}
