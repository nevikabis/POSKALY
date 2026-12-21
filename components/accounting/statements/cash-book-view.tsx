"use client";

import { ArrowLeft } from "@/components/icons/i/arrow-left";
import Link from "@/components/language/link";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { CashBook } from "@/lib/accounting/statements/cash-book";
import { sourceHref } from "@/lib/accounting/source-links";
import {
  ExportButtons,
  exportParams,
  PartialNote,
  StatementToolbar,
  SumRow,
  useMoney,
  useStatementText,
  type StatementClock,
} from "@/components/accounting/statements/statement-ui";
import type { ProfitAndLossQuery } from "@/components/accounting/statements/profit-and-loss-view";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TableFrame } from "@/components/common/table-frame";

export type CashBookQuery = Omit<ProfitAndLossQuery, "view"> & { account: string; page: number };

/**
 * Accounting → Statements → Cash book: each cash and bank account's
 * balance brought forward, money in, money out and carried forward; an
 * account opens as its book, line by line with what each was against and
 * the running balance.
 */
export function CashBookView({
  book,
  locations,
  query,
  clock,
}: {
  book: CashBook;
  locations: Array<{ _id: string; name: string }>;
  query: CashBookQuery;
  clock: StatementClock;
}) {
  const { text, range, day, account, source } = useStatementText();
  const money = useMoney();
  const base = exportParams(query);
  const href = (params: Record<string, string>) => `/accounting/statements/cash-book?${new URLSearchParams({ ...base, ...params }).toString()}`;
  const detail = book.detail;

  return (
    <PageShell data-testid="cash-book">
      <PageHeader
        title={detail ? `${text("accounting.statements.cashBook.title")} · ${account(detail.account)}` : text("accounting.statements.cashBook.title")}
        description={range(book.from, book.to)}
        actions={
          <ExportButtons endpoint="/api/accounting/statements/cash-book" params={exportParams(query, { account: query.account || undefined })} />
        }
      />
      <StatementToolbar value={query} clock={clock} locations={locations} extraParams={query.account ? { account: query.account } : {}} />

      <TableFrame>
            <TableHeader>
              <TableRow>
                <TableHead className="hidden w-[90px] sm:table-cell">{text("accounting.statements.code")}</TableHead>
                <TableHead>{text("accounting.statements.account")}</TableHead>
                <TableHead className="text-end">{text("accounting.statements.cashBook.opening")}</TableHead>
                <TableHead className="text-end">{text("accounting.statements.cashBook.receipts")}</TableHead>
                <TableHead className="text-end">{text("accounting.statements.cashBook.payments")}</TableHead>
                <TableHead className="text-end">{text("accounting.statements.cashBook.closing")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {book.accounts.map((row) => (
                <TableRow key={row.accountId} className={row.accountId === query.account ? "bg-subtle" : undefined}>
                  <TableCell className="hidden font-mono text-caption sm:table-cell">{row.code}</TableCell>
                  <TableCell>
                    <span className="block font-mono text-caption text-ink-3 sm:hidden">{row.code}</span>
                    <Link href={href({ account: row.accountId })} className="hover:underline" data-testid={`cash-book-open-${row.code}`}>
                      {account(row)}
                    </Link>
                    {row.systemKey === "cash_in_transit" ? (
                      <span className="ms-2 text-caption text-ink-3">({text("accounting.statements.cashBook.inTransit")})</span>
                    ) : null}
                    {!row.isActive ? <span className="ms-2 text-caption text-ink-3">({text("accounting.statements.inactive")})</span> : null}
                  </TableCell>
                  <TableCell className="text-end tabular-nums">{money(row.opening)}</TableCell>
                  <TableCell className="text-end tabular-nums">{money(row.receipts, { blankZero: true })}</TableCell>
                  <TableCell className="text-end tabular-nums">{money(row.payments, { blankZero: true })}</TableCell>
                  <TableCell className="text-end font-medium tabular-nums">{money(row.closing)}</TableCell>
                </TableRow>
              ))}
              {book.accounts.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="py-8 text-center text-small text-ink-3">
                    {text("accounting.statements.cashBook.noAccounts")}
                  </TableCell>
                </TableRow>
              ) : (
                <SumRow
                  strong
                  label={text("accounting.statements.total")}
                  amounts={[money(book.totals.opening), money(book.totals.receipts), money(book.totals.payments), money(book.totals.closing)]}
                />
              )}
            </TableBody>
      </TableFrame>

      {detail ? (
        <Card data-testid="cash-book-detail">
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
            <CardTitle>
              {detail.account.code} · {account(detail.account)}
            </CardTitle>
            <Button asChild variant="ghost" size="sm">
              <Link href={href({})}>
                <ArrowLeft className="h-4 w-4 rtl:rotate-180" aria-hidden />
                {text("accounting.statements.cashBook.back")}
              </Link>
            </Button>
          </CardHeader>
          <CardContent>
            <TableFrame bare>
              <TableHeader>
                <TableRow>
                  <TableHead>{text("accounting.statements.cashBook.day")}</TableHead>
                  <TableHead>{text("accounting.statements.cashBook.description")}</TableHead>
                  <TableHead className="hidden lg:table-cell">{text("accounting.statements.cashBook.against")}</TableHead>
                  <TableHead className="text-end">{text("accounting.statements.cashBook.receipts")}</TableHead>
                  <TableHead className="text-end">{text("accounting.statements.cashBook.payments")}</TableHead>
                  <TableHead className="text-end">{text("accounting.statements.cashBook.balance")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow className="text-ink-3">
                  <TableCell className="whitespace-nowrap">{day(book.from)}</TableCell>
                  <TableCell colSpan={4}>
                    {text("accounting.statements.cashBook.opening")}
                  </TableCell>
                  <TableCell className="text-end tabular-nums">{money(detail.account.opening)}</TableCell>
                </TableRow>
                {detail.entries.map((entry) => {
                  const document = sourceHref(entry.source, null);
                  return (
                    <TableRow key={entry.lineId} className="align-top">
                      <TableCell className="whitespace-nowrap">{day(entry.day)}</TableCell>
                      <TableCell>
                        <div className="flex flex-wrap items-center gap-x-2">
                          <Link href={`/accounting/journals/${entry.journalId}`} className="font-mono text-caption hover:underline">
                            {entry.number}
                          </Link>
                          {document ? (
                            <Link href={document} className="text-caption text-ink-3 hover:underline">
                              {source(entry.source.kind)} {entry.source.ref ?? ""}
                            </Link>
                          ) : (
                            <span className="text-caption text-ink-3">
                              {source(entry.source.kind)} {entry.source.ref ?? ""}
                            </span>
                          )}
                        </div>
                        <div className="break-words">{entry.lineMemo || entry.memo}</div>
                        <div className="text-caption text-ink-3 lg:hidden">{entry.contra.map((contra) => account(contra)).join(", ")}</div>
                      </TableCell>
                      <TableCell className="hidden text-ink-3 lg:table-cell">{entry.contra.map((contra) => account(contra)).join(", ")}</TableCell>
                      <TableCell className="text-end tabular-nums">{money(entry.receipt, { blankZero: true })}</TableCell>
                      <TableCell className="text-end tabular-nums">{money(entry.payment, { blankZero: true })}</TableCell>
                      <TableCell className="text-end tabular-nums">{money(entry.balance)}</TableCell>
                    </TableRow>
                  );
                })}
                {detail.entries.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={6} className="py-6 text-center text-small text-ink-3">
                      {text("accounting.statements.cashBook.noEntries")}
                    </TableCell>
                  </TableRow>
                ) : null}
                <TableRow className="border-t border-border bg-subtle font-semibold">
                  <TableCell className="whitespace-nowrap">{day(book.to)}</TableCell>
                  <TableCell>{text("accounting.statements.cashBook.closing")}</TableCell>
                  <TableCell className="hidden lg:table-cell" />
                  <TableCell className="text-end tabular-nums">{money(detail.account.receipts)}</TableCell>
                  <TableCell className="text-end tabular-nums">{money(detail.account.payments)}</TableCell>
                  <TableCell className="text-end tabular-nums">{money(detail.account.closing)}</TableCell>
                </TableRow>
              </TableBody>
            </TableFrame>
            {detail.totalPages > 1 ? (
              <div className="flex items-center justify-between gap-2 border-t border-border px-4 py-3 text-small">
                <span className="text-ink-3">{text("accounting.statements.cashBook.page", { page: detail.page, pages: detail.totalPages })}</span>
                <div className="flex gap-2">
                  <Button asChild variant="secondary" size="sm" disabled={detail.page <= 1}>
                    <Link href={href({ account: query.account, page: String(Math.max(1, detail.page - 1)) })}>‹</Link>
                  </Button>
                  <Button asChild variant="secondary" size="sm" disabled={detail.page >= detail.totalPages}>
                    <Link href={href({ account: query.account, page: String(Math.min(detail.totalPages, detail.page + 1)) })}>›</Link>
                  </Button>
                </div>
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : null}
      <PartialNote partial={book.partial} locationId={book.locationId} />
    </PageShell>
  );
}
