import type { ExportRow, ReportDocument } from "@/lib/exports/report-document";
import { formatDay } from "@/lib/exports/report-html";
import { AGING_BUCKETS, type AgingAmounts } from "@/lib/accounting/aging";
import type { CustomerStatement, ReceivablesAging } from "@/lib/receivables/statements";
import type { PayablesAging, SupplierStatement } from "@/lib/payables/statements";
import type { DocumentContext } from "@/lib/accounting/statements/statement-documents";
import { textOf, type StatementTextKey } from "@/lib/accounting/statements/statement-text";

/**
 * G2's statements and aging as files (report-document.ts): the readers are
 * G2's (lib/receivables/statements.ts, lib/payables/statements.ts), the
 * layout and the CSV/PDF are G3's seam. Pure.
 */

type Side = "receivables" | "payables";

/**
 * G2's buckets (lib/accounting/aging.ts): both sides age from the due date
 * (Money review, C2 item 2: receivables from the sale's day plus the
 * customer's terms), so `current` is not due yet and `d1_30` is 1–30 days
 * past it.
 */
const DUE_BUCKETS: Array<[(typeof AGING_BUCKETS)[number], StatementTextKey]> = [
  ["current", "accounting.statements.aging.notDue"],
  ["d1_30", "accounting.statements.aging.d1_30"],
  ["d31_60", "accounting.statements.aging.d31_60"],
  ["d61_90", "accounting.statements.aging.d61_90"],
  ["over_90", "accounting.statements.aging.over_90"],
];
const BUCKETS: Record<Side, Array<[(typeof AGING_BUCKETS)[number], StatementTextKey]>> = {
  receivables: DUE_BUCKETS,
  payables: [
    ["current", "accounting.statements.aging.notDue"],
    ["d1_30", "accounting.statements.aging.d1_30"],
    ["d31_60", "accounting.statements.aging.d31_60"],
    ["d61_90", "accounting.statements.aging.d61_90"],
    ["over_90", "accounting.statements.aging.over_90"],
  ],
};

function bucketColumns(ctx: DocumentContext, side: Side) {
  return BUCKETS[side].map(([bucket, label]) => ({ key: bucket, label: textOf(ctx.t, label), kind: "money" as const }));
}

const bucketCells = (aging: AgingAmounts) => Object.fromEntries(AGING_BUCKETS.map((bucket) => [bucket, aging[bucket]]));

function meta(ctx: DocumentContext, currency: string, entries: Array<{ label: string; value: string }>) {
  return [
    ...entries,
    { label: textOf(ctx.t, "accounting.statements.branch"), value: ctx.branchName || textOf(ctx.t, "accounting.statements.allBranches") },
    { label: textOf(ctx.t, "accounting.statements.currency"), value: currency },
  ];
}

const footer = (ctx: DocumentContext) => textOf(ctx.t, "accounting.statements.generatedAt", { when: ctx.generatedAt });

export function receivablesAgingDocument(aging: ReceivablesAging, ctx: DocumentContext): ReportDocument {
  const { t } = ctx;
  return {
    // C2 item 1: the as-of day in the title too, as a past day can be asked for.
    title: `${textOf(t, "accounting.statements.aging.receivablesTitle")} — ${formatDay(aging.asOfDay, ctx.locale)}`,
    business: ctx.businessName,
    meta: meta(ctx, aging.currency, [{ label: textOf(t, "accounting.statements.asOf"), value: formatDay(aging.asOfDay, ctx.locale) }]),
    currency: aging.currency,
    locale: ctx.locale,
    direction: ctx.direction,
    sections: [
      {
        columns: [
          { key: "party", label: textOf(t, "accounting.statements.aging.customer") },
          { key: "phone", label: textOf(t, "accounting.statements.aging.phone") },
          ...bucketColumns(ctx, "receivables"),
          { key: "total", label: textOf(t, "accounting.statements.total"), kind: "money" },
          { key: "advance", label: textOf(t, "accounting.statements.aging.advance"), kind: "money" },
          { key: "net", label: textOf(t, "accounting.statements.aging.net"), kind: "money" },
          { key: "oldest", label: textOf(t, "accounting.statements.aging.oldest"), kind: "day" },
        ],
        rows: [
          ...aging.rows.map((row) => ({
            cells: { party: row.customer.name, phone: row.customer.phone, ...bucketCells(row.aging), total: row.aging.total, advance: row.advance, net: row.net, oldest: row.oldestDay },
          })),
          {
            style: "total" as const,
            cells: { party: textOf(t, "accounting.statements.total"), ...bucketCells(aging.totals.aging), total: aging.totals.aging.total, advance: aging.totals.advance, net: aging.totals.net },
          },
        ],
        note: t(
          "receivables.aging.exportHint",
          "Open dues by days past their due day: the sale's day plus the customer's payment terms. An advance is money received and not yet set against a sale.",
        ),
      },
    ],
    footer: footer(ctx),
    filename: `receivables-aging-${aging.asOfDay}`,
  };
}

export function payablesAgingDocument(aging: PayablesAging, ctx: DocumentContext): ReportDocument {
  const { t } = ctx;
  const rows: ExportRow[] = aging.rows.map((row) => ({
    cells: { party: row.supplier.name, code: row.supplier.code, ...bucketCells(row.aging), total: row.aging.total, advance: row.advance, credits: row.credits, net: row.net, oldest: row.oldestDueDay },
  }));
  if (aging.expenses.count > 0) {
    rows.push({ cells: { party: textOf(t, "accounting.statements.aging.unpaidExpenses"), code: String(aging.expenses.count), ...bucketCells(aging.expenses.aging), total: aging.expenses.aging.total, net: aging.expenses.aging.total } });
  }
  rows.push({
    style: "total",
    cells: { party: textOf(t, "accounting.statements.total"), ...bucketCells(aging.totals.aging), total: aging.totals.aging.total, advance: aging.totals.advance, credits: aging.totals.credits, net: aging.totals.net },
  });
  return {
    title: textOf(t, "accounting.statements.aging.payablesTitle"),
    business: ctx.businessName,
    meta: meta(ctx, aging.currency, [{ label: textOf(t, "accounting.statements.asOf"), value: formatDay(aging.asOfDay, ctx.locale) }]),
    currency: aging.currency,
    locale: ctx.locale,
    direction: ctx.direction,
    sections: [
      {
        columns: [
          { key: "party", label: textOf(t, "accounting.statements.aging.supplier") },
          { key: "code", label: textOf(t, "accounting.statements.code") },
          ...bucketColumns(ctx, "payables"),
          { key: "total", label: textOf(t, "accounting.statements.total"), kind: "money" },
          { key: "advance", label: textOf(t, "accounting.statements.aging.advance"), kind: "money" },
          { key: "credits", label: textOf(t, "accounting.statements.aging.credits"), kind: "money" },
          { key: "net", label: textOf(t, "accounting.statements.aging.net"), kind: "money" },
          { key: "oldest", label: textOf(t, "accounting.statements.aging.oldestDue"), kind: "day" },
        ],
        rows,
        note: textOf(t, "accounting.statements.aging.payablesHint"),
      },
    ],
    footer: footer(ctx),
    filename: `payables-aging-${aging.asOfDay}`,
  };
}

function periodValue(ctx: DocumentContext, fromDay: string | null, toDay: string): string {
  return fromDay
    ? `${formatDay(fromDay, ctx.locale)} – ${formatDay(toDay, ctx.locale)}`
    : textOf(ctx.t, "accounting.statements.party.fromStart", { day: formatDay(toDay, ctx.locale) });
}

function agingSection(ctx: DocumentContext, aging: AgingAmounts, extra: Array<{ key: StatementTextKey; amount: number }>, side: Side) {
  return {
    title: textOf(ctx.t, "accounting.statements.party.owedNow"),
    columns: [...bucketColumns(ctx, side), { key: "total", label: textOf(ctx.t, "accounting.statements.total"), kind: "money" as const }, ...extra.map((entry) => ({ key: entry.key, label: textOf(ctx.t, entry.key), kind: "money" as const }))],
    rows: [{ cells: { ...bucketCells(aging), total: aging.total, ...Object.fromEntries(extra.map((entry) => [entry.key, entry.amount])) } }],
  };
}

export function customerStatementDocument(statement: CustomerStatement, ctx: DocumentContext): ReportDocument {
  const { t } = ctx;
  return {
    title: `${textOf(t, "accounting.statements.party.customerTitle")}: ${statement.customer.name}`,
    business: ctx.businessName,
    meta: meta(ctx, statement.currency, [
      { label: textOf(t, "accounting.statements.aging.customer"), value: [statement.customer.name, statement.customer.phone].filter(Boolean).join(" · ") },
      { label: textOf(t, "accounting.statements.period"), value: periodValue(ctx, statement.fromDay, statement.toDay) },
    ]),
    currency: statement.currency,
    locale: ctx.locale,
    direction: ctx.direction,
    sections: [
      {
        columns: [
          { key: "day", label: textOf(t, "accounting.statements.cashBook.day"), kind: "day" },
          { key: "kind", label: textOf(t, "accounting.taxReport.kind") },
          { key: "number", label: textOf(t, "accounting.statements.cashBook.document") },
          { key: "reference", label: textOf(t, "accounting.taxReport.reference") },
          { key: "branch", label: textOf(t, "accounting.statements.branch") },
          { key: "debit", label: textOf(t, "accounting.statements.party.charged"), kind: "money" },
          { key: "credit", label: textOf(t, "accounting.statements.party.paid"), kind: "money" },
          { key: "balance", label: textOf(t, "accounting.statements.cashBook.balance"), kind: "money" },
        ],
        rows: [
          { style: "subtotal", cells: { day: statement.fromDay, kind: textOf(t, "accounting.statements.cashBook.opening"), balance: statement.opening } },
          ...statement.rows.map((row) => ({
            cells: {
              day: row.day,
              kind: textOf(t, `accounting.statements.party.kinds.${row.kind}`),
              number: row.saleNumber && row.saleNumber !== row.number ? `${row.number} (${row.saleNumber})` : row.number,
              reference: row.reference ?? "",
              branch: row.location.name,
              debit: row.debit || null,
              credit: row.credit || null,
              balance: row.balance,
            },
          })),
          {
            style: "total",
            cells: { day: statement.toDay, kind: textOf(t, "accounting.statements.cashBook.closing"), debit: statement.totals.debit, credit: statement.totals.credit, balance: statement.closing },
          },
        ],
      },
      agingSection(ctx, statement.aging, [{ key: "accounting.statements.aging.advance", amount: statement.advance }], "receivables"),
    ],
    footer: footer(ctx),
    filename: `customer-statement-${statement.customer.name}-${statement.toDay}`,
  };
}

export function supplierStatementDocument(statement: SupplierStatement, ctx: DocumentContext): ReportDocument {
  const { t } = ctx;
  return {
    title: `${textOf(t, "accounting.statements.party.supplierTitle")}: ${statement.supplier.name}`,
    business: ctx.businessName,
    meta: meta(ctx, statement.currency, [
      { label: textOf(t, "accounting.statements.aging.supplier"), value: [statement.supplier.name, statement.supplier.code].filter(Boolean).join(" · ") },
      { label: textOf(t, "accounting.statements.period"), value: periodValue(ctx, statement.fromDay, statement.toDay) },
    ]),
    currency: statement.currency,
    locale: ctx.locale,
    direction: ctx.direction,
    sections: [
      {
        columns: [
          { key: "day", label: textOf(t, "accounting.statements.cashBook.day"), kind: "day" },
          { key: "kind", label: textOf(t, "accounting.taxReport.kind") },
          { key: "number", label: textOf(t, "accounting.statements.cashBook.document") },
          { key: "reference", label: textOf(t, "accounting.taxReport.reference") },
          { key: "branch", label: textOf(t, "accounting.statements.branch") },
          { key: "debit", label: textOf(t, "accounting.statements.party.billed"), kind: "money" },
          { key: "credit", label: textOf(t, "accounting.statements.party.paidOrCredited"), kind: "money" },
          { key: "balance", label: textOf(t, "accounting.statements.cashBook.balance"), kind: "money" },
        ],
        rows: [
          { style: "subtotal", cells: { day: statement.fromDay, kind: textOf(t, "accounting.statements.cashBook.opening"), balance: statement.opening } },
          ...statement.rows.map((row) => ({
            cells: {
              day: row.day,
              kind: textOf(t, `accounting.statements.party.kinds.${row.kind}`),
              number: row.number,
              reference: row.reference ?? "",
              branch: row.location.name,
              debit: row.debit || null,
              credit: row.credit || null,
              balance: row.balance,
            },
          })),
          {
            style: "total",
            cells: { day: statement.toDay, kind: textOf(t, "accounting.statements.cashBook.closing"), debit: statement.totals.debit, credit: statement.totals.credit, balance: statement.closing },
          },
        ],
      },
      agingSection(
        ctx,
        statement.aging,
        [
          { key: "accounting.statements.aging.advance", amount: statement.advance },
          { key: "accounting.statements.aging.credits", amount: statement.credits },
        ],
        "payables",
      ),
    ],
    footer: footer(ctx),
    filename: `supplier-statement-${statement.supplier.name}-${statement.toDay}`,
  };
}
