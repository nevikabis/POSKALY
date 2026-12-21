import { quantizeToCurrency } from "@/lib/intl/money";
import { safeFilename, type ExportRow, type ReportDocument } from "@/lib/exports/report-document";
import { formatDay } from "@/lib/exports/report-html";
import type { AccountType } from "@/lib/accounting/account-types";
import type { GeneralLedger, JournalRow } from "@/lib/accounting/journal-read";
import type { TrialBalance, TrialBalanceRow } from "@/lib/accounting/trial-balance";
import type { DocumentContext } from "@/lib/accounting/statements/statement-documents";
import { accountLabel, sourceLabel, textOf } from "@/lib/accounting/statements/statement-text";

/**
 * The books' own screens as files (G12): the trial balance, an account's
 * general ledger and the journal list, laid out from the very result the
 * screen renders, in the words it uses. Pure, as the statements' presenters
 * (statement-documents.ts): the route passes the reader's translator.
 */

const TYPE_FALLBACK: Record<AccountType, string> = {
  asset: "Asset",
  liability: "Liability",
  equity: "Equity",
  income: "Income",
  expense: "Expense",
};

function commonMeta(ctx: DocumentContext, currency: string) {
  return [
    { label: textOf(ctx.t, "accounting.statements.branch"), value: ctx.branchName || textOf(ctx.t, "accounting.statements.allBranches") },
    { label: textOf(ctx.t, "accounting.statements.currency"), value: currency },
  ];
}

const footer = (ctx: DocumentContext) => textOf(ctx.t, "accounting.statements.generatedAt", { when: ctx.generatedAt });

export interface TrialBalanceFile {
  trialBalance: TrialBalance;
  asOf: string;
  from: string | null;
  locationId: string | null;
  byLocation: boolean;
  /** A viewer limited to some branches: only their lines are counted. */
  scoped: boolean;
  /** Branch names by id, for the sections of `byLocation`. */
  branchNames: Record<string, string>;
}

/** Each account's net debit or credit, as the screen shows it, with the totals under them. */
export function trialBalanceDocument(file: TrialBalanceFile, ctx: DocumentContext): ReportDocument {
  const { t } = ctx;
  const { trialBalance: tb } = file;
  const q = (value: number) => quantizeToCurrency(value, tb.currency);
  const columns = [
    { key: "code", label: t("accounting.accounts.code", "Code") },
    { key: "account", label: t("accounting.journal.account", "Account") },
    { key: "type", label: t("accounting.accounts.type", "Type") },
    { key: "debit", label: t("accounting.journal.debit", "Debit"), kind: "money" as const },
    { key: "credit", label: t("accounting.journal.credit", "Credit"), kind: "money" as const },
  ];
  const rowsOf = (rows: TrialBalanceRow[]): ExportRow[] => {
    let debit = 0;
    let credit = 0;
    const out: ExportRow[] = rows.map((row) => {
      const net = q(row.debit - row.credit);
      if (net > 0) debit += net;
      else credit -= net;
      return {
        cells: {
          code: row.code,
          account: accountLabel(t, row),
          type: t(`accounting.types.${row.type}`, TYPE_FALLBACK[row.type]),
          debit: net > 0 ? net : null,
          credit: net < 0 ? -net : null,
        },
      };
    });
    out.push({ style: "total", cells: { account: t("accounting.journal.total", "Total"), debit: q(debit), credit: q(credit) } });
    return out;
  };

  const groups = file.byLocation
    ? [...new Set(tb.rows.map((row) => row.locationId ?? ""))].map((id) => ({
        title: id ? (file.branchNames[id] ?? id) : t("accounting.manual.noBranch", "The whole business"),
        rows: tb.rows.filter((row) => (row.locationId ?? "") === id),
      }))
    : [{ title: undefined, rows: tb.rows }];
  const partial = file.scoped || Boolean(file.locationId);
  const note = partial
    ? textOf(t, "accounting.statements.partial", {
        scope: textOf(t, file.locationId ? "accounting.statements.partialBranch" : "accounting.statements.partialScope"),
      })
    : !file.byLocation && !tb.balanced
      ? t("accounting.trialBalance.unbalanced", "Does not balance")
      : undefined;

  return {
    title: t("accounting.trialBalance.title", "Trial balance"),
    business: ctx.businessName,
    meta: [
      file.from
        ? { label: textOf(t, "accounting.statements.period"), value: `${formatDay(file.from, ctx.locale)} – ${formatDay(file.asOf, ctx.locale)}` }
        : { label: t("accounting.trialBalance.asOfLabel", "As of"), value: formatDay(file.asOf, ctx.locale) },
      ...commonMeta(ctx, tb.currency),
    ],
    currency: tb.currency,
    locale: ctx.locale,
    direction: ctx.direction,
    sections: groups.map((group, index) => ({
      ...(group.title ? { title: group.title } : {}),
      columns,
      indentKey: "account",
      rows: group.rows.length > 0 ? rowsOf(group.rows) : [{ style: "note", cells: { code: t("accounting.trialBalance.empty", "Nothing has been posted yet") } }],
      ...(note && index === groups.length - 1 ? { note } : {}),
    })),
    footer: footer(ctx),
    filename: safeFilename(`trial-balance-${file.from ? `${file.from}-` : ""}${file.asOf}`),
  };
}

/** One account's lines in a period, from what it brought forward to what it carries forward. */
export function generalLedgerDocument(ledger: GeneralLedger, ctx: DocumentContext): ReportDocument {
  const { t } = ctx;
  const period =
    ledger.from && ledger.to
      ? t("accounting.ledger.period", "{from} to {to}", { from: formatDay(ledger.from, ctx.locale), to: formatDay(ledger.to, ctx.locale) })
      : ledger.to
        ? `${t("accounting.ledger.allTime", "All time")} – ${formatDay(ledger.to, ctx.locale)}`
        : t("accounting.ledger.allTime", "All time");
  return {
    title: t("accounting.ledger.title", "General ledger"),
    business: ctx.businessName,
    meta: [
      { label: t("accounting.journal.account", "Account"), value: `${ledger.account.code} ${accountLabel(t, ledger.account)}` },
      { label: textOf(t, "accounting.statements.period"), value: period },
      ...commonMeta(ctx, ledger.currency),
    ],
    currency: ledger.currency,
    locale: ctx.locale,
    direction: ctx.direction,
    sections: [
      {
        columns: [
          { key: "day", label: t("accounting.journals.date", "Date"), kind: "day" },
          { key: "journal", label: textOf(t, "accounting.statements.cashBook.journal") },
          { key: "document", label: t("accounting.journals.source", "Source") },
          { key: "memo", label: t("accounting.journals.memo", "Memo") },
          { key: "debit", label: t("accounting.journal.debit", "Debit"), kind: "money" },
          { key: "credit", label: t("accounting.journal.credit", "Credit"), kind: "money" },
          { key: "balance", label: textOf(t, "accounting.statements.cashBook.balance"), kind: "money" },
        ],
        rows: [
          { style: "subtotal", cells: { day: ledger.from, memo: t("accounting.ledger.opening", "Brought forward"), balance: ledger.opening } },
          ...ledger.rows.map((row) => ({
            cells: {
              day: row.day,
              journal: row.number,
              document: [sourceLabel(t, row.source.kind), row.source.ref].filter(Boolean).join(" "),
              memo: row.lineMemo || row.memo,
              debit: row.debit || null,
              credit: row.credit || null,
              balance: row.balance,
            },
          })),
          {
            style: "total",
            cells: { day: ledger.to, memo: t("accounting.ledger.closing", "Carried forward"), debit: ledger.totals.debit, credit: ledger.totals.credit, balance: ledger.closing },
          },
        ],
      },
    ],
    footer: footer(ctx),
    filename: safeFilename(`general-ledger-${ledger.account.code}-${ledger.from ?? "start"}-${ledger.to ?? "today"}`),
  };
}

/** The journal list as filtered on the screen, newest first. */
export function journalListDocument(items: JournalRow[], ctx: DocumentContext, currency: string): ReportDocument {
  const { t } = ctx;
  return {
    title: t("accounting.journals.title", "Journals"),
    business: ctx.businessName,
    meta: commonMeta(ctx, currency),
    currency,
    locale: ctx.locale,
    direction: ctx.direction,
    sections: [
      {
        columns: [
          { key: "number", label: t("accounting.journals.number", "Number") },
          { key: "day", label: t("accounting.journals.date", "Date"), kind: "day" },
          { key: "source", label: t("accounting.journals.source", "Source") },
          { key: "memo", label: t("accounting.journals.memo", "Memo") },
          { key: "amount", label: t("accounting.journals.amount", "Amount"), kind: "money" },
        ],
        rows: items.map((row) => ({
          cells: {
            number: row.number,
            day: row.day,
            source: [
              [sourceLabel(t, row.source.kind), row.source.ref].filter(Boolean).join(" "),
              row.reversal ? t("accounting.journals.reversal", "Reversal") : "",
            ]
              .filter(Boolean)
              .join(" · "),
            memo: [row.memo, row.redirectedFrom ? t("accounting.journals.redirectedShort", "for {period}", { period: row.redirectedFrom }) : ""]
              .filter(Boolean)
              .join(" · "),
            amount: row.amount,
          },
        })),
      },
    ],
    footer: footer(ctx),
    filename: safeFilename("journals"),
  };
}
