"use client";

import { useState, type ReactNode } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Gift } from "@/components/icons/i/gift";
import { Loader2 } from "@/components/icons/i/loader-2";
import Link from "@/components/language/link";
import { TableFrame } from "@/components/common/table-frame";
import { giftCardKindAdds, useGiftCardKindLabel } from "@/components/gift-cards/gift-card-ui";
import { EmptyState } from "@/components/common/empty-state";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { GiftCardHistoryPage, GiftCardTxRow } from "@/lib/gift-cards/gift-cards";
import { cn } from "@/lib/utils";
import { useCurrencyFormatter } from "@/providers/currency-provider";

/**
 * A gift card's history (R12, G13): every movement of its balance, newest
 * first, a page at a time — the first page comes with the card, "Show older"
 * reads on from where it stopped (GET /api/gift-cards/:id/history), so a
 * card with years of use shows all of it, not its last 500 rows.
 */
export function GiftCardHistory({
  cardId,
  currency,
  initial,
  canViewSales,
  className,
}: {
  cardId: string;
  currency: string;
  initial: GiftCardHistoryPage;
  canViewSales: boolean;
  className?: string;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const format = useFormatter();
  const kindLabel = useGiftCardKindLabel();
  const fp = useCurrencyFormatter(currency);
  const [rows, setRows] = useState<GiftCardTxRow[]>(initial.transactions);
  const [cursor, setCursor] = useState<string | null>(initial.nextCursor);
  const [loading, setLoading] = useState(false);

  // A refresh after an action (a void, a block) brings a new first page: start again from it.
  const [firstPage, setFirstPage] = useState(initial.transactions);
  if (firstPage !== initial.transactions) {
    setFirstPage(initial.transactions);
    setRows(initial.transactions);
    setCursor(initial.nextCursor);
  }

  const loadOlder = async () => {
    if (!cursor) return;
    setLoading(true);
    try {
      const page = await apiClient.get<GiftCardHistoryPage>(`/api/gift-cards/${cardId}/history`, { query: { cursor } });
      setRows((current) => [...current, ...page.transactions.filter((row) => !current.some((seen) => seen.id === row.id))]);
      setCursor(page.nextCursor);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("giftCards.history.loadFailed", "Older history could not be loaded")));
    } finally {
      setLoading(false);
    }
  };

  // The day and the time on two lines: a date that wraps inside a narrow column reads as noise, two short lines do not.
  const day = (iso: string) => format.dateTime(new Date(iso), { dateStyle: "medium" });
  const time = (iso: string) => format.dateTime(new Date(iso), { timeStyle: "short" });

  const reference = (row: GiftCardTxRow): ReactNode => {
    if (row.returnNumber) return <span className="font-mono text-xs">{row.returnNumber}</span>;
    if (row.saleNumber && row.saleId && canViewSales) {
      return (
        <Link href={`/sales/${row.saleId}`} className="font-mono text-xs underline-offset-4 hover:underline">
          {row.saleNumber}
        </Link>
      );
    }
    return row.saleNumber ? <span className="font-mono text-xs">{row.saleNumber}</span> : "—";
  };

  return (
    <Card className={cn("min-w-0", className)}>
      <CardHeader>
        <CardTitle className="text-base">{tSafe("giftCards.detail.historyTitle", "History")}</CardTitle>
      </CardHeader>
      <CardContent className="overflow-x-auto p-0 sm:px-6 sm:pb-6">
        {rows.length === 0 ? (
          <EmptyState kind="empty" size="sm" icon={<Gift />} title={tSafe("giftCards.detail.noHistory", "Nothing has moved on this card yet.")} />
        ) : (
          // The card has no side padding on a phone: the frame keeps the inset the rest of the card has.
          <TableFrame bare className="mx-6 sm:mx-0" tableClassName="[&_td]:px-3 [&_th]:px-3">
            <TableHeader>
              <TableRow>
                <TableHead>{tSafe("giftCards.columns.date", "Date")}</TableHead>
                <TableHead>{tSafe("giftCards.columns.kind", "Kind")}</TableHead>
                <TableHead className="text-end">{tSafe("giftCards.columns.amount", "Amount")}</TableHead>
                <TableHead className="text-end">{tSafe("giftCards.columns.balanceAfter", "Balance after")}</TableHead>
                <TableHead>{tSafe("giftCards.columns.reference", "Sale / return")}</TableHead>
                <TableHead>{tSafe("giftCards.columns.by", "By")}</TableHead>
                <TableHead>{tSafe("giftCards.columns.note", "Note")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => {
                const adds = giftCardKindAdds(row.kind);
                return (
                  <TableRow key={row.id}>
                    {/* tabular-nums is the frame's sign for a cell that stays on one line (table-frame.tsx): dates and document numbers. */}
                    <TableCell className="whitespace-nowrap text-sm tabular-nums">
                      <span className="block">{day(row.at)}</span>
                      <span className="block text-xs text-ink-3">{time(row.at)}</span>
                    </TableCell>
                    <TableCell className="whitespace-nowrap">{kindLabel(row.kind, row.source)}</TableCell>
                    <TableCell
                      className={cn(
                        "whitespace-nowrap text-end font-medium tabular-nums",
                        adds ? "text-status-success-ink" : "text-status-danger-ink",
                      )}
                    >
                      {adds ? "+" : "−"}
                      {fp(row.amount)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-end tabular-nums">{fp(row.balanceAfter)}</TableCell>
                    <TableCell className="whitespace-nowrap tabular-nums">{reference(row)}</TableCell>
                    <TableCell className="min-w-24 text-sm">{row.byName || "—"}</TableCell>
                    <TableCell className="min-w-32 text-sm text-muted-foreground">{row.note || "—"}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </TableFrame>
        )}
        {cursor ? (
          <div className="flex justify-center px-6 py-3 sm:px-0 sm:pb-0">
            <Button type="button" variant="secondary" size="sm" disabled={loading} onClick={() => void loadOlder()}>
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {tSafe("giftCards.history.older", "Show older")}
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
