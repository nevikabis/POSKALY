"use client";

import { useCallback, useEffect, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Gift } from "@/components/icons/i/gift";
import { Loader2 } from "@/components/icons/i/loader-2";
import Link from "@/components/language/link";
import { TableFrame } from "@/components/common/table-frame";
import type { CustomerTabContext } from "@/components/customers/customer-tabs";
import { GiftCardStatusBadge } from "@/components/gift-cards/gift-card-ui";
import { EmptyState } from "@/components/common/empty-state";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient, describeApiError } from "@/lib/api/client";
import { maskGiftCardCode } from "@/lib/gift-cards/gift-card-rules";
import type { GiftCardSummaryRow, GiftCardView } from "@/lib/gift-cards/gift-cards";
import { useCurrencyFormatter } from "@/providers/currency-provider";

/** A full row with `gift_cards.manage`; with `customers.view` alone, number, last four, status, balance and expiry (R12). */
type Row = GiftCardSummaryRow & Partial<Pick<GiftCardView, "initialValue" | "issuedAt">>;
type Page = { rows: Row[]; total: number; page: number; limit: number };

const PAGE_SIZE = 25;

/**
 * The gift cards a customer bought (L1): number, the code's last four,
 * balance, status and dates. Never a code. With `gift_cards.manage` a card
 * opens on its back-office page; `customers.view` alone sees the list, each
 * card's number, last four, status, balance and expiry only (R12, G12).
 */
export function CustomerGiftCardsTab({ customer, permissions }: CustomerTabContext) {
  const tSafe = useFallbackTranslator(useTranslations());
  const format = useFormatter();
  const canManage = hasPermission(permissions, "gift_cards.manage");

  const [rows, setRows] = useState<Row[] | null>(null);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loadingMore, setLoadingMore] = useState(false);
  const fp = useCurrencyFormatter(rows?.[0]?.currency);

  const fetchPage = useCallback(
    (next: number) =>
      apiClient.get<Page>("/api/gift-cards", { query: { customerId: customer.id, status: "all", page: next, limit: PAGE_SIZE } }),
    [customer.id],
  );

  useEffect(() => {
    let cancelled = false;
    fetchPage(1)
      .then((data) => {
        if (cancelled) return;
        setRows(data.rows);
        setTotal(data.total);
        setPage(1);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setRows([]);
        toast.error(describeApiError(error, tSafe("giftCards.customer.loadFailed", "Gift cards could not be loaded")));
      });
    return () => {
      cancelled = true;
    };
  }, [fetchPage, tSafe]);

  const loadMore = async () => {
    setLoadingMore(true);
    try {
      const data = await fetchPage(page + 1);
      setRows((current) => [...(current ?? []), ...data.rows]);
      setTotal(data.total);
      setPage(page + 1);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("giftCards.customer.loadFailed", "Gift cards could not be loaded")));
    } finally {
      setLoadingMore(false);
    }
  };

  const day = (iso: string) => format.dateTime(new Date(iso), { dateStyle: "medium" });

  return (
    <div className="max-w-4xl space-y-4">
      <Card className="min-w-0">
        <CardHeader>
          <CardTitle className="text-base">{tSafe("customers.tabs.giftCards", "Gift cards")}</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto p-0 sm:px-6 sm:pb-6">
          {rows === null ? (
            <div className="px-6 pb-6 sm:px-0 sm:pb-0">
              <Skeleton className="h-24 w-full" />
            </div>
          ) : rows.length === 0 ? (
            <EmptyState kind="empty" size="sm" icon={<Gift />} title={tSafe("giftCards.customer.empty", "This customer has not bought a gift card.")} />
          ) : (
            // The card has no side padding on a phone: the frame keeps the inset the rest of the card has.
            <TableFrame bare className="mx-6 sm:mx-0">
              <TableHeader>
                <TableRow>
                  <TableHead>{tSafe("giftCards.columns.number", "Number")}</TableHead>
                  <TableHead className="text-end">
                    {canManage ? tSafe("giftCards.columns.balanceOfInitial", "Balance / initial") : tSafe("giftCards.columns.balance", "Balance")}
                  </TableHead>
                  <TableHead>{tSafe("giftCards.columns.status", "Status")}</TableHead>
                  {canManage ? <TableHead>{tSafe("giftCards.columns.issued", "Issued")}</TableHead> : null}
                  <TableHead>{tSafe("giftCards.columns.expires", "Expires")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="whitespace-nowrap">
                      {canManage ? (
                        <Link href={`/gift-cards/${row.id}`} className="font-mono text-sm font-medium underline-offset-4 hover:underline">
                          {row.number}
                        </Link>
                      ) : (
                        <span className="font-mono text-sm font-medium">{row.number}</span>
                      )}
                      <div className="font-mono text-micro text-muted-foreground">{maskGiftCardCode(row.last4)}</div>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-end tabular-nums">
                      <span className="font-semibold">{fp(row.balance)}</span>
                      {row.initialValue !== undefined ? <span className="text-muted-foreground"> / {fp(row.initialValue)}</span> : null}
                    </TableCell>
                    <TableCell>
                      <GiftCardStatusBadge status={row.status} />
                    </TableCell>
                    {canManage ? <TableCell className="whitespace-nowrap text-sm">{row.issuedAt ? day(row.issuedAt) : "—"}</TableCell> : null}
                    <TableCell className="whitespace-nowrap text-sm">{row.expiresAt ? day(row.expiresAt) : tSafe("giftCards.never", "Never")}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </TableFrame>
          )}
          {rows && rows.length < total ? (
            <div className="flex justify-center px-6 py-3 sm:px-0 sm:pb-0">
              <Button type="button" variant="secondary" size="sm" disabled={loadingMore} onClick={() => void loadMore()}>
                {loadingMore ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                {tSafe("giftCards.customer.loadMore", "Load more")}
              </Button>
            </div>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
