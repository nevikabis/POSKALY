"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronLeft } from "@/components/icons/i/chevron-left";
import { ChevronRight } from "@/components/icons/i/chevron-right";
import { Plus } from "@/components/icons/i/plus";
import Link from "@/components/language/link";
import { TableFrame } from "@/components/common/table-frame";
import { QuotationEndsSoonChip, QuotationStatusBadge } from "@/components/sales/quotations/quotation-ui";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DateCell } from "@/components/ui/data-table";
import { Skeleton } from "@/components/ui/skeleton";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { QuotationListRow } from "@/lib/sales/quotations/quotations";
import { cn } from "@/lib/utils";
import { useCurrency } from "@/providers/currency-provider";
import type { CustomerTabContext } from "../customer-tabs";

const PAGE_SIZE = 10;

type QuotationsPage = { items: QuotationListRow[]; total: number; page: number; limit: number; totalPages: number };

/**
 * The customer page's Quotations tab (docs/QUOTATION_PLAN.md §4.7): the
 * price offers made to them at the viewer's branches, newest first, each
 * opening its page, with a new one started for them. Gone while quotations
 * are switched off (the tab's `feature`).
 */
export function CustomerQuotationsTab({ customer, permissions }: CustomerTabContext) {
  const t = useTranslations("quotations.screens");
  const tc = useTranslations("common");
  const { formatPrice } = useCurrency();
  const [page, setPage] = useState(1);
  const [data, setData] = useState<QuotationsPage | null>(null);
  const [answered, setAnswered] = useState<{ page: number; error: string | null } | null>(null);
  const loading = answered?.page !== page;
  const error = answered?.page === page ? answered.error : null;

  useEffect(() => {
    let live = true;
    apiClient
      .get<QuotationsPage>("/api/sales/quotations", { query: { customerId: customer.id, page, limit: PAGE_SIZE } })
      .then((answer) => {
        if (!live) return;
        setData(answer);
        setAnswered({ page, error: null });
      })
      .catch((caught: unknown) => {
        if (live) setAnswered({ page, error: describeApiError(caught, t("customerTab.loadFailed")) });
      });
    return () => {
      live = false;
    };
  }, [customer.id, page, t]);

  const pages = data ? Math.max(1, data.totalPages) : 1;
  const canCreate = hasPermission(permissions, "quotations.create");

  return (
    <Card className="min-w-0" data-testid="customer-quotations-tab">
      <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0">
        <CardTitle className="text-base">{t("list.title")}</CardTitle>
        {canCreate && customer.isActive ? (
          <Button size="sm" variant="outline" asChild>
            <Link href={`/sales/quotations/new?customer=${customer.id}`}>
              <Plus className="mr-1.5 h-4 w-4" />
              {t("list.create")}
            </Link>
          </Button>
        ) : null}
      </CardHeader>
      <CardContent className="overflow-x-auto p-0 sm:px-6 sm:pb-6">
        {error ? (
          <p className="px-6 pb-6 text-sm text-destructive sm:px-0">{error}</p>
        ) : !data ? (
          <div className="px-6 pb-6 sm:px-0">
            <Skeleton className="h-40 w-full" />
          </div>
        ) : data.items.length === 0 ? (
          <p className="px-6 pb-6 text-sm text-muted-foreground sm:px-0">{t("customerTab.empty")}</p>
        ) : (
          <>
            <TableFrame className={cn("mx-6 sm:mx-0", loading && "opacity-60")} tableClassName="min-w-[560px]">
              <TableHeader>
                <TableRow>
                  <TableHead>{t("columns.number")}</TableHead>
                  <TableHead>{t("columns.issuedOn")}</TableHead>
                  <TableHead>{t("columns.validUntil")}</TableHead>
                  <TableHead className="text-right">{t("columns.total")}</TableHead>
                  <TableHead>{tc("status")}</TableHead>
                  <TableHead>{t("columns.sale")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.items.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell>
                      <Link href={`/sales/quotations/${row.id}`} className="font-mono text-sm font-medium underline-offset-4 hover:underline">
                        {row.number}
                      </Link>
                      {row.revision > 1 ? <span className="ml-1.5 text-xs text-muted-foreground">{t("rev", { revision: row.revision })}</span> : null}
                      <p className="text-xs text-muted-foreground">{row.location.name}</p>
                    </TableCell>
                    <TableCell className="text-sm">
                      <DateCell date={row.issuedOn} format="medium" timeZone="UTC" />
                    </TableCell>
                    <TableCell className="text-sm">
                      <div className="flex flex-col items-start gap-1">
                        <DateCell date={row.validUntil} format="medium" timeZone="UTC" />
                        <QuotationEndsSoonChip daysLeft={row.daysLeft} />
                      </div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{formatPrice(row.total)}</TableCell>
                    <TableCell>
                      <QuotationStatusBadge status={row.listStatus} />
                    </TableCell>
                    <TableCell>
                      {row.convertedSale ? (
                        <Link href={`/sales/${row.convertedSale.id}`} className="font-mono text-sm underline-offset-4 hover:underline">
                          {row.convertedSale.number}
                        </Link>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </TableFrame>
            {pages > 1 ? (
              <div className="flex items-center justify-end gap-2 px-6 pt-3 text-sm sm:px-0">
                <span className="text-muted-foreground">{t("customerTab.page", { page, pages })}</span>
                <Button variant="outline" size="icon" className="h-8 w-8" disabled={page <= 1 || loading} onClick={() => setPage((value) => value - 1)} aria-label={t("customerTab.previous")}>
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <Button variant="outline" size="icon" className="h-8 w-8" disabled={page >= pages || loading} onClick={() => setPage((value) => value + 1)} aria-label={t("customerTab.next")}>
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            ) : null}
          </>
        )}
      </CardContent>
    </Card>
  );
}
