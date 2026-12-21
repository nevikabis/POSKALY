import "server-only";

import { and, asc, eq, gte, inArray, isNull, lte, or } from "drizzle-orm";
import { ApiError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { assertLocationAccess } from "@/lib/access/scope";
import { audit, auditCreate, auditDelete, auditUpdate } from "@/lib/audit";
import { parseCsv } from "@/lib/catalog/csv";
import { isDay } from "@/lib/dates/business-time";
import { addMonthsToDay } from "@/lib/hr/leave-rules";
import type { HolidayInput } from "@/lib/hr/leave-schemas";
import { assertWholeBusiness, type LeaveActor } from "@/lib/hr/leave-types";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { hrHolidays, locations } from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import type { AccountingViewer } from "@/lib/accounting/accounting-actor";

/**
 * HR → Leave → Holidays (docs/HRM_PLAN.md P22, §4.6): the business keeps its
 * own list, with no country's calendar built in. A holiday is for every
 * branch (no branch) or one, paid or not, and at most one a day per branch.
 * "Copy from last year" moves last year's days one year on and shows them to
 * be checked first, since Eid and Diwali move and Christmas does not; a CSV
 * file (day, name, branch code, paid) brings a list in.
 *
 * Leave counting and the roster read `holidayDaysFor`: a person's holidays
 * are their home branch's and every branch's.
 */

export interface HolidayView {
  id: string;
  day: string;
  name: string;
  /** Null: every branch. */
  locationId: string | null;
  locationName: string | null;
  paid: boolean;
}

const VIEW = {
  id: hrHolidays._id,
  day: hrHolidays.day,
  name: hrHolidays.name,
  locationId: hrHolidays.locationId,
  locationName: locations.name,
  paid: hrHolidays.paid,
};

/** A holiday the viewer may see: every branch's, and their own branches'. */
function inViewerScope(viewer: Pick<AccountingViewer, "scope">) {
  const ids = viewer.scope.locationIds;
  return ids === null ? undefined : or(isNull(hrHolidays.locationId), inArray(hrHolidays.locationId, [...ids]));
}

/** The holidays of a year (or every year), in date order, kept to what the viewer may see. */
export async function listHolidays(query: { year?: number; location?: string }, viewer: Pick<AccountingViewer, "scope">): Promise<HolidayView[]> {
  return getDb()
    .select(VIEW)
    .from(hrHolidays)
    .leftJoin(locations, eq(locations._id, hrHolidays.locationId))
    .where(
      and(
        inViewerScope(viewer),
        query.year ? and(gte(hrHolidays.day, `${query.year}-01-01`), lte(hrHolidays.day, `${query.year}-12-31`)) : undefined,
        query.location ? or(isNull(hrHolidays.locationId), eq(hrHolidays.locationId, query.location)) : undefined,
      ),
    )
    .orderBy(asc(hrHolidays.day), asc(locations.name));
}

/**
 * The holidays that count for someone whose home is `homeLocationId`, from
 * `from` to `to`: their branch's and every branch's.
 */
export async function holidayDaysFor(executor: Executor, homeLocationId: string, from: string, to: string): Promise<Set<string>> {
  const rows = await executor
    .select({ day: hrHolidays.day })
    .from(hrHolidays)
    .where(and(gte(hrHolidays.day, from), lte(hrHolidays.day, to), or(isNull(hrHolidays.locationId), eq(hrHolidays.locationId, homeLocationId))));
  return new Set(rows.map((row) => row.day));
}

/** Every holiday from `from` to `to`, at any branch (no branch: every branch). */
export async function holidaysBetween(executor: Executor, from: string, to: string): Promise<{ day: string; name: string; locationId: string | null; paid: boolean }[]> {
  return executor
    .select({ day: hrHolidays.day, name: hrHolidays.name, locationId: hrHolidays.locationId, paid: hrHolidays.paid })
    .from(hrHolidays)
    .where(and(gte(hrHolidays.day, from), lte(hrHolidays.day, to)))
    .orderBy(asc(hrHolidays.day));
}

/** Refuses a holiday the actor may not set: every branch's needs every branch, a branch's needs that branch. */
function assertMaySet(actor: LeaveActor, locationId: string | null): void {
  if (locationId === null) assertWholeBusiness(actor);
  else assertLocationAccess(actor.scope, locationId);
}

async function assertBranch(locationId: string | null): Promise<void> {
  if (locationId === null) return;
  const [row] = await getDb().select({ _id: locations._id }).from(locations).where(eq(locations._id, locationId)).limit(1);
  if (!row) throw new ValidationError({ locationId: ["Unknown branch"] });
}

const DUPLICATE = () => new ApiError("There is already a holiday on that day for that branch", 409, "HOLIDAY_TAKEN");

function isDuplicate(error: unknown): boolean {
  return (error as { code?: string; cause?: { code?: string } })?.code === "23505" || (error as { cause?: { code?: string } })?.cause?.code === "23505";
}

async function getHoliday(id: string): Promise<HolidayView> {
  if (!isValidId(id)) throw new NotFoundError("Holiday");
  const [row] = await getDb().select(VIEW).from(hrHolidays).leftJoin(locations, eq(locations._id, hrHolidays.locationId)).where(eq(hrHolidays._id, id)).limit(1);
  if (!row) throw new NotFoundError("Holiday");
  return row;
}

export async function createHoliday(input: HolidayInput, actor: LeaveActor): Promise<HolidayView> {
  assertMaySet(actor, input.locationId);
  await assertBranch(input.locationId);
  let id: string;
  try {
    [{ id }] = await getDb().insert(hrHolidays).values(input).returning({ id: hrHolidays._id }) as [{ id: string }];
  } catch (error) {
    if (isDuplicate(error)) throw DUPLICATE();
    throw error;
  }
  const created = await getHoliday(id);
  await auditCreate(actor.audit, "holiday", id, { ...created }, `${created.day} ${created.name}`);
  return created;
}

export async function updateHoliday(id: string, patch: Partial<HolidayInput>, actor: LeaveActor): Promise<HolidayView> {
  const before = await getHoliday(id);
  assertMaySet(actor, before.locationId);
  if (patch.locationId !== undefined) {
    assertMaySet(actor, patch.locationId);
    await assertBranch(patch.locationId);
  }
  try {
    await getDb().update(hrHolidays).set(patch).where(eq(hrHolidays._id, id));
  } catch (error) {
    if (isDuplicate(error)) throw DUPLICATE();
    throw error;
  }
  const after = await getHoliday(id);
  await auditUpdate(actor.audit, "holiday", id, { ...before }, { ...after }, `${after.day} ${after.name}`);
  return after;
}

export async function deleteHoliday(id: string, actor: LeaveActor): Promise<void> {
  const before = await getHoliday(id);
  assertMaySet(actor, before.locationId);
  await getDb().delete(hrHolidays).where(eq(hrHolidays._id, id));
  await auditDelete(actor.audit, "holiday", id, { ...before }, `${before.day} ${before.name}`);
}

/** A holiday proposed by a copy or read from a file, with why it cannot be added when it cannot. */
export interface HolidayImportRow extends HolidayInput {
  /** The file's row number; none for a copy. */
  row?: number;
  locationName: string | null;
  problem?: "badDay" | "noName" | "unknownBranch" | "notAllowed" | "exists" | "repeated";
}

/** One year on, the same month and day; 29 February becomes the 28th. */
function nextYearSameDay(day: string): string {
  return addMonthsToDay(day, 12);
}

/**
 * Last year's holidays moved one year on, for someone to check before they
 * are added (P22): those the viewer may set, with any that already exist marked.
 */
export async function holidayCopyProposal(year: number, viewer: Pick<LeaveActor, "scope">): Promise<HolidayImportRow[]> {
  const last = await listHolidays({ year: year - 1 }, viewer);
  const rows: HolidayImportRow[] = last.map((holiday) => ({
    day: nextYearSameDay(holiday.day),
    name: holiday.name,
    locationId: holiday.locationId,
    locationName: holiday.locationName,
    paid: holiday.paid,
  }));
  return markProblems(rows, viewer);
}

const NO = new Set(["no", "n", "false", "0", "unpaid"]);

/** A header cell as a field: "Branch code", "branch_code" and "branch" all name the branch. */
function fieldOf(header: string): "day" | "name" | "branch" | "paid" | null {
  const key = header.trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (key === "day" || key === "date") return "day";
  if (key === "name" || key === "holiday") return "name";
  if (key === "branchcode" || key === "branch" || key === "location" || key === "locationcode") return "branch";
  if (key === "paid") return "paid";
  return null;
}

/** The rows of a holiday CSV file (P22: day, name, branch code, paid), each with its problem if it has one. */
async function rowsFromCsv(text: string, actor: Pick<LeaveActor, "scope">): Promise<HolidayImportRow[]> {
  const parsed = parseCsv(text);
  const fields = new Map(parsed.headers.map((header) => [header, fieldOf(header)]));
  if (![...fields.values()].includes("day") || ![...fields.values()].includes("name")) {
    throw new ValidationError("The file needs a day column and a name column");
  }
  const branches = await getDb().select({ _id: locations._id, name: locations.name, code: locations.code }).from(locations);
  const byCode = new Map<string, { _id: string; name: string }>();
  for (const branch of branches) {
    if (branch.code) byCode.set(branch.code.trim().toLowerCase(), branch);
  }
  for (const branch of branches) if (!byCode.has(branch.name.trim().toLowerCase())) byCode.set(branch.name.trim().toLowerCase(), branch);

  const rows: HolidayImportRow[] = parsed.records.map((record) => {
    const value = (field: "day" | "name" | "branch" | "paid") => {
      for (const [header, name] of fields) if (name === field) return (record.values[header] ?? "").trim();
      return "";
    };
    const day = value("day");
    const name = value("name").slice(0, 80);
    const branchText = value("branch");
    const paidText = value("paid").toLowerCase();
    const branch = branchText ? byCode.get(branchText.toLowerCase()) : undefined;
    const row: HolidayImportRow = {
      row: record.row,
      day,
      name,
      locationId: branch?._id ?? null,
      locationName: branch?.name ?? (branchText || null),
      // Paid unless the file says otherwise.
      paid: !NO.has(paidText),
    };
    if (!isDay(day)) row.problem = "badDay";
    else if (!name) row.problem = "noName";
    else if (branchText && !branch) row.problem = "unknownBranch";
    return row;
  });
  return markProblems(rows, actor);
}

/** Marks the rows the actor may not set, those that already exist, and a day and branch given twice. */
async function markProblems(rows: HolidayImportRow[], actor: Pick<LeaveActor, "scope">): Promise<HolidayImportRow[]> {
  const days = rows.filter((row) => !row.problem).map((row) => row.day);
  const existing = days.length
    ? await getDb().select({ day: hrHolidays.day, locationId: hrHolidays.locationId }).from(hrHolidays).where(inArray(hrHolidays.day, [...new Set(days)]))
    : [];
  const taken = new Set(existing.map((row) => `${row.day}|${row.locationId ?? ""}`));
  const seen = new Set<string>();
  for (const row of rows) {
    if (row.problem) continue;
    const key = `${row.day}|${row.locationId ?? ""}`;
    const allowed = row.locationId === null ? actor.scope.locationIds === null : actor.scope.locationIds === null || actor.scope.locationIds.includes(row.locationId);
    if (!allowed) row.problem = "notAllowed";
    else if (taken.has(key)) row.problem = "exists";
    else if (seen.has(key)) row.problem = "repeated";
    seen.add(key);
  }
  return rows;
}

export interface HolidayImportResult {
  rows: HolidayImportRow[];
  /** How many were added; 0 on a dry run. */
  added: number;
  /** How many could be added (a dry run) or were (a real one). */
  ready: number;
}

/**
 * Adds holidays from a CSV file or from the rows a copy proposed. A dry run
 * only reads and marks them; a real one adds every row without a problem, in
 * one transaction, and logs one activity entry for the lot.
 */
export async function importHolidays(input: { csv?: string; rows?: HolidayInput[]; dryRun?: boolean }, actor: LeaveActor): Promise<HolidayImportResult> {
  let rows: HolidayImportRow[];
  if (input.csv !== undefined) rows = await rowsFromCsv(input.csv, actor);
  else if (input.rows) {
    const names = new Map(
      (await getDb().select({ _id: locations._id, name: locations.name }).from(locations)).map((row) => [row._id, row.name]),
    );
    rows = await markProblems(
      input.rows.map((row) => ({
        ...row,
        locationName: row.locationId ? (names.get(row.locationId) ?? null) : null,
        ...(row.locationId && !names.has(row.locationId) ? { problem: "unknownBranch" as const } : {}),
      })),
      actor,
    );
  } else throw new ValidationError("Send a CSV file or the rows to add");

  const good = rows.filter((row) => !row.problem);
  if (input.dryRun || good.length === 0) return { rows, added: 0, ready: good.length };

  const added = await withTransaction("hr.holidays.import", async (tx) => {
    const inserted = await tx
      .insert(hrHolidays)
      .values(good.map((row) => ({ day: row.day, name: row.name, locationId: row.locationId, paid: row.paid })))
      .onConflictDoNothing()
      .returning({ _id: hrHolidays._id });
    return inserted.length;
  });
  await audit(actor.audit, {
    action: "CREATE",
    resource: "holiday",
    resourceName: `${added} holidays`,
    changes: { after: { count: added, days: good.map((row) => row.day).slice(0, 50) }, summary: `Added ${added} holidays` },
  });
  return { rows, added, ready: added };
}
