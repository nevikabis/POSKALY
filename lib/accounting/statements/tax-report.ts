import "server-only";

import { and, eq, inArray, sql } from "drizzle-orm";
import type { LocationScope } from "@/lib/access/scope";
import { allocateMoney, quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import {
  expenses as expensesTable,
  journalLines,
  ledgerAccounts,
  purchaseReturns as purchaseReturnsTable,
  saleReturns as saleReturnsTable,
  sales as salesTable,
  supplierBills,
} from "@/lib/pg/schema";
import { readPurchaseReturns, readSupplierBills, type PurchaseReturnRecord, type SupplierBillRecord } from "@/lib/purchasing/purchase-records";
import { saleReturnsOf, salesOf, type SaleRecord, type SaleReturnRecord } from "@/lib/sales/sale-record";
import { systemAccount } from "@/lib/accounting/accounts";
import type { JournalSourceKind } from "@/lib/accounting/journal-sources";
import { monthsBetween } from "@/lib/accounting/statements/statement-period";
import { branchFilter, statementContext } from "@/lib/accounting/statements/statement-context";
import { branchCondition } from "@/lib/reports/report-context";
import {
  billTaxSplit,
  purchaseReturnTaxSplit,
  saleReturnTaxSplit,
  saleTaxSplit,
  splitJournalTax,
  type RateAmount,
} from "@/lib/accounting/statements/tax-split";

/**
 * The tax report (PLAN §2.1 Tax, §4.7): output tax (sales and their returns)
 * and input tax (supplier bills and purchase returns) by month and by rate,
 * and the difference owed onward; the sales made without tax under an
 * exemption, listed.
 *
 * **The journals are the figures.** Which documents count, in which month,
 * and for how much tax is read from the journal lines on `output_tax_payable`
 * and `input_tax_receivable` in the period (a void's reversal and a
 * rebuild's lines included, a journal moved out of a closed month counted
 * where it landed). The documents' tax snapshots only split each journal's
 * amount by rate (tax-split.ts), so every rate adds up to the journals and
 * the report's totals equal the tax accounts' movement to the cent; anything
 * the snapshots cannot place (rounding, a manual journal) is shown as
 * "not by rate".
 *
 * Not a tax return: thresholds, registration and the form are the
 * accountant's; these are the totals to hand them.
 *
 * 2026-10-26 tax review: an expense's input tax splits by its own snapshot
 * (G13); a reverse-charge bill moves output and input tax alike (G17, its
 * snapshot splits both); a tax settlement (G15) moves the accounts without
 * being tax charged, so it is left out of the figures and counted apart
 * (`settled`); the net sales are also told by how their groups are reported
 * (G8, `treatments`), and the tax held back from suppliers is totalled (G16,
 * `withholding`).
 */

export interface TaxRateRow extends RateAmount {
  /** Journals behind the row. */
  journals: number;
}

export interface TaxMonthRow extends TaxRateRow {
  month: string;
}

export interface TaxSide {
  /** Every month together, by rate. */
  byRate: TaxRateRow[];
  /** By month and rate. */
  byMonth: TaxMonthRow[];
  /** Tax no snapshot places at a rate (rounding, a hand-typed journal). */
  unallocated: number;
  unallocatedByMonth: Record<string, number>;
  /** Σ byRate + unallocated = the tax account's movement in the period. */
  total: number;
  /** Journals whose amount was shared over the rates rather than taken from the snapshot. */
  scaledJournals: number;
}

/** The sale itself, a reversal of it (its void, or a rebuild), or goods taken back. */
export type ExemptKind = "sale" | "reversal" | "return";

export interface ExemptSaleRow {
  journalId: string;
  journalNumber: string;
  day: string;
  kind: ExemptKind;
  saleId: string;
  saleNumber: string;
  customerName: string;
  reason: string;
  reference: string;
  /** "customer" (the customer is tax exempt) or "manual" (a cashier's exemption). */
  source: "customer" | "manual";
  locationId: string | null;
  /** Net sales the journal booked without tax (a void or a return, below zero). */
  amount: number;
}

/** G8: net sales by how their tax groups are reported, plus sales sold tax-free (`exempt_sale`) and lines with no group (`no_group`). */
export type TreatmentBucket = "standard" | "zero_rated" | "exempt" | "out_of_scope" | "exempt_sale" | "no_group";

export interface TaxReport {
  currency: string;
  from: string;
  to: string;
  locationId: string | null;
  partial: boolean;
  months: string[];
  output: TaxSide;
  input: TaxSide;
  /** output − input: owed onward when positive, reclaimable when negative. */
  net: number;
  monthly: Array<{ month: string; output: number; input: number; net: number }>;
  exempt: { rows: ExemptSaleRow[]; total: number };
  /** G8: the period's net sales by treatment (returns and voids taken off). */
  treatments?: Array<{ treatment: TreatmentBucket; amount: number }>;
  /** G15: what tax settlements in the period moved, left out of `output`, `input` and `net`. */
  settled?: { output: number; input: number; withholding: number; journals: number };
  /** G16: the tax held back from suppliers' payments in the period (reversals taken off). */
  withholding?: { total: number; journals: number };
}

interface JournalTax {
  _id: string;
  number: string;
  day: string;
  period: string;
  key: string;
  kind: JournalSourceKind;
  sourceId: string | null;
  locationId: string | null;
  output: number;
  input: number;
  revenue: number;
  withholding: number;
}

/**
 * The documents behind the journals, read in batches of BATCH ids, PARALLEL at a
 * time. One batch of 500 after another took 100 round trips for a month of 50 000
 * sales: 11 s on the perf rig, the database 85 ms away (Q1). Ten 5 000-id reads, four
 * at a time, take three round trips.
 */
const BATCH = 5000;
const PARALLEL = 4;

async function inBatches<T>(ids: string[], load: (batch: string[]) => Promise<T[]>): Promise<T[]> {
  const batches: string[][] = [];
  for (let start = 0; start < ids.length; start += BATCH) batches.push(ids.slice(start, start + BATCH));
  const out: T[] = [];
  for (let start = 0; start < batches.length; start += PARALLEL) {
    for (const rows of await Promise.all(batches.slice(start, start + PARALLEL).map(load))) out.push(...rows);
  }
  return out;
}

const uniqueIds = (values: Array<string | null | undefined>) => [...new Set(values.filter((value): value is string => Boolean(value)))];

function emptySide(): TaxSide {
  return { byRate: [], byMonth: [], unallocated: 0, unallocatedByMonth: {}, total: 0, scaledJournals: 0 };
}

export async function taxReport(scope: LocationScope, query: { from: string; to: string; locationId?: string | null }): Promise<TaxReport> {
  const { currency } = await statementContext();
  const q = (value: number) => quantizeToCurrency(value, currency);
  const locationId = branchFilter(query.locationId);
  const db = getDb();
  const [output, input, withheldAccount] = await Promise.all([
    systemAccount("output_tax_payable"),
    systemAccount("input_tax_receivable"),
    systemAccount("withholding_tax_payable"),
  ]);
  const revenueIds = (
    await db
      .select({ _id: ledgerAccounts._id })
      .from(ledgerAccounts)
      .where(and(eq(ledgerAccounts.type, "income"), inArray(ledgerAccounts.subtype, ["sales", "contra_sales"])))
  ).map((row) => row._id);

  // The lines the viewer may see: their branches (G1's scope rule), or the branch asked for.
  const branches = branchCondition(scope, locationId, journalLines.locationId) ?? sql`true`;
  const watched = [output.id, input.id, withheldAccount.id, ...revenueIds];
  const amountOn = (ids: string[], side: "credit" | "debit") =>
    ids.length === 0
      ? sql`0`
      : sql`coalesce(sum(case when ${inArray(journalLines.accountId, ids)} then ${side === "credit" ? sql`journal_lines.credit - journal_lines.debit` : sql`journal_lines.debit - journal_lines.credit`} else 0 end), 0)`;
  const { rows: found } = await db.execute<{
    id: string;
    number: string;
    day: string;
    period: string;
    key: string;
    kind: JournalSourceKind;
    source_id: string | null;
    location_id: string | null;
    output: string;
    input: string;
    revenue: string;
    withholding: string;
  }>(sql`
    select journals.id, journals.number, to_char(journals.day, 'YYYY-MM-DD') as day, journals.period, journals.key,
      journals.source_kind as kind, journals.source_id,
      -- The first of the journal's lines watched, in its order.
      (array_agg(journal_lines.location_id order by journal_lines.position))[1] as location_id,
      ${amountOn([output.id], "credit")} as output,
      ${amountOn([input.id], "debit")} as input,
      ${amountOn(revenueIds, "credit")} as revenue,
      ${amountOn([withheldAccount.id], "credit")} as withholding
    from journal_lines join journals on journals.id = journal_lines.journal_id
    where journal_lines.day >= ${query.from} and journal_lines.day <= ${query.to}
      and ${inArray(journalLines.accountId, watched)} and ${branches}
    group by journals.id
    order by journals.day, journals.id collate "C"`);
  const journals: JournalTax[] = found.map((row) => ({
    _id: row.id,
    number: row.number,
    day: row.day,
    period: row.period,
    key: row.key,
    kind: row.kind,
    sourceId: row.source_id ?? null,
    locationId: row.location_id ?? null,
    output: q(Number(row.output)),
    input: q(Number(row.input)),
    revenue: q(Number(row.revenue)),
    withholding: q(Number(row.withholding)),
  }));

  // The documents behind them, read only for their snapshots and exemption.
  const idsOf = (kind: JournalSourceKind) => uniqueIds(journals.filter((row) => row.kind === kind).map((row) => row.sourceId));
  const readSales = (batch: string[]) => db.select().from(salesTable).where(inArray(salesTable._id, batch)).then((rows) => salesOf(rows, db));
  const sales = new Map<string, SaleRecord>((await inBatches(idsOf("sale"), readSales)).map((sale) => [sale._id, sale]));
  const returns = new Map<string, SaleReturnRecord>(
    (
      await inBatches(idsOf("sale_return"), (batch) =>
        db.select().from(saleReturnsTable).where(inArray(saleReturnsTable._id, batch)).then((rows) => saleReturnsOf(rows, db)),
      )
    ).map((ret) => [ret._id, ret]),
  );
  // A return's sale, for its lines' components and whether it was exempt.
  const missingSales = uniqueIds([...returns.values()].map((ret) => ret.saleId)).filter((id) => !sales.has(id));
  for (const sale of await inBatches(missingSales, readSales)) sales.set(sale._id, sale);
  const bills = new Map<string, SupplierBillRecord>(
    (await inBatches(idsOf("supplier_bill"), (batch) => readSupplierBills(db, inArray(supplierBills._id, batch)))).map((bill) => [bill._id, bill]),
  );
  const purchaseReturns = new Map<string, PurchaseReturnRecord>(
    (await inBatches(idsOf("purchase_return"), (batch) => readPurchaseReturns(db, inArray(purchaseReturnsTable._id, batch)))).map((ret) => [ret._id, ret]),
  );
  // G13: an expense's input tax splits by its own snapshot.
  const expenseTax = new Map<string, RateAmount[]>(
    (
      await inBatches(idsOf("expense"), (batch) =>
        db.select({ _id: expensesTable._id, tax: expensesTable.tax }).from(expensesTable).where(inArray(expensesTable._id, batch)),
      )
    ).map((row) => [row._id, billTaxSplit((row.tax?.components ?? []) as never, currency)]),
  );
  const billLineIds = uniqueIds([...purchaseReturns.values()].flatMap((ret) => ret.lines.flatMap((line) => (line.billed ?? []).map((part) => part.billId))));
  const billLines = new Map<string, { quantity: number; tax?: { components?: RateAmount[] } | null }>();
  for (const bill of await inBatches(billLineIds, (batch) => readSupplierBills(db, inArray(supplierBills._id, batch)))) {
    for (const line of bill.lines ?? []) billLines.set(line._id, { quantity: line.quantity, tax: line.tax as never });
  }

  const snapshots = new Map<string, RateAmount[]>();
  const snapshotOf = (row: JournalTax): RateAmount[] => {
    const id = row.sourceId ?? "";
    const cacheKey = `${row.kind}:${id}`;
    const cached = snapshots.get(cacheKey);
    if (cached) return cached;
    let split: RateAmount[] = [];
    if (row.kind === "sale") {
      const sale = sales.get(id);
      if (sale) split = saleTaxSplit(sale.lines as never, currency);
    } else if (row.kind === "sale_return") {
      const ret = returns.get(id);
      const sale = ret ? sales.get(ret.saleId) : undefined;
      if (ret && sale) {
        split = saleReturnTaxSplit(ret.lines, new Map(sale.lines.map((line) => [line._id, { qty: line.qty, tax: line.tax as never }])), currency);
      }
    } else if (row.kind === "supplier_bill") {
      const bill = bills.get(id);
      if (bill) split = billTaxSplit(bill.byRate as never, currency);
    } else if (row.kind === "purchase_return") {
      const ret = purchaseReturns.get(id);
      if (ret) split = purchaseReturnTaxSplit(ret.lines.flatMap((line) => line.billed ?? []), billLines, currency);
    } else if (row.kind === "expense") {
      split = expenseTax.get(id) ?? [];
    }
    snapshots.set(cacheKey, split);
    return split;
  };

  const months = monthsBetween(query.from, query.to);
  const sides = { output: emptySide(), input: emptySide() };
  const monthRows = { output: new Map<string, TaxMonthRow>(), input: new Map<string, TaxMonthRow>() };
  const exemptRows: ExemptSaleRow[] = [];
  const settled = { output: 0, input: 0, withholding: 0, journals: 0 };
  const withholding = { total: 0, journals: 0 };
  const treatments = new Map<TreatmentBucket, number>();
  const addTreatment = (bucket: TreatmentBucket, amount: number) => treatments.set(bucket, q((treatments.get(bucket) ?? 0) + amount));

  for (const row of journals) {
    // G15: a settlement clears the accounts; it is no tax charged or reclaimed.
    if (row.kind === "tax_settlement") {
      settled.output = q(settled.output - row.output);
      settled.input = q(settled.input - row.input);
      settled.withholding = q(settled.withholding - row.withholding);
      settled.journals += 1;
      continue;
    }
    if (row.withholding !== 0) {
      withholding.total = q(withholding.total + row.withholding);
      withholding.journals += 1;
    }
    for (const side of ["output", "input"] as const) {
      const amount = row[side];
      if (amount === 0) continue;
      const target = sides[side];
      const split = splitJournalTax(amount, snapshotOf(row), currency);
      if (split.scaled) target.scaledJournals += 1;
      if (split.unallocated !== 0) {
        target.unallocated = q(target.unallocated + split.unallocated);
        target.unallocatedByMonth[row.period] = q((target.unallocatedByMonth[row.period] ?? 0) + split.unallocated);
      }
      for (const rate of split.rows) {
        const key = `${row.period}|${rate.rateId}`;
        const existing = monthRows[side].get(key) ?? { ...rate, month: row.period, taxable: 0, tax: 0, journals: 0 };
        existing.taxable = q(existing.taxable + rate.taxable);
        existing.tax = q(existing.tax + rate.tax);
        existing.journals += 1;
        monthRows[side].set(key, existing);
      }
      target.total = q(target.total + amount);
    }

    // A sale made under an exemption: the net sales its journal booked (a void and a return take theirs back).
    if (row.revenue !== 0 && (row.kind === "sale" || row.kind === "sale_return")) {
      const ret = row.kind === "sale_return" ? returns.get(String(row.sourceId)) : undefined;
      const sale = row.kind === "sale" ? sales.get(String(row.sourceId)) : ret ? sales.get(ret.saleId) : undefined;
      const exemption = sale?.taxExemption;
      // G8: the journal's net sales shared over its lines by how their groups are reported.
      if (sale) {
        if (exemption) addTreatment("exempt_sale", row.revenue);
        else {
          const weights = ret
            ? ret.lines.map((line) => {
                const saleLine = sale.lines.find((entry) => entry._id === line.saleLineId);
                return { bucket: bucketOf(saleLine), weight: Math.abs(Number(line.amount) || 0) };
              })
            : sale.lines
                .filter((line) => line.kind !== "gift_card")
                .map((line) => ({ bucket: bucketOf(line), weight: Math.abs(line.tax ? line.tax.taxable : line.amount - (line.saleDiscount || 0)) }));
          const shares = shareBy(row.revenue, weights.map((entry) => entry.weight), currency);
          weights.forEach((entry, index) => addTreatment(entry.bucket, shares[index] ?? 0));
        }
      }
      // Only a sale's own journal, its void and its returns: a balance collected later books no revenue.
      if (sale && exemption) {
        const kind: ExemptKind = row.kind === "sale_return" ? "return" : row.key.startsWith("reversal:") ? "reversal" : "sale";
        exemptRows.push({
          journalId: row._id,
          journalNumber: row.number,
          day: row.day,
          kind,
          saleId: sale._id,
          saleNumber: sale.number,
          customerName: sale.customerName ?? "",
          reason: exemption.reason,
          reference: exemption.reference ?? "",
          source: exemption.source,
          locationId: row.locationId,
          amount: row.revenue,
        });
      }
    }
  }

  for (const side of ["output", "input"] as const) {
    const target = sides[side];
    target.byMonth = [...monthRows[side].values()].sort((a, b) => a.month.localeCompare(b.month) || b.rate - a.rate || a.name.localeCompare(b.name));
    const byRate = new Map<string, TaxRateRow>();
    for (const row of target.byMonth) {
      const { month: _month, ...rate } = row;
      void _month;
      const existing = byRate.get(row.rateId) ?? { ...rate, taxable: 0, tax: 0, journals: 0 };
      existing.taxable = q(existing.taxable + row.taxable);
      existing.tax = q(existing.tax + row.tax);
      existing.journals += row.journals;
      byRate.set(row.rateId, existing);
    }
    target.byRate = [...byRate.values()].sort((a, b) => b.rate - a.rate || a.name.localeCompare(b.name));
  }

  const monthly = months.map((month) => {
    const out = q(
      sides.output.byMonth.filter((row) => row.month === month).reduce((sum, row) => sum + row.tax, 0) +
        (sides.output.unallocatedByMonth[month] ?? 0),
    );
    const inp = q(
      sides.input.byMonth.filter((row) => row.month === month).reduce((sum, row) => sum + row.tax, 0) +
        (sides.input.unallocatedByMonth[month] ?? 0),
    );
    return { month, output: out, input: inp, net: q(out - inp) };
  });

  return {
    currency,
    from: query.from,
    to: query.to,
    locationId,
    partial: scope.locationIds !== null || Boolean(locationId),
    months,
    output: sides.output,
    input: sides.input,
    net: q(sides.output.total - sides.input.total),
    monthly,
    exempt: { rows: exemptRows, total: q(exemptRows.reduce((sum, row) => sum + row.amount, 0)) },
    treatments: TREATMENT_ORDER.filter((bucket) => (treatments.get(bucket) ?? 0) !== 0).map((bucket) => ({ treatment: bucket, amount: treatments.get(bucket)! })),
    settled,
    withholding,
  };
}

const TREATMENT_ORDER: readonly TreatmentBucket[] = ["standard", "zero_rated", "exempt", "out_of_scope", "exempt_sale", "no_group"];

/** G8: a sale line's bucket: its treatment as sold; a group but no treatment (sold before G8) is standard; no group at all, `no_group`. */
function bucketOf(line: { taxGroupId?: string | null; taxTreatment?: string | null } | undefined): TreatmentBucket {
  if (!line?.taxGroupId) return "no_group";
  const treatment = line.taxTreatment ?? "standard";
  return (TREATMENT_ORDER as readonly string[]).includes(treatment) ? (treatment as TreatmentBucket) : "standard";
}

/** `amount` shared by `weights` in what the currency can hold; all of it to the first when no weight is above zero. */
function shareBy(amount: number, weights: number[], currency: string): number[] {
  if (weights.length === 0) return [];
  if (weights.every((weight) => !(weight > 0))) return weights.map((_, index) => (index === 0 ? amount : 0));
  const sign = amount < 0 ? -1 : 1;
  return allocateMoney(Math.abs(amount), weights, currency).map((share) => sign * share);
}
