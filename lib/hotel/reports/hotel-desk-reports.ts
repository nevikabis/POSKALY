import { and, asc, eq, gt, gte, inArray, lt, lte, ne, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import {
  customers,
  hotelAgentCommissions,
  hotelAgents,
  hotelDeposits,
  hotelFolioLines,
  hotelFolios,
  hotelGuests,
  hotelMoneyEvents,
  hotelNightAudits,
  hotelReservationGuests,
  hotelReservations,
} from "@/lib/pg/schema";
import { TENDER_KINDS } from "@/lib/settings/sections/tenders";
import { branchCondition, periodInstants, type ReportClock } from "../../reports/report-context";
import { defineReport, NoParams, resultFrame } from "../../reports/report-module";
import type { ReportInput } from "../../reports/report-query";
import type { ReportColumn, ReportRow } from "../../reports/report-types";
import { folioTotals } from "../folio/folio-rules";
import { round4 } from "./folio-reconciliation-rules";

/**
 * HC lane E (D-814, HC-17): the Hotel group's own reports, beside the PMS reports (pms-report-catalog.ts), each read, exported
 * as CSV, PDF and Excel through the report catalog (group `hotel`, key `hotel.reports`, plan feature `hotel.pms`):
 *
 * - hotel-payments-by-method   the front desk's money by tender in the period: deposits and folio payments taken, deposit and
 *                              folio refunds given (`hotel_money_events`). An opening balance from the old system is no drawer
 *                              money and is not counted.
 * - hotel-revenue-split        the folio charges posted in the period by kind: room nights (room revenue) against every other
 *                              charge (extras, early and late, damages, sales charged to the room from the till or restaurant,
 *                              adjustments); a reversal takes its charge back, a move or split nets to nothing.
 * - hotel-open-folios          now: every folio not closed with its charges, what was paid and held, its balance; then the
 *                              company accounts (a company folio's payer, a company agent's customer) still owing on credit.
 * - hotel-agent-commissions    every travel agent, company and OTA: the bookings, nights and revenue the period's accruals were
 *                              worked on, the commission accrued and paid in the period, and what each is owed now.
 * - hotel-night-audits         each night audit run of the period's nights: how it ran, stays, nights posted, no-shows, failures.
 * - hotel-guest-history        each guest who stayed in the period (in house or checked out): stays, nights, room total, last stay.
 *
 * The branch filter and the member's branches narrow every figure (branchCondition). Money is the business currency's.
 */

const money = (value: unknown) => round4(Number(value ?? 0));
const sumOf = (rows: readonly ReportRow[], key: string) => round4(rows.reduce((sum, row) => sum + Number(row.cells[key] ?? 0), 0));

/** The period's business days (the catalogue's default when none was asked for). */
function periodOf(input: ReportInput, clock: ReportClock): { from: string; to: string } {
  return input.period ? { from: input.period.from, to: input.period.to } : { from: clock.today, to: clock.today };
}

// ------------------------------------------------------------------ payments by method

const TAKEN = ["deposit_charge", "folio_payment"] as const;
const GIVEN = ["deposit_refund", "folio_refund"] as const;

const PAYMENT_COLUMNS: ReportColumn[] = [
  { key: "tender", kind: "text" },
  { key: "payments", kind: "number" },
  { key: "hotelDeposits", kind: "money" },
  { key: "collected", kind: "money" },
  { key: "refunds", kind: "number" },
  { key: "refunded", kind: "money" },
  { key: "netCollected", kind: "money" },
];

export const hotelPaymentsByMethodReport = defineReport({
  key: "hotel-payments-by-method",
  params: NoParams,
  async run(input, viewer, clock) {
    const { start, end } = periodInstants(periodOf(input, clock), clock.timezone);
    const grouped = await db
      .select({ method: hotelMoneyEvents.method, kind: hotelMoneyEvents.kind, amount: sql<string>`coalesce(sum(${hotelMoneyEvents.amount}), 0)`, count: sql<number>`count(*)::int` })
      .from(hotelMoneyEvents)
      .where(
        and(
          inArray(hotelMoneyEvents.kind, [...TAKEN, ...GIVEN]),
          gte(hotelMoneyEvents.createdAt, start),
          lt(hotelMoneyEvents.createdAt, end),
          branchCondition(viewer.scope, input.locationId, hotelMoneyEvents.locationId),
        ),
      )
      .groupBy(hotelMoneyEvents.method, hotelMoneyEvents.kind);
    const byMethod = new Map<string, { payments: number; deposits: number; collected: number; refunds: number; refunded: number }>();
    for (const row of grouped) {
      const method = row.method ?? "other";
      const entry = byMethod.get(method) ?? { payments: 0, deposits: 0, collected: 0, refunds: 0, refunded: 0 };
      const amount = money(row.amount);
      if ((TAKEN as readonly string[]).includes(row.kind)) {
        entry.payments += Number(row.count);
        entry.collected = round4(entry.collected + amount);
        if (row.kind === "deposit_charge") entry.deposits = round4(entry.deposits + amount);
      } else {
        entry.refunds += Number(row.count);
        entry.refunded = round4(entry.refunded + amount);
      }
      byMethod.set(method, entry);
    }
    const known = TENDER_KINDS as readonly string[];
    const rows: ReportRow[] = [...byMethod.entries()]
      .map(([method, entry]) => ({
        cells: {
          tender: known.includes(method) ? `pos.tenders.${method}` : method,
          payments: entry.payments,
          hotelDeposits: entry.deposits,
          collected: entry.collected,
          refunds: entry.refunds,
          refunded: entry.refunded,
          netCollected: round4(entry.collected - entry.refunded),
        },
        translate: known.includes(method) ? ["tender"] : [],
      }))
      .sort((a, b) => Number(b.cells.collected) - Number(a.cells.collected));
    const net = sumOf(rows, "netCollected");
    return {
      ...resultFrame("hotel-payments-by-method", input, viewer, clock),
      columns: PAYMENT_COLUMNS,
      rows: rows.slice(0, input.limit),
      totals: {
        payments: sumOf(rows, "payments"),
        hotelDeposits: sumOf(rows, "hotelDeposits"),
        collected: sumOf(rows, "collected"),
        refunds: sumOf(rows, "refunds"),
        refunded: sumOf(rows, "refunded"),
        netCollected: net,
      },
      notes: [{ key: "reports.notes.hotelPaymentsByMethod" }],
      totalRows: rows.length,
      stats: [
        { label: "reports.columns.netCollected", value: net, kind: "money", strong: true },
        { label: "reports.columns.collected", value: sumOf(rows, "collected"), kind: "money" },
        { label: "reports.columns.refunded", value: sumOf(rows, "refunded"), kind: "money" },
      ],
    };
  },
});

// ------------------------------------------------------------------ room vs other revenue

const LINE_KIND_ORDER = ["room_night", "early_check_in", "late_check_out", "extra", "room_charge", "damage", "adjustment"] as const;

const REVENUE_COLUMNS: ReportColumn[] = [
  { key: "hotelRevenueGroup", kind: "text" },
  { key: "kind", kind: "text" },
  { key: "lines", kind: "number" },
  { key: "amount", kind: "money" },
  { key: "hotelShare", kind: "percent" },
];

export const hotelRevenueSplitReport = defineReport({
  key: "hotel-revenue-split",
  params: NoParams,
  async run(input, viewer, clock) {
    const { start, end } = periodInstants(periodOf(input, clock), clock.timezone);
    const grouped = await db
      .select({
        kind: hotelFolioLines.kind,
        amount: sql<string>`coalesce(sum(${hotelFolioLines.amount}), 0)`,
        lines: sql<number>`count(*) filter (where ${hotelFolioLines.entry} = 'charge')::int`,
      })
      .from(hotelFolioLines)
      .innerJoin(hotelFolios, eq(hotelFolios._id, hotelFolioLines.folioId))
      // An opening balance carried over from the old system (HC-35: a line its money row bills) is no revenue of the period.
      .where(
        and(
          gte(hotelFolioLines.createdAt, start),
          lt(hotelFolioLines.createdAt, end),
          sql`not exists (select 1 from ${hotelMoneyEvents} where ${hotelMoneyEvents._id} = ${hotelFolioLines.billedSaleId} and ${hotelMoneyEvents.kind} = 'opening_balance')`,
          branchCondition(viewer.scope, input.locationId, hotelFolios.locationId),
        ),
      )
      .groupBy(hotelFolioLines.kind);
    const total = round4(grouped.reduce((sum, row) => sum + money(row.amount), 0));
    const order = (kind: string) => {
      const at = (LINE_KIND_ORDER as readonly string[]).indexOf(kind);
      return at < 0 ? LINE_KIND_ORDER.length : at;
    };
    const rows: ReportRow[] = [...grouped]
      .sort((a, b) => order(a.kind) - order(b.kind))
      .map((row) => {
        const amount = money(row.amount);
        return {
          cells: {
            hotelRevenueGroup: row.kind === "room_night" ? "reports.values.hotelRevenue.room" : "reports.values.hotelRevenue.other",
            kind: `reports.values.hotelLineKind.${row.kind}`,
            lines: Number(row.lines),
            amount,
            hotelShare: total ? round4((amount / total) * 100) : 0,
          },
          translate: ["hotelRevenueGroup", "kind"],
        };
      });
    const room = round4(grouped.filter((row) => row.kind === "room_night").reduce((sum, row) => sum + money(row.amount), 0));
    const other = round4(total - room);
    return {
      ...resultFrame("hotel-revenue-split", input, viewer, clock),
      columns: REVENUE_COLUMNS,
      rows: rows.slice(0, input.limit),
      totals: { lines: sumOf(rows, "lines"), amount: total, hotelShare: total ? 100 : 0 },
      notes: [{ key: "reports.notes.hotelRevenueSplit" }],
      totalRows: rows.length,
      stats: [
        { label: "reports.values.hotelRevenue.room", value: room, kind: "money", strong: true },
        { label: "reports.values.hotelRevenue.other", value: other, kind: "money" },
        { label: "reports.columns.amount", value: total, kind: "money" },
      ],
    };
  },
});

// ------------------------------------------------------------------ open folios and company dues

const OPEN_COLUMNS: ReportColumn[] = [
  { key: "hotelFolio", kind: "text" },
  { key: "kind", kind: "text" },
  { key: "hotelPayer", kind: "text" },
  { key: "hotelBooking", kind: "text" },
  { key: "status", kind: "text" },
  { key: "hotelCharges", kind: "money" },
  { key: "paid", kind: "money" },
  { key: "hotelDeposits", kind: "money" },
  { key: "balance", kind: "money" },
];

export const hotelOpenFoliosReport = defineReport({
  key: "hotel-open-folios",
  params: NoParams,
  async run(input, viewer, clock) {
    const branch = branchCondition(viewer.scope, input.locationId, hotelFolios.locationId);
    const folios = await db
      .select({ folio: hotelFolios, booking: hotelReservations.number })
      .from(hotelFolios)
      .leftJoin(hotelReservations, eq(hotelReservations._id, hotelFolios.reservationId))
      .where(and(ne(hotelFolios.status, "closed"), branch))
      .orderBy(asc(hotelFolios.number));
    const ids = folios.map((row) => row.folio._id);
    const lines = ids.length ? await db.select().from(hotelFolioLines).where(inArray(hotelFolioLines.folioId, ids)) : [];
    const events = ids.length
      ? await db
          .select({ folioId: hotelMoneyEvents.folioId, kind: hotelMoneyEvents.kind, amount: hotelMoneyEvents.amount })
          .from(hotelMoneyEvents)
          .where(and(inArray(hotelMoneyEvents.folioId, ids), inArray(hotelMoneyEvents.kind, ["folio_payment", "folio_refund", "ota_prepaid"])))
      : [];
    const deposits = ids.length ? await db.select({ folioId: hotelDeposits.folioId, amount: hotelDeposits.amount, refunded: hotelDeposits.refundedAmount }).from(hotelDeposits).where(inArray(hotelDeposits.folioId, ids)) : [];
    const rows: ReportRow[] = [];
    let owed = 0;
    let owedBack = 0;
    let companyDues = 0;
    for (const { folio, booking } of folios) {
      const mine = events.filter((event) => event.folioId === folio._id);
      const totals = folioTotals(
        lines.filter((line) => line.folioId === folio._id),
        {
          finalSaleId: folio.finalSaleId ?? null,
          finalTotal: folio.finalTotal ?? null,
          payments: round4(mine.filter((event) => event.kind !== "folio_refund").reduce((sum, event) => sum + event.amount, 0)),
          refunds: round4(mine.filter((event) => event.kind === "folio_refund").reduce((sum, event) => sum + event.amount, 0)),
          deposits: deposits.filter((deposit) => deposit.folioId === folio._id).map((deposit) => ({ amount: deposit.amount, refunded: deposit.refunded })),
        },
      );
      if (totals.balance > 0) owed = round4(owed + totals.balance);
      else owedBack = round4(owedBack - totals.balance);
      if (folio.kind === "company") companyDues = round4(companyDues + totals.balance);
      rows.push({
        cells: {
          hotelFolio: folio.number,
          kind: `reports.values.hotelFolioKind.${folio.kind}`,
          hotelPayer: folio.payerName,
          hotelBooking: booking ?? null,
          status: `reports.values.hotelFolioStatus.${folio.status}`,
          hotelCharges: totals.charges,
          paid: totals.paid,
          hotelDeposits: totals.deposits,
          balance: totals.balance,
        },
        translate: ["kind", "status"],
        style: totals.balance < 0 ? "muted" : undefined,
      });
    }
    // The company accounts still owing on credit (a folio settled on the company's account is closed: the debt is the customer's).
    const companyIds = new Set<string>();
    for (const { folio } of folios) if (folio.kind === "company" && folio.payerCustomerId) companyIds.add(folio.payerCustomerId);
    const companyFolios = await db.selectDistinct({ id: hotelFolios.payerCustomerId }).from(hotelFolios).where(and(eq(hotelFolios.kind, "company"), branch));
    for (const row of companyFolios) if (row.id) companyIds.add(row.id);
    const companyAgents = await db.select({ id: hotelAgents.customerId }).from(hotelAgents).where(eq(hotelAgents.kind, "company"));
    for (const row of companyAgents) if (row.id) companyIds.add(row.id);
    const accounts = companyIds.size
      ? await db
          .select({ id: customers._id, name: customers.name, due: customers.balanceDue })
          .from(customers)
          .where(and(inArray(customers._id, [...companyIds]), gt(customers.balanceDue, 0)))
          .orderBy(asc(customers.name))
      : [];
    let accountDues = 0;
    for (const account of accounts) {
      const due = money(account.due);
      accountDues = round4(accountDues + due);
      rows.push({
        cells: { hotelFolio: null, kind: "reports.values.hotelCompanyAccount", hotelPayer: account.name, hotelBooking: null, status: null, hotelCharges: null, paid: null, hotelDeposits: null, balance: due },
        translate: ["kind"],
        href: `/customers/${account.id}`,
      });
    }
    return {
      ...resultFrame("hotel-open-folios", input, viewer, clock),
      columns: OPEN_COLUMNS,
      rows: rows.slice(0, input.limit),
      totals: { hotelCharges: sumOf(rows, "hotelCharges"), paid: sumOf(rows, "paid"), hotelDeposits: sumOf(rows, "hotelDeposits"), balance: sumOf(rows, "balance") },
      notes: [{ key: "reports.notes.hotelOpenFolios", values: { folios: folios.length, accounts: accounts.length } }],
      totalRows: rows.length,
      stats: [
        { label: "reports.columns.hotelOwed", value: owed, kind: "money", strong: true },
        { label: "reports.columns.hotelCompanyDues", value: round4(companyDues + accountDues), kind: "money" },
        { label: "reports.columns.hotelOwedBack", value: owedBack, kind: "money" },
      ],
    };
  },
});

// ------------------------------------------------------------------ agent commission, every agent

const COMMISSION_COLUMNS: ReportColumn[] = [
  { key: "hotelAgent", kind: "text" },
  { key: "kind", kind: "text" },
  { key: "hotelBookings", kind: "number" },
  { key: "roomNights", kind: "number" },
  { key: "roomRevenue", kind: "money" },
  { key: "commission", kind: "money" },
  { key: "hotelCommissionPaid", kind: "money" },
  { key: "hotelCommissionDue", kind: "money" },
];

export const hotelAgentCommissionsReport = defineReport({
  key: "hotel-agent-commissions",
  params: NoParams,
  async run(input, viewer, clock) {
    const { start, end } = periodInstants(periodOf(input, clock), clock.timezone);
    const branch = branchCondition(viewer.scope, input.locationId, hotelAgentCommissions.locationId);
    const agents = await db.select().from(hotelAgents).orderBy(asc(hotelAgents.name));
    const inPeriod = await db
      .select({
        agentId: hotelAgentCommissions.agentId,
        kind: hotelAgentCommissions.kind,
        amount: sql<string>`coalesce(sum(${hotelAgentCommissions.amount}), 0)`,
        nights: sql<number>`coalesce(sum(${hotelAgentCommissions.nights}), 0)::int`,
        revenue: sql<string>`coalesce(sum(${hotelAgentCommissions.revenue}), 0)`,
        bookings: sql<number>`count(distinct ${hotelAgentCommissions.reservationId})::int`,
      })
      .from(hotelAgentCommissions)
      .where(and(gte(hotelAgentCommissions.createdAt, start), lt(hotelAgentCommissions.createdAt, end), branch))
      .groupBy(hotelAgentCommissions.agentId, hotelAgentCommissions.kind);
    const allTime = await db
      .select({ agentId: hotelAgentCommissions.agentId, kind: hotelAgentCommissions.kind, amount: sql<string>`coalesce(sum(${hotelAgentCommissions.amount}), 0)` })
      .from(hotelAgentCommissions)
      .where(branch)
      .groupBy(hotelAgentCommissions.agentId, hotelAgentCommissions.kind);
    const of = (list: typeof allTime, agentId: string, kind: "accrual" | "payment") => money(list.find((row) => row.agentId === agentId && row.kind === kind)?.amount);
    const rows: ReportRow[] = [];
    for (const agent of agents) {
      const accrued = inPeriod.find((row) => row.agentId === agent._id && row.kind === "accrual");
      const paid = of(inPeriod, agent._id, "payment");
      const due = round4(of(allTime, agent._id, "accrual") - of(allTime, agent._id, "payment"));
      if (agent.status !== "active" && !accrued && !paid && !due) continue;
      rows.push({
        cells: {
          hotelAgent: agent.name,
          kind: `reports.values.hotelAgentKind.${agent.kind}`,
          hotelBookings: Number(accrued?.bookings ?? 0),
          roomNights: Number(accrued?.nights ?? 0),
          roomRevenue: money(accrued?.revenue),
          commission: money(accrued?.amount),
          hotelCommissionPaid: paid,
          hotelCommissionDue: due,
        },
        translate: ["kind"],
        href: `/hotel/agents?agent=${agent._id}`,
        style: agent.status !== "active" ? "muted" : undefined,
      });
    }
    return {
      ...resultFrame("hotel-agent-commissions", input, viewer, clock),
      columns: COMMISSION_COLUMNS,
      rows: rows.slice(0, input.limit),
      totals: {
        hotelBookings: sumOf(rows, "hotelBookings"),
        roomNights: sumOf(rows, "roomNights"),
        roomRevenue: sumOf(rows, "roomRevenue"),
        commission: sumOf(rows, "commission"),
        hotelCommissionPaid: sumOf(rows, "hotelCommissionPaid"),
        hotelCommissionDue: sumOf(rows, "hotelCommissionDue"),
      },
      notes: [{ key: "reports.notes.hotelAgentCommissions" }],
      totalRows: rows.length,
      stats: [
        { label: "reports.columns.commission", value: sumOf(rows, "commission"), kind: "money", strong: true },
        { label: "reports.columns.hotelCommissionPaid", value: sumOf(rows, "hotelCommissionPaid"), kind: "money" },
        { label: "reports.columns.hotelCommissionDue", value: sumOf(rows, "hotelCommissionDue"), kind: "money" },
      ],
    };
  },
});

// ------------------------------------------------------------------ night audit history

const AUDIT_COLUMNS: ReportColumn[] = [
  { key: "night", kind: "day" },
  { key: "hotelTrigger", kind: "text" },
  { key: "status", kind: "text" },
  { key: "hotelStays", kind: "number" },
  { key: "hotelNightsPosted", kind: "number" },
  { key: "noShows", kind: "number" },
  { key: "hotelFailures", kind: "number" },
  { key: "started", kind: "datetime" },
  { key: "hotelFinished", kind: "datetime" },
];

export const hotelNightAuditsReport = defineReport({
  key: "hotel-night-audits",
  params: NoParams,
  async run(input, viewer, clock) {
    const period = periodOf(input, clock);
    // A night audit closes every branch's night at once (no branch of its own): the branch filter does not narrow it.
    const runs = await db
      .select()
      .from(hotelNightAudits)
      .where(and(gte(hotelNightAudits.auditNight, period.from), lte(hotelNightAudits.auditNight, period.to)))
      .orderBy(asc(hotelNightAudits.auditNight), asc(hotelNightAudits.startedAt));
    const rows: ReportRow[] = runs.map((run) => {
      const failures = run.detail?.failures?.length ?? 0;
      return {
        cells: {
          night: run.auditNight,
          hotelTrigger: `reports.values.hotelAuditTrigger.${run.trigger}`,
          status: `reports.values.hotelAuditStatus.${run.status}`,
          hotelStays: run.stays,
          hotelNightsPosted: run.nightsPosted,
          noShows: run.noShows,
          hotelFailures: failures,
          started: run.startedAt.toISOString(),
          hotelFinished: run.finishedAt ? run.finishedAt.toISOString() : null,
        },
        translate: ["hotelTrigger", "status"],
        style: failures > 0 || run.status !== "done" ? "warning" : undefined,
      };
    });
    const nights = new Set(runs.filter((run) => run.status === "done").map((run) => run.auditNight)).size;
    return {
      ...resultFrame("hotel-night-audits", input, viewer, clock),
      columns: AUDIT_COLUMNS,
      rows: rows.slice(0, input.limit),
      totals: { hotelStays: sumOf(rows, "hotelStays"), hotelNightsPosted: sumOf(rows, "hotelNightsPosted"), noShows: sumOf(rows, "noShows"), hotelFailures: sumOf(rows, "hotelFailures") },
      notes: [{ key: "reports.notes.hotelNightAudits", values: { runs: runs.length, nights } }],
      totalRows: rows.length,
      stats: [
        { label: "reports.columns.hotelNightsAudited", value: nights, kind: "number", strong: true },
        { label: "reports.columns.hotelNightsPosted", value: sumOf(rows, "hotelNightsPosted"), kind: "number" },
        { label: "reports.columns.hotelFailures", value: sumOf(rows, "hotelFailures"), kind: "number" },
      ],
    };
  },
});

// ------------------------------------------------------------------ guest history

const GUEST_COLUMNS: ReportColumn[] = [
  { key: "hotelGuest", kind: "text" },
  { key: "phone", kind: "text" },
  { key: "hotelStays", kind: "number" },
  { key: "nights", kind: "number" },
  { key: "roomTotal", kind: "money" },
  { key: "hotelLastStay", kind: "day" },
];

export const hotelGuestHistoryReport = defineReport({
  key: "hotel-guest-history",
  params: NoParams,
  async run(input, viewer, clock) {
    const period = periodOf(input, clock);
    const stays = await db
      .select({
        guestId: hotelGuests._id,
        name: hotelGuests.fullName,
        phone: hotelGuests.phone,
        vip: hotelGuests.vip,
        reservationId: hotelReservations._id,
        nights: hotelReservations.nights,
        roomTotal: hotelReservations.roomTotal,
        departure: hotelReservations.departure,
      })
      .from(hotelReservationGuests)
      .innerJoin(hotelReservations, eq(hotelReservations._id, hotelReservationGuests.reservationId))
      .innerJoin(hotelGuests, eq(hotelGuests._id, hotelReservationGuests.guestId))
      .where(
        and(
          eq(hotelReservationGuests.status, "active"),
          inArray(hotelReservations.status, ["in_house", "checked_out"]),
          lte(hotelReservations.arrival, period.to),
          gt(hotelReservations.departure, period.from),
          branchCondition(viewer.scope, input.locationId, hotelReservations.locationId),
        ),
      );
    const byGuest = new Map<string, { name: string; phone: string | null; vip: boolean; bookings: Set<string>; nights: number; roomTotal: number; last: string }>();
    for (const stay of stays) {
      const entry = byGuest.get(stay.guestId) ?? { name: stay.name, phone: stay.phone ?? null, vip: stay.vip, bookings: new Set<string>(), nights: 0, roomTotal: 0, last: stay.departure };
      if (!entry.bookings.has(stay.reservationId)) {
        entry.bookings.add(stay.reservationId);
        entry.nights += stay.nights;
        entry.roomTotal = round4(entry.roomTotal + money(stay.roomTotal));
      }
      if (stay.departure > entry.last) entry.last = stay.departure;
      byGuest.set(stay.guestId, entry);
    }
    const rows: ReportRow[] = [...byGuest.entries()]
      .map(([id, entry]) => ({
        cells: { hotelGuest: entry.vip ? `${entry.name} ★` : entry.name, phone: entry.phone, hotelStays: entry.bookings.size, nights: entry.nights, roomTotal: entry.roomTotal, hotelLastStay: entry.last },
        href: `/hotel/guests?guest=${id}`,
      }))
      .sort((a, b) => Number(b.cells.hotelStays) - Number(a.cells.hotelStays) || Number(b.cells.roomTotal) - Number(a.cells.roomTotal));
    const repeat = rows.filter((row) => Number(row.cells.hotelStays) > 1).length;
    return {
      ...resultFrame("hotel-guest-history", input, viewer, clock),
      columns: GUEST_COLUMNS,
      rows: rows.slice(0, input.limit),
      totals: { hotelStays: new Set(stays.map((stay) => stay.reservationId)).size, roomTotal: sumOf(rows, "roomTotal") },
      notes: [{ key: "reports.notes.hotelGuestHistory", values: { guests: rows.length, repeat } }],
      totalRows: rows.length,
      stats: [
        { label: "reports.columns.hotelGuests", value: rows.length, kind: "number", strong: true },
        { label: "reports.columns.hotelRepeatGuests", value: repeat, kind: "number" },
      ],
    };
  },
});
