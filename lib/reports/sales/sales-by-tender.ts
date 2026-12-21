import "server-only";
import { isValidId } from "@/lib/ids";

import { inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { customerReceipts, registerSessions, saleReturns, sales } from "@/lib/pg/schema";
import { TENDER_KINDS } from "@/lib/settings/sections/tenders";
import { periodInstants, type ReportViewer } from "@/lib/reports/report-context";
import { keptSales, windowNarrowing, type SaleFactWindow } from "@/lib/reports/sales/sale-facts";
import { defineReport, NoParams, resultFrame } from "@/lib/reports/report-module";
import type { ReportRow } from "@/lib/reports/report-types";

/** The tables as the money query names them, for the branch conditions. */
const s = alias(sales, "s");
const r = alias(saleReturns, "r");
const c = alias(customerReceipts, "c");

/**
 * The money by tender: what came in by each way of paying in the period —
 * at the till (`sale_tenders.collected_at`, so a deposit's balance paid this week
 * is this week's money; voided sales gave theirs back and are out) and by
 * G2's customer receipts (`received_at`, advances included) — what went back
 * out by it (returns by `returned_at`, with points, gift card value and store
 * credit given back under their own tender; a receipt reversed, on the day
 * it was reversed; exchange credit paid out in cash; an older sale voided, on
 * the day of the void), and the net. Every
 * figure is dated by when the money moved, so a closed period never changes.
 */
export interface TenderMoney {
  method: string;
  /** Payments that brought money in, and their sum. */
  count: number;
  collected: number;
  /** Refunds and reversals that took money back out, and their sum. */
  refunds: number;
  refunded: number;
}

/**
 * One move of money, as the query below groups it: by way of paying,
 * the drawer session and register it moved at, and who moved it.
 */
export interface MoneyMove {
  method: string;
  sessionId: string | null;
  registerId: string | null;
  userId: string | null;
  /** Money in (`in`) or back out (`out`). */
  direction: "in" | "out";
  amount: number;
  count: number;
}

/**
 * Every move of money over a window. `tillOnly` (Sales History) keeps what
 * moved at a register: till sales' tenders, receipts taken at the counter,
 * returns taken at a till, and cash paid out of a drawer.
 *
 * Each move carries who took (or paid back) the money and where (Sales
 * History G4), not who rang the sale up: a tender its `collected_by` and
 * `session_id` (else the sale's cashier and register), a receipt its
 * creator and counter, a return its cashier and counter, an exchange
 * paid in cash who paid it and the drawer it left, a void who voided it.
 */
export async function moneyMoves(
  window: Pick<SaleFactWindow, "period" | "timezone" | "locationId" | "tillOnly">,
  viewer: Pick<ReportViewer, "scope">,
): Promise<MoneyMove[]> {
  const { start, end } = periodInstants(window.period, window.timezone);
  // The branches (and the till's view) only: a register or cashier narrows the money afterwards, by who took it where.
  const narrowedTo = { locationId: window.locationId, tillOnly: window.tillOnly };
  const onSale = windowNarrowing(narrowedTo, viewer, s);
  const onReturn = windowNarrowing(narrowedTo, viewer, r);
  const onReceipt = windowNarrowing(narrowedTo, viewer, c);
  const returnBranchOnly = windowNarrowing({ locationId: window.locationId }, viewer, r);
  const inPeriod = (column: string) => sql`${sql.raw(column)} >= ${start} and ${sql.raw(column)} < ${end}`;
  // Each part is grouped by way of paying, drawer session, register and who moved the money; `part` keeps them in this order.
  const { rows } = await getDb().execute<{
    part: number;
    direction: MoneyMove["direction"];
    method: string | null;
    session_id: string | null;
    register_id: string | null;
    user_id: string | null;
    amount: string;
    count: string;
  }>(sql`
    select * from (
      -- A sale voided in its own period took nothing; one voided later gives its money back below, on the void's day.
      select 1 as part, 'in' as direction, t.method, t.session_id, s.register_id, coalesce(t.collected_by, s.cashier_id) as user_id,
        sum(t.amount) as amount, count(*) as count
      from sales s
      join sale_tenders t on t.sale_id = s.id
      where ${onSale} and ${keptSales(start, end, { soldBefore: true })} and ${inPeriod("t.collected_at")}
      group by t.method, t.session_id, s.register_id, coalesce(t.collected_by, s.cashier_id)

      -- G2's customer receipts: money paid on credit sales (and advances), at the branch that took it.
      union all
      select 2, 'in', c.method, c.register_session_id, c.register_id, c.created_by_user_id, sum(c.amount), count(*)
      from customer_receipts c
      where ${onReceipt} and ${inPeriod("c.received_at")}
      group by c.method, c.register_session_id, c.register_id, c.created_by_user_id

      union all
      select 3, 'out', r.refund_method, r.register_session_id, r.register_id, r.cashier_id, sum(r.refund_amount), count(*)
      from sale_returns r
      where ${onReturn} and ${inPeriod("r.returned_at")} and r.refund_amount > 0
      group by r.refund_method, r.register_session_id, r.register_id, r.cashier_id

      union all
      select 4, 'out', b.method, r.register_session_id, r.register_id, r.cashier_id, sum(b.amount), count(*)
      from sale_returns r
      join sale_return_balance_refunds b on b.return_id = r.id
      where ${onReturn} and ${inPeriod("r.returned_at")}
      group by b.method, r.register_session_id, r.register_id, r.cashier_id

      -- A reversed receipt (a bounced cheque, a mistake) gives its money back on the day it is reversed, from whoever took it.
      union all
      select 5, 'out', c.method, c.register_session_id, c.register_id, c.created_by_user_id, sum(c.amount), count(*)
      from customer_receipts c
      where ${onReceipt} and c.status = 'reversed' and ${inPeriod("c.reversed_at")}
      group by c.method, c.register_session_id, c.register_id, c.created_by_user_id

      -- Exchange credit no sale spent, paid out by hand (Q1); one turned into store credit moved no money. The till's view keeps what left a drawer.
      union all
      select 6, 'out', 'cash', x.register_session_id, null, x.by, sum(x.amount), count(*)
      from sale_returns r
      join sale_return_exchange_settlements x on x.return_id = r.id
      where ${returnBranchOnly} and x.kind = 'cash' and ${inPeriod("x.at")}${window.tillOnly ? sql` and x.register_session_id is not null` : sql``}
      group by x.register_session_id, x.by

      -- A sale rung up before the period and voided in it: each payment it took goes back by its own way of paying.
      union all
      select 7, 'out', t.method, null, s.register_id, coalesce(s.voided_by, s.cashier_id), sum(t.amount), count(*)
      from sales s
      join sale_tenders t on t.sale_id = s.id
      where ${onSale} and s.status = 'voided' and ${inPeriod("s.voided_at")} and s.sold_at < ${start}
      group by t.method, s.register_id, coalesce(s.voided_by, s.cashier_id)
    ) moves
    order by part`);
  return rows.map((row) => ({
    method: row.method || "manual",
    sessionId: row.session_id ?? null,
    registerId: row.register_id ?? null,
    userId: row.user_id ?? null,
    direction: row.direction,
    amount: Number(row.amount),
    count: Number(row.count),
  }));
}

/** The money in and out by way of paying over a window, largest intake first (`tillOnly`: moneyMoves). */
export async function moneyByTender(
  window: Pick<SaleFactWindow, "period" | "timezone" | "locationId" | "tillOnly">,
  viewer: Pick<ReportViewer, "scope">,
): Promise<TenderMoney[]> {
  return tenderMoneyOf(await moneyMoves(window, viewer));
}

/** Moves folded by way of paying, largest intake first. */
export function tenderMoneyOf(moves: MoneyMove[]): TenderMoney[] {
  const methods = new Map<string, TenderMoney>();
  for (const move of moves) {
    if (!methods.has(move.method)) methods.set(move.method, { method: move.method, count: 0, collected: 0, refunds: 0, refunded: 0 });
    const entry = methods.get(move.method)!;
    if (move.direction === "in") {
      entry.count += move.count;
      entry.collected += move.amount;
    } else {
      entry.refunds += move.count;
      entry.refunded += move.amount;
    }
  }
  return [...methods.values()].sort((a, b) => b.collected - a.collected);
}

/** What one cashier or one register took and paid back (Sales History G6). */
export interface CounterMoney {
  /** The user or the register; null when the document named none. */
  key: string | null;
  /** Cash in less cash back out. */
  cash: number;
  /** Every other way of paying, in less back out. */
  other: number;
  /** Money in, every way of paying. */
  collected: number;
  /** Money back out, every way of paying. */
  refunded: number;
}

/** Moves folded by who took the money, and by the register: the drawer session's when the move names one, else the document's. */
export function foldMoneyByCounter(
  moves: MoneyMove[],
  registerOfSession: ReadonlyMap<string, string>,
): { byUser: CounterMoney[]; byRegister: CounterMoney[] } {
  const fold = (keyOf: (move: MoneyMove) => string | null) => {
    const rows = new Map<string, CounterMoney>();
    for (const move of moves) {
      const key = keyOf(move);
      if (!rows.has(key ?? "")) rows.set(key ?? "", { key, cash: 0, other: 0, collected: 0, refunded: 0 });
      const row = rows.get(key ?? "")!;
      const signed = move.direction === "in" ? move.amount : -move.amount;
      if (move.method === "cash") row.cash += signed;
      else row.other += signed;
      if (move.direction === "in") row.collected += move.amount;
      else row.refunded += move.amount;
    }
    return [...rows.values()].sort((a, b) => b.collected - b.refunded - (a.collected - a.refunded));
  };
  return {
    byUser: fold((move) => move.userId),
    byRegister: fold((move) => registerOfMove(move, registerOfSession)),
  };
}

/** The register a move happened at: its drawer session's when it names one, else the document's. */
export function registerOfMove(move: Pick<MoneyMove, "sessionId" | "registerId">, registerOfSession: ReadonlyMap<string, string>): string | null {
  return (move.sessionId ? registerOfSession.get(move.sessionId) : undefined) ?? move.registerId;
}

/** The register of each drawer session the moves name, looked up once. */
export async function sessionRegisters(moves: MoneyMove[]): Promise<Map<string, string>> {
  const sessionIds = [...new Set(moves.map((move) => move.sessionId))].filter((value): value is string => Boolean(value && isValidId(value)));
  const sessions = sessionIds.length
    ? await getDb()
        .select({ _id: registerSessions._id, registerId: registerSessions.registerId })
        .from(registerSessions)
        .where(inArray(registerSessions._id, sessionIds.map((id) => id.toLowerCase())))
    : [];
  return new Map(sessions.map((session) => [String(session._id), String(session.registerId)]));
}

/** The money by who took it and by the register it moved at (Sales History G4, G6). */
export async function moneyByCounter(moves: MoneyMove[]): Promise<{ byUser: CounterMoney[]; byRegister: CounterMoney[] }> {
  return foldMoneyByCounter(moves, await sessionRegisters(moves));
}

export const salesByTender = defineReport({
  key: "sales-by-tender",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const methods = await moneyByTender({ period: input.period!, timezone: clock.timezone, locationId: input.locationId }, viewer);
    const money = (value: number) => quantizeToCurrency(value, clock.currency);
    const known = TENDER_KINDS as readonly string[];
    const rows: ReportRow[] = methods
      .map(({ method, ...entry }) => ({
        cells: {
          tender: known.includes(method) ? `pos.tenders.${method}` : `reports.values.refund_${method}`,
          payments: entry.count,
          collected: money(entry.collected),
          refunds: entry.refunds,
          refunded: money(entry.refunded),
          netCollected: money(entry.collected - entry.refunded),
        },
        translate: ["tender"],
      }))
      .sort((a, b) => Number(b.cells.collected) - Number(a.cells.collected));
    const sum = (key: string) => rows.reduce((total, row) => total + Number(row.cells[key] ?? 0), 0);
    return {
      ...resultFrame("sales-by-tender", input, viewer, clock),
      columns: [
        { key: "tender", kind: "text" },
        { key: "payments", kind: "number" },
        { key: "collected", kind: "money" },
        { key: "refunds", kind: "number" },
        { key: "refunded", kind: "money" },
        { key: "netCollected", kind: "money" },
      ],
      rows: rows.slice(0, input.limit),
      totals: {
        payments: sum("payments"),
        collected: money(sum("collected")),
        refunds: sum("refunds"),
        refunded: money(sum("refunded")),
        netCollected: money(sum("netCollected")),
      },
      notes: [{ key: "reports.notes.tenders" }],
      totalRows: rows.length,
    };
  },
});
