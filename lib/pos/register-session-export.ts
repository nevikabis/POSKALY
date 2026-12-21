import "server-only";

import { and, desc, inArray, sql, type SQL } from "drizzle-orm";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { csvLine } from "@/lib/catalog/csv";
import { businessDay, businessMinuteOfDay } from "@/lib/dates/business-time";
import { quantizeToCurrency } from "@/lib/intl/money";
import { db } from "@/lib/pg/client";
import { locations, registers, registerSessionClosings, registerSessions, users } from "@/lib/pg/schema";
import { registerSessionListFilter, registerSessionTotals, type DrawerReader } from "@/lib/pos/register-session";
import { registerSessionsOf, type CashCountLineRecord, type RegisterSessionRecord } from "@/lib/pos/register-session-record";

/** How many drawers are read together. */
const BATCH = 1_000;

/** The register sessions file: one row per drawer, for the list's filters inside the viewer's branches. */

export const REGISTER_SESSION_EXPORT_MAX_ROWS = 100_000;

/** The list's filters without paging: the file holds every match, not one page. */
export type RegisterSessionExportQuery = Parameters<typeof registerSessionListFilter>[0];

export const REGISTER_SESSION_EXPORT_HEADERS = [
  "Session",
  "Register",
  "Register Code",
  "Branch",
  "Status",
  "Currency",
  "Opened",
  "Opened By",
  "Opening Float",
  "Closed",
  "Closed By",
  "Sales",
  "Gross Sales",
  "Refunds",
  "Cash In",
  "Cash Out",
  "Expected Cash",
  "Counted Cash",
  "Over / Short",
  "Closing Note",
  // Shift R2: the drawer counted note by note, last so the columns before keep their places.
  "Opening Count",
  "Closing Count",
  // Shift R3: the float against what the last shift left, why, and where the closing cash went.
  "Opening Difference",
  "Opening Note",
  "Left in Drawer",
  "Dropped",
  // Shift R4: who approved a count off past the limit, or that it still waits for approval.
  "Approved By",
] as const;

type Doc = Pick<
  RegisterSessionRecord,
  | "_id"
  | "number"
  | "registerId"
  | "locationId"
  | "currency"
  | "status"
  | "openedBy"
  | "openedAt"
  | "openingFloat"
  | "openingCount"
  | "openingExpected"
  | "openingNote"
  | "closedBy"
  | "closedAt"
  | "closing"
>;

/** Shift R2: "500x2; 100x3", largest note first; empty when the drawer was not counted note by note. */
export function countCell(lines: CashCountLineRecord[] | undefined): string {
  return (lines ?? []).map((line) => `${line.value}x${line.qty}`).join("; ");
}

interface Names {
  users: Map<string, string>;
  registers: Map<string, { name: string; code: string }>;
  locations: Map<string, string>;
}

const pad = (value: number) => String(value).padStart(2, "0");

/** "2026-10-12 09:30" on the business's clock: a shift is told apart by its hours, not its day. */
function stamp(date: Date | undefined, timezone: string): string {
  if (!date) return "";
  const when = new Date(date);
  const minutes = businessMinuteOfDay(when, timezone);
  return `${businessDay(when, timezone)} ${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

/** What an open drawer holds so far (the X report); a closed one's figures were written down at closing. */
type Figures = Pick<NonNullable<RegisterSessionRecord["closing"]>, "salesCount" | "grossSales" | "refunds" | "cashIn" | "cashOut"> & { expectedCash: number };

export function registerSessionExportRow(session: Doc, names: Names, timezone: string, live?: Figures): Array<string | number> {
  const register = names.registers.get(String(session.registerId));
  const closing = session.closing;
  const figures: Figures | undefined = closing
    ? { salesCount: closing.salesCount, grossSales: closing.grossSales, refunds: closing.refunds, cashIn: closing.cashIn, cashOut: closing.cashOut, expectedCash: closing.expected.cash }
    : live;
  return [
    session.number,
    register?.name ?? "",
    register?.code ?? "",
    names.locations.get(String(session.locationId)) ?? "",
    session.status,
    session.currency,
    stamp(session.openedAt, timezone),
    names.users.get(String(session.openedBy)) ?? "",
    session.openingFloat,
    stamp(session.closedAt, timezone),
    session.closedBy ? (names.users.get(String(session.closedBy)) ?? "") : "",
    figures?.salesCount ?? 0,
    figures?.grossSales ?? 0,
    figures?.refunds ?? 0,
    figures?.cashIn ?? 0,
    figures?.cashOut ?? 0,
    figures?.expectedCash ?? session.openingFloat,
    closing?.counted.cash ?? "",
    closing?.totalVariance ?? "",
    closing?.note ?? "",
    countCell(session.openingCount),
    countCell(closing?.cashCount),
    session.openingExpected === undefined ? "" : quantizeToCurrency(session.openingFloat - session.openingExpected, session.currency),
    session.openingNote ?? "",
    closing?.cashLeft ?? "",
    closing?.cashDropped ?? "",
    closing?.approvedBy ? (names.users.get(String(closing.approvedBy)) ?? "") : closing?.needsApproval ? "Waiting for approval" : "",
  ];
}

async function namesFor(filter: SQL): Promise<Names> {
  const [people, places] = await Promise.all([
    db
      .selectDistinct({ opener: registerSessions.openedBy, closer: registerSessions.closedBy, approver: registerSessionClosings.approvedBy })
      .from(registerSessions)
      .leftJoin(registerSessionClosings, sql`${registerSessionClosings.registerSessionId} = ${registerSessions._id}`)
      .where(filter),
    db.selectDistinct({ registerId: registerSessions.registerId, locationId: registerSessions.locationId }).from(registerSessions).where(filter),
  ]);
  const userIds = [...new Set(people.flatMap((row) => [row.opener, row.closer, row.approver]).filter((id): id is string => Boolean(id)))];
  const registerIds = [...new Set(places.map((row) => row.registerId))];
  const locationIds = [...new Set(places.map((row) => row.locationId))];
  const [userRows, registerRows, locationRows] = await Promise.all([
    userIds.length ? db.select({ _id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, userIds)) : [],
    registerIds.length ? db.select({ _id: registers._id, name: registers.name, code: registers.code }).from(registers).where(inArray(registers._id, registerIds)) : [],
    locationIds.length ? db.select({ _id: locations._id, name: locations.name }).from(locations).where(inArray(locations._id, locationIds)) : [],
  ]);
  return {
    users: new Map(userRows.map((user) => [String(user._id), user.name || user.email || ""])),
    registers: new Map(registerRows.map((register) => [String(register._id), { name: register.name ?? "", code: register.code ?? "" }])),
    locations: new Map(locationRows.map((location) => [String(location._id), location.name])),
  };
}

export async function buildRegisterSessionExport(
  query: RegisterSessionExportQuery,
  reader: DrawerReader,
): Promise<{ lines: string[]; count: number; truncated: boolean }> {
  const lines = [csvLine(REGISTER_SESSION_EXPORT_HEADERS)];
  const filter = registerSessionListFilter(query, reader.scope, reader.onlyOf);
  if (!filter) return { lines, count: 0, truncated: false };
  const [{ timezone }, names] = await Promise.all([accountingContext(), namesFor(filter)]);
  let count = 0;
  let truncated = false;
  let after: { openedAt: Date; id: string } | null = null;
  for (;;) {
    const page: SQL | undefined = after ? sql`(${registerSessions.openedAt}, ${registerSessions._id}) < (${after.openedAt}, ${after.id})` : undefined;
    const rows: Array<typeof registerSessions.$inferSelect> = await db
      .select()
      .from(registerSessions)
      .where(and(filter, page))
      .orderBy(desc(registerSessions.openedAt), desc(registerSessions._id))
      .limit(BATCH);
    if (rows.length === 0) break;
    for (const session of await registerSessionsOf(rows)) {
      if (count === REGISTER_SESSION_EXPORT_MAX_ROWS) {
        truncated = true;
        break;
      }
      // One drawer is open per register, so the live totals are a handful of reads, not one per row.
      const live: Figures | undefined = session.status === "open" && reader.seesExpected ? await registerSessionTotals(session) : undefined;
      lines.push(csvLine(registerSessionExportRow(session, names, timezone, live)));
      count += 1;
    }
    if (truncated || rows.length < BATCH) break;
    const last: typeof registerSessions.$inferSelect = rows[rows.length - 1]!;
    after = { openedAt: last.openedAt, id: last._id };
  }
  return { lines, count, truncated };
}
