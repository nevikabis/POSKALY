import { and, asc, eq, exists, inArray, or, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { employeeLocations, employees, staffServiceLevels, staffSkills } from "@/lib/pg/schema";
import { APPOINTMENTS_FEATURE } from "@/lib/appointments/appointment-actor";
import { hasFeature } from "@/lib/business-type";

/**
 * Who can be named as a service line's "Stylist" at a till: the branch's bookable staff (Appointments →
 * Staff: bookable, active, at the branch as HR says it), with the services each does, so the picker lists the people who
 * do the line's service first. Carried in the register's snapshot, so an offline till names one too. Empty when the
 * appointments module is off: every other business type's till shows no picker.
 */

export interface TillStylist {
  employeeId: string;
  name: string;
  /** The services (products) they do; empty: none named. */
  productIds: string[];
}

export async function tillStylists(locationId: string): Promise<TillStylist[]> {
  if (!(await hasFeature(APPOINTMENTS_FEATURE))) return [];
  const db = getDb();
  const rows = await db
    .select({ id: employees._id, name: employees.name })
    .from(staffServiceLevels)
    .innerJoin(employees, eq(employees._id, staffServiceLevels.employeeId))
    .where(
      and(
        eq(staffServiceLevels.isBookable, true),
        eq(employees.status, "active"),
        or(
          eq(employees.homeLocationId, locationId),
          exists(db.select({ one: sql`1` }).from(employeeLocations).where(and(eq(employeeLocations.employeeId, employees._id), eq(employeeLocations.locationId, locationId)))),
        ),
      ),
    )
    .orderBy(asc(employees.name));
  if (rows.length === 0) return [];
  const skills = await db
    .select({ employeeId: staffSkills.employeeId, productId: staffSkills.productId })
    .from(staffSkills)
    .where(and(inArray(staffSkills.employeeId, rows.map((row) => row.id)), eq(staffSkills.kind, "service")));
  return rows.map((row) => ({
    employeeId: row.id,
    name: row.name,
    productIds: skills.filter((skill) => skill.employeeId === row.id && skill.productId).map((skill) => skill.productId!),
  }));
}

