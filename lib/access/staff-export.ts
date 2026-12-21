import "server-only";

import type { StaffActor } from "@/lib/access/staff-rules";
import { listStaff, type StaffListQuery } from "@/lib/access/staff-list";
import { resolveMemberStatus } from "@/lib/access/staff-member-status";
import type { TeamUserRow } from "@/lib/access/team-users";
import { zoneForBranches } from "@/lib/auth/access-gates";
import { signInTimeZone } from "@/lib/auth/access-gates-server";
import { businessDay, businessMinuteOfDay } from "@/lib/dates/business-time";
import { getDb } from "@/lib/pg/client";
import { locations, registers } from "@/lib/pg/schema";

/**
 * The staff list as a CSV file (ported from main-app's staff-export): the
 * table's current view — its search, status tab, role and branch — but not
 * its current page. The rows come from `listStaff`, so a scoped manager's
 * file holds exactly the people their screen does.
 */

/** A team is dozens of people; this only keeps one request from reading a collection. */
const MAX_EXPORT_ROWS = 5000;

const STATUS_LABELS = { active: "Active", invited: "Invited", suspended: "Suspended" } as const;

/** One CSV field: quoted when it holds a comma, quote or line break; formula-leading text neutralised. */
export function csvField(value: unknown): string {
  let text = value === null || value === undefined ? "" : String(value);
  // A cell starting with = + - @ runs as a formula in a spreadsheet.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function csvLine(values: readonly unknown[]): string {
  return values.map(csvField).join(",");
}

/** Roles review 14: "2026-11-18 18:00" on the business's clock; "" for no end date. */
export function accessEndCell(iso: string | null | undefined, timeZone: string): string {
  if (!iso) return "";
  const instant = new Date(iso);
  if (Number.isNaN(instant.getTime())) return "";
  const minute = businessMinuteOfDay(instant, timeZone);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${businessDay(instant, timeZone)} ${pad(Math.floor(minute / 60))}:${pad(minute % 60)}`;
}

/**
 * The file's lines, header first. Branches and registers by name ("All" for
 * a member who works everywhere), so the file reads without the app. The
 * access end date is on each member's clock: their branch's zone, or the
 * business's (`timeZone`, UTC when not given).
 */
export function staffCsvLines(
  items: readonly TeamUserRow[],
  names: { branches: ReadonlyMap<string, string>; registers: ReadonlyMap<string, string>; branchZones?: ReadonlyMap<string, string> },
  timeZone = "UTC",
): string[] {
  const zoneOf = (item: TeamUserRow) =>
    zoneForBranches(item.locationIds.map((id) => names.branchZones?.get(id)), timeZone);
  const list = (ids: readonly string[], byId: ReadonlyMap<string, string>) =>
    ids.length === 0 ? "All" : ids.map((id) => byId.get(id) ?? id).join("; ");
  return [
    csvLine([
      "Name",
      "Email",
      "Role",
      "Extra roles",
      "Job title",
      "Mobile number",
      "Commission %",
      "Status",
      "Branches",
      "Registers",
      "Two-factor",
      "Register PIN",
      "Access ends",
      "Joined",
    ]),
    ...items.map((item) =>
      csvLine([
        item.name,
        item.email,
        item.isOwner ? "Owner" : (item.role?.name ?? ""),
        // Roles review 20: the roles carried beside the main one.
        item.isOwner ? "" : (item.extraRoles ?? []).map((role) => role.name).join("; "),
        item.jobTitle,
        // Staff review T11: the number texts go to, and today's commission rate ("" for none).
        item.phone,
        item.commissionRate ?? "",
        STATUS_LABELS[resolveMemberStatus(item)],
        item.isOwner ? "All" : list(item.locationIds, names.branches),
        item.isOwner ? "All" : list(item.registerIds, names.registers),
        // Roles review 13: "Needed" when their role requires it and it is not set up.
        item.twoFactorEnabled ? "On" : item.needsTwoFactor ? "Needed" : "Off",
        item.hasPin ? "Set" : "Not set",
        accessEndCell(item.accessEndsAt, zoneOf(item)),
        item.createdAt.slice(0, 10),
      ]),
    ),
  ];
}

/** The download for a list query, with how many rows it holds (for the activity log). */
export async function buildStaffExport(
  actor: StaffActor,
  query: Omit<StaffListQuery, "page" | "limit">,
  now = new Date(),
): Promise<{ rowCount: number; filename: string; body: string }> {
  const { items } = await listStaff(actor, { ...query, page: 1, limit: MAX_EXPORT_ROWS });
  const [branches, tills, timeZone] = await Promise.all([
    getDb().select({ _id: locations._id, name: locations.name, timezone: locations.timezone }).from(locations),
    getDb().select({ _id: registers._id, name: registers.name }).from(registers),
    signInTimeZone(),
  ]);
  const lines = staffCsvLines(
    items,
    {
      branches: new Map(branches.map((row) => [row._id, row.name])),
      registers: new Map(tills.map((row) => [row._id, row.name])),
      branchZones: new Map(branches.filter((row) => row.timezone).map((row) => [row._id, row.timezone!])),
    },
    timeZone,
  );
  return {
    rowCount: items.length,
    filename: `staff-${now.toISOString().slice(0, 10)}.csv`,
    // A byte-order mark, so a spreadsheet opens non-Latin names correctly.
    body: `﻿${lines.join("\r\n")}\r\n`,
  };
}
