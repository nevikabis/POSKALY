import "server-only";

import { inArray } from "drizzle-orm";
import { idOf } from "@/lib/accounting/books-db";
import { isValidId } from "@/lib/ids";
import { db } from "@/lib/pg/client";
import { locations, registers, users } from "@/lib/pg/schema";
import type { RegisterSessionTotals } from "@/lib/pos/register-session";
import type { RegisterSessionRecord } from "@/lib/pos/register-session-record";

/** A register session as the till and the back office show it, with people and places named. */
export async function registerSessionView(session: RegisterSessionRecord, totals: RegisterSessionTotals | null) {
  return (await registerSessionViews([session], totals ? new Map([[String(session._id), totals]]) : new Map()))[0]!;
}

export async function registerSessionViews(
  sessions: RegisterSessionRecord[],
  totalsById: Map<string, RegisterSessionTotals> = new Map(),
) {
  const userIds = new Set<string>();
  const registerIds = new Set<string>();
  const locationIds = new Set<string>();
  for (const session of sessions) {
    userIds.add(String(session.openedBy));
    if (session.closedBy) userIds.add(String(session.closedBy));
    if (session.closing?.approvedBy) userIds.add(String(session.closing.approvedBy));
    for (const event of session.cashEvents) userIds.add(String(event.by));
    // Shift R5: the cashiers who sold in the drawer, closed or still open.
    for (const row of session.closing?.byCashier ?? totalsById.get(String(session._id))?.byCashier ?? []) userIds.add(String(row.cashierId));
    registerIds.add(String(session.registerId));
    locationIds.add(String(session.locationId));
  }
  const valid = (ids: Set<string>) => [...ids].filter((id) => isValidId(id)).map(idOf);
  const [userRows, registerRows, locationRows] = await Promise.all([
    valid(userIds).length ? db.select({ _id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, valid(userIds))) : [],
    valid(registerIds).length
      ? db.select({ _id: registers._id, name: registers.name, code: registers.code }).from(registers).where(inArray(registers._id, valid(registerIds)))
      : [],
    valid(locationIds).length
      ? db.select({ _id: locations._id, name: locations.name, code: locations.code }).from(locations).where(inArray(locations._id, valid(locationIds)))
      : [],
  ]);
  const userName = (id?: unknown) => {
    const row = userRows.find((user) => String(user._id) === String(id ?? ""));
    return row?.name || row?.email || undefined;
  };
  const registerOf = (id: unknown) => registerRows.find((row) => String(row._id) === String(id));
  const locationOf = (id: unknown) => locationRows.find((row) => String(row._id) === String(id));

  return sessions.map((session) => {
    const register = registerOf(session.registerId);
    const location = locationOf(session.locationId);
    const totals = totalsById.get(String(session._id));
    return {
      _id: String(session._id),
      number: session.number,
      status: session.status,
      registerId: String(session.registerId),
      registerName: register?.name ?? "",
      registerCode: register?.code ?? "",
      locationId: String(session.locationId),
      locationName: location?.name ?? "",
      currency: session.currency,
      openedAt: new Date(session.openedAt).toISOString(),
      openedBy: userName(session.openedBy),
      /** Shift R5: who opened it, so the till can tell another cashier's drawer. */
      openedById: String(session.openedBy),
      openingFloat: session.openingFloat,
      openingCount: session.openingCount?.map((line) => ({ value: line.value, qty: line.qty })),
      openingExpected: session.openingExpected,
      openingNote: session.openingNote,
      openRequestId: session.openRequestId,
      cashEvents: session.cashEvents.map((event) => ({
        kind: event.kind,
        amount: event.amount,
        reason: event.reason,
        at: new Date(event.at).toISOString(),
        by: userName(event.by),
        /** Roles review 10: the manager who approved it. */
        approvedBy: event.approval?.byName || undefined,
        returnNumber: event.returnNumber,
        requestId: event.requestId,
      })),
      closedAt: session.closedAt ? new Date(session.closedAt).toISOString() : undefined,
      closedBy: userName(session.closedBy),
      // Plain values only: the page hands this to a client component.
      closing: session.closing
        ? {
            ...session.closing,
            approvedBy: session.closing.approvedBy ? String(session.closing.approvedBy) : undefined,
            approvedAt: session.closing.approvedAt ? new Date(session.closing.approvedAt).toISOString() : undefined,
            byCashier: undefined,
          }
        : undefined,
      /** Shift R5 (G6): each cashier's part, as written at closing or as it stands. */
      cashiers: (session.closing?.byCashier ?? totals?.byCashier ?? []).map((row) => ({
        id: String(row.cashierId),
        name: userName(row.cashierId) ?? "",
        salesCount: row.salesCount,
        grossSales: row.grossSales,
        cashTaken: row.cashTaken,
        cashIn: row.cashIn,
        cashOut: row.cashOut,
      })),
      /** Shift R4: who approved a count off past the limit. */
      approvedBy: session.closing?.approvedBy ? userName(session.closing.approvedBy) : undefined,
      // `cashiers` carries the per-cashier rows, named; the raw ones hold ids only.
      totals: totals ? { ...totals, byCashier: undefined } : undefined,
    };
  });
}

export type RegisterSessionView = Awaited<ReturnType<typeof registerSessionView>>;
