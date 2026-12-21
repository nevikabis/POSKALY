import { and, eq, gte, inArray, isNotNull, lt, ne, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { hotelDeposits, hotelFolioLines, hotelFolios, hotelMoneyEvents, hotelReservations, hotelRoomNights, hotelRooms, sales } from "@/lib/pg/schema";
import { accountBalance } from "../../accounting/trial-balance";
import { canAccessLocation } from "../../access/scope";
import { NotFoundError } from "../../api/errors";
import { resolveTimeZone } from "../../dates/business-time";
import { getSettingsLean } from "../../settings/settings-store";
import { folioTotals, openLines } from "../folio/folio-rules";
import { folioMoneyOf } from "../folio/folio-store";
import { failIf, idOrNotFound, shopToday } from "../hotel-access";
import { HOTEL_OPS_KEYS, requireOps, type HotelOpsActor } from "../housekeeping/ops-access";
import { check, folioCredit, isDifference, ledgerOfEvents, nightDifferences, round4, type ReconciliationCheck } from "./folio-reconciliation-rules";
import { pmsQueryProblems, type PmsQuery } from "./pms-reports";

/**
 * BT Wave 3 Lane H6 (D-790): the PMS report's folio reconciliation (`hotel.reports`), per branch and period (`fromDay` up to,
 * not including, `toDay`; at most 366 nights) in the branches the member may see; the sums are folio-reconciliation-rules.ts':
 *
 * - room nights: the period's nights sold (in-house and checked-out stays, slept before today) against the room-night lines
 *   on the folios, each night that differs listed (a night the audit has not posted yet, a reversed one);
 * - final bills: the folios billed in the period (the shop's calendar), their final totals against their sales' totals, the
 *   lines each billed against the sale's subtotal, each folio that differs listed;
 * - the guest ledger now: the journal's 2390 balance against the hotel's money rows (the unposted rows named) and against the
 *   open folios' credit and the deposits held.
 * At most 200 differences are listed; the sums cover every row.
 */

export interface ReconciliationDifference {
  kind: "room_night" | "final_bill" | "billed_lines" | "unposted";
  reference: string;
  detail: string;
  expected: number;
  actual: number;
  difference: number;
}

export interface FolioReconciliation {
  fromDay: string;
  toDay: string;
  locationId: string | null;
  checks: ReconciliationCheck[];
  ledger: { journal: number; events: number; unposted: number; unpostedRows: number; openFolios: number; openFolioCount: number; heldDeposits: number };
  differences: ReconciliationDifference[];
  totalDifferences: number;
}

const MAX_LISTED = 200;

export async function folioReconciliation(query: PmsQuery, viewer: HotelOpsActor): Promise<FolioReconciliation> {
  requireOps(viewer, HOTEL_OPS_KEYS.reports);
  failIf(pmsQueryProblems(query));
  const { fromDay, toDay } = query;
  const wanted = query.locationId ? idOrNotFound(query.locationId, "Branch not found") : null;
  if (wanted && !canAccessLocation(viewer.scope, wanted)) throw new NotFoundError("Branch not found");
  const inBranches = (column: AnyColumn): SQL | undefined => {
    if (wanted) return eq(column, wanted);
    if (viewer.scope.locationIds !== null) return inArray(column, viewer.scope.locationIds.length ? [...viewer.scope.locationIds] : ["000000000000000000000000"]);
    return undefined;
  };
  const today = await shopToday();
  const timeZone = resolveTimeZone((await getSettingsLean()).general?.timezone);
  const differences: ReconciliationDifference[] = [];

  // 1. Room nights sold against the room-night revenue on the folios.
  const slept = toDay < today ? toDay : today;
  const sold =
    fromDay < slept
      ? await db
          .select({ id: hotelRoomNights._id, amount: hotelRoomNights.amount, night: hotelRoomNights.night, number: hotelReservations.number, room: hotelRooms.number })
          .from(hotelRoomNights)
          .innerJoin(hotelReservations, eq(hotelReservations._id, hotelRoomNights.reservationId))
          .innerJoin(hotelRooms, eq(hotelRooms._id, hotelRoomNights.roomId))
          .where(and(eq(hotelRoomNights.status, "active"), inArray(hotelReservations.status, ["in_house", "checked_out"]), gte(hotelRoomNights.night, fromDay), lt(hotelRoomNights.night, slept), inBranches(hotelRoomNights.locationId)))
      : [];
  const nightLines = sold.length
    ? await db
        .select()
        .from(hotelFolioLines)
        .innerJoin(hotelFolios, eq(hotelFolios._id, hotelFolioLines.folioId))
        .where(and(eq(hotelFolioLines.kind, "room_night"), gte(hotelFolioLines.night, fromDay), lt(hotelFolioLines.night, slept), inBranches(hotelFolios.locationId)))
    : [];
  const posted = new Map<string, number>();
  for (const line of openLines(nightLines.map((row) => row.hotel_folio_lines))) {
    if (line.roomNightId) posted.set(String(line.roomNightId), round4((posted.get(String(line.roomNightId)) ?? 0) + line.amount));
  }
  const soldRows = sold.map((row) => ({ id: String(row.id), amount: round4(row.amount), night: row.night, number: row.number, room: row.room }));
  const soldTotal = round4(soldRows.reduce((sum, row) => sum + row.amount, 0));
  const postedTotal = round4(soldRows.reduce((sum, row) => sum + (posted.get(row.id) ?? 0), 0));
  for (const night of nightDifferences(soldRows, posted)) {
    differences.push({ kind: "room_night", reference: night.number, detail: `Room ${night.room} · night of ${night.night}`, expected: night.amount, actual: night.posted, difference: night.difference });
  }

  // 2. Folios billed in the period: final totals against their sales, lines billed against the sales' subtotals.
  const billed = await db
    .select({ folio: hotelFolios, saleTotal: sales.total, saleSubtotal: sales.subtotal, saleStatus: sales.status })
    .from(hotelFolios)
    .leftJoin(sales, eq(sales._id, hotelFolios.finalSaleId))
    .where(
      and(
        isNotNull(hotelFolios.finalSaleId),
        sql`(${hotelFolios.billedAt} at time zone ${timeZone})::date >= ${fromDay}::date`,
        sql`(${hotelFolios.billedAt} at time zone ${timeZone})::date < ${toDay}::date`,
        inBranches(hotelFolios.locationId),
      ),
    );
  const billedIds = billed.map((row) => row.folio._id);
  const billedLines = billedIds.length ? await db.select().from(hotelFolioLines).where(inArray(hotelFolioLines.folioId, billedIds)) : [];
  let finalTotals = 0;
  let saleTotals = 0;
  let linesTotal = 0;
  let subtotals = 0;
  for (const { folio, saleTotal, saleSubtotal, saleStatus } of billed) {
    const finalTotal = round4(folio.finalTotal ?? 0);
    const counted = saleStatus && saleStatus !== "voided" ? round4(Number(saleTotal ?? 0)) : 0;
    finalTotals = round4(finalTotals + finalTotal);
    saleTotals = round4(saleTotals + counted);
    if (isDifference(counted - finalTotal)) {
      differences.push({ kind: "final_bill", reference: folio.number, detail: `${folio.finalSaleNumber ?? "sale"}${saleStatus ? ` · ${saleStatus}` : " · missing"}`, expected: finalTotal, actual: counted, difference: round4(counted - finalTotal) });
    }
    const lines = round4(openLines(billedLines.filter((line) => line.folioId === folio._id)).filter((line) => line.billedSaleId === folio.finalSaleId).reduce((sum, line) => sum + line.amount, 0));
    const subtotal = saleStatus && saleStatus !== "voided" ? round4(Number(saleSubtotal ?? 0)) : 0;
    linesTotal = round4(linesTotal + lines);
    subtotals = round4(subtotals + subtotal);
    if (isDifference(subtotal - lines)) {
      differences.push({ kind: "billed_lines", reference: folio.number, detail: folio.finalSaleNumber ?? "sale", expected: lines, actual: subtotal, difference: round4(subtotal - lines) });
    }
  }

  // 3. The guest ledger now: the journal, the money rows, the open folios, the deposits held.
  const events = await db.select({ _id: hotelMoneyEvents._id, kind: hotelMoneyEvents.kind, amount: hotelMoneyEvents.amount, depositId: hotelMoneyEvents.depositId, postedAt: hotelMoneyEvents.postedAt, note: hotelMoneyEvents.note }).from(hotelMoneyEvents).where(inBranches(hotelMoneyEvents.locationId));
  const eventsLedger = ledgerOfEvents(events);
  const unposted = events.filter((event) => event.postedAt === null);
  const unpostedLedger = ledgerOfEvents(unposted);
  for (const event of unposted.slice(0, 50)) {
    differences.push({ kind: "unposted", reference: event.note ?? String(event._id), detail: event.kind, expected: 0, actual: 0, difference: 0 });
  }
  const journal = await accountBalance(viewer.scope, { systemKey: "guest_deposit_liability" }, { locationId: wanted });
  const openFolios = await db.select().from(hotelFolios).where(and(ne(hotelFolios.status, "closed"), inBranches(hotelFolios.locationId)));
  const openIds = openFolios.map((folio) => folio._id);
  const openLinesAll = openIds.length ? await db.select().from(hotelFolioLines).where(inArray(hotelFolioLines.folioId, openIds)) : [];
  let openCredit = 0;
  for (const folio of openFolios) {
    const totals = folioTotals(
      openLinesAll.filter((line) => line.folioId === folio._id),
      await folioMoneyOf(db, folio),
    );
    openCredit = round4(openCredit + folioCredit(totals));
  }
  const held = await db.select({ amount: hotelDeposits.amount, applied: hotelDeposits.appliedAmount, kept: hotelDeposits.keptAmount, refunded: hotelDeposits.refundedAmount }).from(hotelDeposits).where(and(eq(hotelDeposits.status, "held"), inBranches(hotelDeposits.locationId)));
  const heldDeposits = round4(held.reduce((sum, row) => sum + Math.max(0, row.amount - row.applied - row.kept - row.refunded), 0));

  const checks = [
    check("roomNights", soldTotal, postedTotal),
    check("finalBills", finalTotals, saleTotals),
    check("billedLines", linesTotal, subtotals),
    // The journal holds what was posted: the rows still to post are the expected gap.
    check("ledgerVsEvents", round4(eventsLedger - unpostedLedger), round4(journal)),
    check("eventsVsFolios", openCredit, eventsLedger),
  ];
  return {
    fromDay,
    toDay,
    locationId: wanted,
    checks,
    ledger: { journal: round4(journal), events: eventsLedger, unposted: unpostedLedger, unpostedRows: unposted.length, openFolios: openCredit, openFolioCount: openFolios.length, heldDeposits },
    differences: differences.slice(0, MAX_LISTED),
    totalDifferences: differences.length,
  };
}
