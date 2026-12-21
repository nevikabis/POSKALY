import "server-only";

import { and, asc, eq, or, sql } from "drizzle-orm";
import { USER_ACCOUNT_STATUS } from "@/config/app.config";
import { ValidationError } from "@/lib/api/errors";
import { byBytes } from "@/lib/access/pg-helpers";
import { canAccessLocation, scopeOf } from "@/lib/access/scope";
import { userLocationIdsSql, userRegisterIdsSql } from "@/lib/access/user-records";
import { isValidId } from "@/lib/ids";
import { db } from "@/lib/pg/client";
import { userLocations, users } from "@/lib/pg/schema";
import type { SalespersonMode } from "@/lib/settings/sections/pos";

/**
 * G12: the salesperson named on a sale — the one who sold on the floor, not
 * always the cashier who rang it up. Anyone on the team who is active and
 * works at the sale's branch may be named (a salesperson needs no till
 * rights). Settings → POS decides whether one is asked for.
 */

export interface SalespersonOption {
  id: string;
  name: string;
}

type UserRow = { id: string; name: string | null; email: string | null; isOwner: boolean; status: string; locationIds: string[]; registerIds: string[] };

const USER_COLUMNS = {
  id: users.id,
  name: users.name,
  email: users.email,
  isOwner: users.isOwner,
  status: users.status,
  locationIds: userLocationIdsSql(),
  registerIds: userRegisterIdsSql(),
};

function worksAt(user: UserRow, locationId: string): boolean {
  const scope = scopeOf({ isOwner: user.isOwner === true, locationIds: (user.locationIds ?? []).map(String), registerIds: (user.registerIds ?? []).map(String) });
  return canAccessLocation(scope, locationId);
}

/** The active team at a branch, by name: the picker's choices. */
export async function listSalespeople(locationId: string): Promise<SalespersonOption[]> {
  if (!isValidId(locationId)) return [];
  const branch = locationId.toLowerCase();
  // The Owner, someone at every branch (no branch rows), or someone at this one.
  const rows = await db
    .select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .where(
      and(
        eq(users.status, USER_ACCOUNT_STATUS.ACTIVE),
        or(
          eq(users.isOwner, true),
          sql`not exists (select 1 from ${userLocations} where ${userLocations.userId} = ${users.id})`,
          sql`exists (select 1 from ${userLocations} where ${userLocations.userId} = ${users.id} and ${userLocations.locationId} = ${branch})`,
        ),
      ),
    )
    .orderBy(asc(byBytes(users.name)))
    .limit(500);
  return rows.map((row) => ({ id: row.id, name: row.name || row.email || "" }));
}

/**
 * The salesperson a sale is saved with. Off: none, whatever was sent.
 * Required: one must be named — except on an offline replay, which is never
 * refused for it (the till checked when it took the money). A named person
 * who is gone, suspended or not at this branch is refused online and dropped
 * on a replay.
 */
export async function resolveSalesperson(
  salespersonId: string | null | undefined,
  options: { mode: SalespersonMode; locationId: string; offlineReplay: boolean },
): Promise<string | null> {
  if (options.mode === "off") return null;
  const id = String(salespersonId ?? "").trim();
  if (!id) {
    if (options.mode === "required" && !options.offlineReplay) throw new ValidationError("Choose the salesperson for this sale");
    return null;
  }
  const [user] = isValidId(id)
    ? await db.select(USER_COLUMNS).from(users).where(eq(users.id, id.toLowerCase())).limit(1)
    : [];
  const usable = user && user.status !== USER_ACCOUNT_STATUS.SUSPENDED && worksAt(user, options.locationId);
  if (!usable) {
    if (options.offlineReplay) return null;
    throw new ValidationError("This salesperson does not work at this branch");
  }
  return user.id;
}
