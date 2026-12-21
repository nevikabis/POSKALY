import "server-only";
import { isValidId } from "@/lib/ids";

import { and, asc, desc, eq, or, sql, type SQL } from "drizzle-orm";
import { USER_ACCOUNT_STATUS } from "@/config/app.config";
import { resolvePermissions } from "@/lib/access/permissions";
import { keysBeyond, type StaffActor } from "@/lib/access/staff-rules";
import { staffRowColumns, toTeamUserRow, type StaffAggregateRow, type TeamUserRow } from "@/lib/access/team-users";
import type { MemberStatus } from "@/lib/access/staff-member-status";
import { byBytes, containsText } from "@/lib/access/pg-helpers";
import { userHasPasswordSql } from "@/lib/access/user-records";
import { getDb } from "@/lib/pg/client";
import { userExtraRoles, userLocations, users } from "@/lib/pg/schema";

/**
 * The staff list (ported from main-app's staff-list): one query shared by
 * the staff page, its API and the CSV export, so all three read a query
 * string the same way and a scoped manager sees the same people in each.
 *
 * Scope: an account limited to some branches sees only staff whose branches
 * all lie inside its own; the Owner and anyone working everywhere are above
 * it and do not appear (lib/access/staff-rules.ts `canManageMember`).
 */

export interface StaffListQuery {
  page: number;
  limit: number;
  search?: string;
  status?: MemberStatus;
  roleId?: string;
  locationId?: string;
}

/**
 * A row as the table shows it to this actor. `canChange`: the actor may
 * change the member's access, status and details — not the Owner, not
 * themselves, and only someone whose every key they hold, as
 * `updateStaffMember` and `removeStaffMember` decide (G6). The table offers
 * suspend and remove only then.
 */
export interface StaffListItem extends TeamUserRow {
  canChange: boolean;
}

export function canChangeMember(actor: Pick<StaffActor, "id" | "isOwner" | "permissions">, row: StaffAggregateRow): boolean {
  if (row.isOwner === true || String(row._id) === actor.id) return false;
  // Roles review 20: every key of every role they carry.
  return keysBeyond(actor, resolvePermissions({ isOwner: false, role: row.role ?? null, extraRoles: row.extraRoles ?? [] })).length === 0;
}

export interface StaffListResult {
  items: StaffListItem[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  /** Per status tab, under the same search and filters. */
  counts: Record<MemberStatus | "all", number>;
}

/** The condition a scoped actor's list is limited to (none for the Owner or anyone at every branch). */
export function staffScopeMatch(actor: Pick<StaffActor, "isOwner" | "scope">): SQL | undefined {
  if (actor.isOwner || actor.scope.locationIds === null) return undefined;
  const mine = actor.scope.locationIds.filter((id) => isValidId(id));
  // Working somewhere, and nowhere outside the actor's branches.
  return and(
    eq(users.isOwner, false),
    sql`exists (select 1 from ${userLocations} where ${userLocations.userId} = ${users.id})`,
    mine.length > 0
      ? sql`not exists (select 1 from ${userLocations} where ${userLocations.userId} = ${users.id} and ${userLocations.locationId} <> all(${sql.param(mine)}::text[]))`
      : sql`not exists (select 1 from ${userLocations} where ${userLocations.userId} = ${users.id})`,
  );
}

function statusMatch(status: MemberStatus | undefined): SQL | undefined {
  switch (status) {
    case "suspended":
      return eq(users.status, USER_ACCOUNT_STATUS.SUSPENDED);
    case "invited":
      return and(sql`${users.status} <> ${USER_ACCOUNT_STATUS.SUSPENDED}`, sql`not ${userHasPasswordSql()}`);
    case "active":
      return and(sql`${users.status} <> ${USER_ACCOUNT_STATUS.SUSPENDED}`, userHasPasswordSql());
    default:
      return undefined;
  }
}

/** `count(*) filter (where …)`: the rows matching `condition`, or all of them. */
const countWhere = (condition: SQL | undefined) =>
  condition ? sql<number>`(count(*) filter (where ${condition}))::int` : sql<number>`count(*)::int`;

export async function listStaff(actor: StaffActor, query: StaffListQuery): Promise<StaffListResult> {
  const base: Array<SQL | undefined> = [staffScopeMatch(actor)];
  if (query.search) {
    base.push(or(containsText(users.name, query.search), containsText(users.email, query.search), containsText(users.jobTitle, query.search)));
  }
  if (query.roleId && isValidId(query.roleId)) {
    // Roles review 20: the role as their main role or as an extra one.
    base.push(
      or(
        eq(users.roleId, query.roleId),
        sql`exists (select 1 from ${userExtraRoles} where ${userExtraRoles.userId} = ${users.id} and ${userExtraRoles.roleId} = ${query.roleId})`,
      ),
    );
  }
  if (query.locationId && isValidId(query.locationId)) {
    // A member working everywhere works at this branch too.
    base.push(
      or(
        sql`exists (select 1 from ${userLocations} where ${userLocations.userId} = ${users.id} and ${userLocations.locationId} = ${query.locationId})`,
        sql`not exists (select 1 from ${userLocations} where ${userLocations.userId} = ${users.id})`,
        eq(users.isOwner, true),
      ),
    );
  }

  const page = Math.max(1, query.page);
  const limit = Math.min(100, Math.max(1, query.limit));
  const where = and(...base);
  const [rows, [counts]] = await Promise.all([
    getDb()
      .select(staffRowColumns())
      .from(users)
      .where(and(where, statusMatch(query.status)))
      .orderBy(desc(users.isOwner), asc(byBytes(users.name)), asc(users.id))
      .offset((page - 1) * limit)
      .limit(limit),
    getDb()
      .select({
        total: countWhere(statusMatch(query.status)),
        all: countWhere(undefined),
        active: countWhere(statusMatch("active")),
        invited: countWhere(statusMatch("invited")),
        suspended: countWhere(statusMatch("suspended")),
      })
      .from(users)
      .where(where),
  ]);
  const total = counts?.total ?? 0;
  return {
    items: rows.map((row) => ({ ...toTeamUserRow(row), canChange: canChangeMember(actor, row) })),
    total,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil(total / limit)),
    counts: {
      all: counts?.all ?? 0,
      active: counts?.active ?? 0,
      invited: counts?.invited ?? 0,
      suspended: counts?.suspended ?? 0,
    },
  };
}
