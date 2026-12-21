import "server-only";
import { isValidId } from "@/lib/ids";

import { and, count, desc, eq, gte, inArray, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { registerSessionClosings, registerSessions as sessionTable } from "@/lib/pg/schema";
import { registerSessionTotals } from "@/lib/pos/register-session";
import { registerSessionsOf } from "@/lib/pos/register-session-record";
import { branchCondition, periodInstants } from "@/lib/reports/report-context";
import { defineReport, NoParams, resultFrame } from "@/lib/reports/report-module";
import { locationNames, registerNames, userNames } from "@/lib/reports/report-names";
import type { ReportRow } from "@/lib/reports/report-types";

/**
 * The Z history: every drawer open at some time in the period — opened in
 * it, opened before it and closed in it (a night shift), or still open —
 * newest first, with what it took and how its count came out
 * (`closing.totalVariance`: over is positive, short negative). A drawer
 * still open shows what it took and its expected cash so far (T1's
 * `registerSessionTotals`, the X report) and no count, and the totals line
 * counts it the same way, so the rows add up to it. Read from the session
 * documents T1 writes at closing.
 */

/** Sessions open at some time in [start, end): opened before it ends, and still open or closed after it starts. */
export function sessionsOverlapping(start: Date, end: Date): SQL {
  return and(
    lt(sessionTable.openedAt, end),
    or(
      eq(sessionTable.status, "open"),
      gte(sessionTable.closedAt, start),
      // A closed drawer with no closing time (older data) counts where it was opened.
      and(eq(sessionTable.status, "closed"), isNull(sessionTable.closedAt), gte(sessionTable.openedAt, start)),
    ),
  )!;
}

export const registerSessions = defineReport({
  key: "register-sessions",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const { start, end } = periodInstants(input.period!, clock.timezone);
    // A drawer is its register's: someone limited to some registers reads only
    // theirs, as the till's own session list and a session's page do (RV-REL-E).
    const myRegisters = viewer.scope.registerIds;
    const filter = and(
      branchCondition(viewer.scope, input.locationId, sessionTable.locationId),
      myRegisters === null
        ? undefined
        : inArray(
            sessionTable.registerId,
            myRegisters.filter((id) => isValidId(id)).map((id) => id.toLowerCase()),
          ),
      sessionsOverlapping(start, end),
    )!;
    const db = getDb();
    const [sessions, [counted], [closedSums], openSessions] = await Promise.all([
      db
        .select()
        .from(sessionTable)
        .where(filter)
        .orderBy(desc(sessionTable.openedAt), desc(sessionTable._id))
        .limit(input.limit)
        .then((rows) => registerSessionsOf(rows)),
      db.select({ total: count() }).from(sessionTable).where(filter),
      db
        .select({
          grossSales: sql<string>`coalesce(sum(${registerSessionClosings.grossSales}), 0)`,
          refunds: sql<string>`coalesce(sum(${registerSessionClosings.refunds}), 0)`,
          variance: sql<string>`coalesce(sum(${registerSessionClosings.totalVariance}), 0)`,
          salesCount: sql<string>`coalesce(sum(${registerSessionClosings.salesCount}), 0)`,
          closed: count(),
        })
        .from(sessionTable)
        .leftJoin(registerSessionClosings, eq(registerSessionClosings.registerSessionId, sessionTable._id))
        .where(and(filter, eq(sessionTable.status, "closed"))),
      // At most one per register: their X totals are worked out for the rows and the totals alike.
      db
        .select()
        .from(sessionTable)
        .where(and(filter, eq(sessionTable.status, "open")))
        .then((rows) => registerSessionsOf(rows)),
    ]);
    const totalRows = counted?.total ?? 0;
    // No closed drawer in the period: nothing to add up from a Z.
    const sums =
      closedSums && closedSums.closed > 0
        ? {
            grossSales: Number(closedSums.grossSales),
            refunds: Number(closedSums.refunds),
            variance: Number(closedSums.variance),
            salesCount: Number(closedSums.salesCount),
            closed: closedSums.closed,
          }
        : undefined;
    const open = new Map(
      await Promise.all(openSessions.map(async (session) => [String(session._id), await registerSessionTotals(session)] as const)),
    );
    const live = [...open.values()];
    const sum = (pick: (totals: (typeof live)[number]) => number) => live.reduce((total, totals) => total + pick(totals), 0);
    const [users, registers, branches] = await Promise.all([
      userNames(sessions.flatMap((session) => [session.openedBy, session.closedBy])),
      registerNames(sessions.map((session) => session.registerId)),
      locationNames(sessions.map((session) => session.locationId)),
    ]);
    const money = (value: number | undefined) => (value === undefined ? null : quantizeToCurrency(value, clock.currency));
    const rows: ReportRow[] = sessions.map((session) => {
      const now = open.get(String(session._id));
      const variance = session.closing?.totalVariance;
      return {
        cells: {
          number: session.number,
          register: registers.get(String(session.registerId)) ?? "",
          branch: branches.get(String(session.locationId)) ?? "",
          status: `reports.values.session_${session.status}`,
          openedAt: new Date(session.openedAt).toISOString(),
          openedBy: users.get(String(session.openedBy)) ?? "",
          closedAt: session.closedAt ? new Date(session.closedAt).toISOString() : null,
          closedBy: session.closedBy ? (users.get(String(session.closedBy)) ?? "") : "",
          openingFloat: money(session.openingFloat),
          salesCount: session.closing?.salesCount ?? now?.salesCount ?? 0,
          grossSales: money(session.closing?.grossSales ?? now?.grossSales),
          refunds: money(session.closing?.refunds ?? now?.refunds),
          expectedCash: money(session.closing?.expected.cash ?? now?.expectedCash ?? session.openingFloat),
          countedCash: money(session.closing?.counted.cash),
          variance: money(variance),
        },
        translate: ["status"],
        href: `/sales/register-sessions/${session._id}`,
        style: variance !== undefined && Math.abs(variance) >= 0.005 ? "warning" : undefined,
      };
    });
    return {
      ...resultFrame("register-sessions", input, viewer, clock),
      columns: [
        { key: "number", kind: "text" },
        { key: "register", kind: "text" },
        { key: "branch", kind: "text" },
        { key: "status", kind: "text" },
        { key: "openedAt", kind: "datetime" },
        { key: "openedBy", kind: "text" },
        { key: "closedAt", kind: "datetime" },
        { key: "closedBy", kind: "text" },
        { key: "openingFloat", kind: "money" },
        { key: "salesCount", kind: "number" },
        { key: "grossSales", kind: "money" },
        { key: "refunds", kind: "money" },
        { key: "expectedCash", kind: "money" },
        { key: "countedCash", kind: "money" },
        { key: "variance", kind: "money" },
      ],
      rows,
      totals:
        sums || live.length
          ? {
              salesCount: (sums?.salesCount ?? 0) + sum((totals) => totals.salesCount),
              grossSales: money((sums?.grossSales ?? 0) + sum((totals) => totals.grossSales)),
              refunds: money((sums?.refunds ?? 0) + sum((totals) => totals.refunds)),
              // Only a count tells over or short: an open drawer adds nothing yet.
              variance: money(sums?.variance ?? 0),
            }
          : null,
      notes: [{ key: "reports.notes.sessions" }],
      totalRows,
    };
  },
});
