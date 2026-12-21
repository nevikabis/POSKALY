import "server-only";

import { sql, type SQL } from "drizzle-orm";
import { addDays, dayStart } from "@/lib/dates/business-time";
import { db } from "@/lib/pg/client";

/**
 * Gym & Club fixes (D17): the figures a gym's Home leads with, for the branch shown (or every branch the person may see): members
 * with an active membership, visits today and who is in now (the main entrance's visits), memberships ending this week (today and
 * the six days after) and active members who owe money. Read only; nothing stored.
 */
export interface GymDayFigures {
  activeMembers: number;
  visitsToday: number;
  inNow: number;
  endingThisWeek: number;
  owing: number;
}

const branchOf = (column: SQL, locationIds: readonly string[] | null): SQL =>
  locationIds === null ? sql`true` : locationIds.length ? sql`${column} in (${sql.join(locationIds.map((id) => sql`${id}`), sql`, `)})` : sql`false`;

export async function gymDayFigures(input: { locationIds: readonly string[] | null; today: string; timezone: string }): Promise<GymDayFigures> {
  const { locationIds, today, timezone } = input;
  const start = dayStart(today, timezone);
  const weekEnd = addDays(today, 6);
  const { rows } = await db.execute<{ active: string; visits: string; inside: string; ending: string; owing: string }>(sql`
    select
      (select count(distinct m.customer_id) from memberships m where m.status = 'active' and ${branchOf(sql`m.location_id`, locationIds)}) as active,
      (select count(*) from gym_visits v where v.facility_id is null and v.checked_in_at >= ${start} and ${branchOf(sql`v.location_id`, locationIds)}) as visits,
      (select count(*) from gym_visits v where v.facility_id is null and v.status = 'open' and v.checked_in_at >= ${start} and ${branchOf(sql`v.location_id`, locationIds)}) as inside,
      (select count(*) from memberships m where m.status = 'active' and m.ends_on >= ${today}::date and m.ends_on <= ${weekEnd}::date and ${branchOf(sql`m.location_id`, locationIds)}) as ending,
      (select count(distinct c.id) from customers c
         join gym_members gm on gm.customer_id = c.id and gm.status = 'active'
         where c.balance_due > 0
           and exists (select 1 from memberships m where m.customer_id = c.id and m.status in ('active', 'paused') and ${branchOf(sql`m.location_id`, locationIds)})) as owing`);
  const row = rows[0];
  return {
    activeMembers: Number(row?.active ?? 0),
    visitsToday: Number(row?.visits ?? 0),
    inNow: Number(row?.inside ?? 0),
    endingThisWeek: Number(row?.ending ?? 0),
    owing: Number(row?.owing ?? 0),
  };
}
