"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { History } from "@/components/icons/i/history";
import { Loader2 } from "@/components/icons/i/loader-2";
import Link from "@/components/language/link";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DateCell } from "@/components/ui/data-table";
import { apiClient } from "@/lib/api/client";
import { normalizeSerial } from "@/lib/inventory/serial-rules";
import type { SerialEventKind, SerialRefType, SerialStatus } from "@/lib/inventory/serial-values";

/** Mirrors `GET /api/serials` (lib/inventory/serials.ts `SerialSearchRow`). */
export interface SerialHistoryRow {
  _id: string;
  serial: string;
  serial2: string | null;
  productId: string;
  productName: string;
  variantName: string | null;
  status: SerialStatus;
  locationName: string | null;
  customerName: string | null;
  saleId: string | null;
  saleNumber: string | null;
  soldAt: string | null;
  warrantyUntil: string | null;
  flaggedAt: string | null;
  history: Array<{
    kind: SerialEventKind;
    refType: SerialRefType;
    refId: string | null;
    refNumber: string | null;
    party: string | null;
    fromLocation: string | null;
    toLocation: string | null;
    by: string | null;
    note: string | null;
    at: string;
  }>;
}

/** Shortest number the search looks up as typed (the server matches from 4 characters by the start). */
export const SERIAL_SEARCH_MIN = 4;

const STATUS_TONE: Record<SerialStatus, string> = {
  in_stock: "border-status-success-line text-status-success-ink",
  in_transit: "border-status-info-line text-status-info-ink",
  sold: "border-status-violet-line text-status-violet-ink",
  returned_to_supplier: "border-status-warning-line text-status-warning-ink",
  written_off: "border-status-danger-line text-status-danger-ink",
  faulty: "border-status-warning-line text-status-warning-ink",
};

/** Where a document of the history opens. */
function documentHref(refType: SerialRefType, refId: string | null): string | null {
  if (!refId) return null;
  if (refType === "receipt") return `/purchases/receipts/${refId}`;
  if (refType === "sale" || refType === "void") return `/sales/${refId}`;
  if (refType === "transfer_out" || refType === "transfer_in") return `/inventory/transfers/${refId}`;
  if (refType === "supplier_return") return `/purchases/returns/${refId}`;
  if (refType === "adjustment") return `/inventory/adjustments/${refId}`;
  if (refType === "count") return `/inventory/counts/${refId}`;
  return null;
}

/**
 * CRM 2 P37 (X2-B): the units whose serial (IMEI) is the one typed, each
 * with its whole history: bought from whom and when, sold to whom and when,
 * and the warranty's last day. Shows nothing until a number of
 * `SERIAL_SEARCH_MIN` characters finds a unit, so a product search stays as
 * it was.
 */
export function SerialHistoryPanel({ query, showEmpty = false }: { query: string; showEmpty?: boolean }) {
  const t = useTranslations("inventory.serials");
  const needle = normalizeSerial(query);
  const [rows, setRows] = useState<{ needle: string; items: SerialHistoryRow[] } | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (needle.length < SERIAL_SEARCH_MIN) return;
    let live = true;
    setLoading(true);
    const timer = setTimeout(() => {
      apiClient
        .get<{ items: SerialHistoryRow[] }>("/api/serials", { query: { q: needle, limit: 10 } })
        .then((data) => {
          if (live) setRows({ needle, items: data.items });
        })
        .catch(() => {
          if (live) setRows({ needle, items: [] });
        })
        .finally(() => {
          if (live) setLoading(false);
        });
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [needle]);

  const items = needle.length >= SERIAL_SEARCH_MIN && rows?.needle === needle ? rows.items : [];
  if (items.length === 0) {
    if (!showEmpty || needle.length < SERIAL_SEARCH_MIN) return null;
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground" data-testid="serial-history-empty">
        {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
        {loading ? t("history.searching") : t("history.none", { serial: needle })}
      </p>
    );
  }

  return (
    <div className="space-y-3" data-testid="serial-history">
      {items.map((row) => (
        <Card key={row._id} className="gap-2">
          <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
            <CardTitle className="flex flex-wrap items-center gap-2 text-base">
              <History className="h-4 w-4 text-muted-foreground" aria-hidden />
              <span>{row.variantName ? `${row.productName} / ${row.variantName}` : row.productName}</span>
              <span className="font-mono text-sm text-muted-foreground">
                {row.serial}
                {row.serial2 ? ` / ${row.serial2}` : ""}
              </span>
            </CardTitle>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline" className={STATUS_TONE[row.status]}>
                {t(`status.${row.status}`)}
              </Badge>
              {row.flaggedAt ? <Badge variant="destructive">{t("history.flagged")}</Badge> : null}
            </div>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div className="grid gap-2 sm:grid-cols-3">
              <Fact label={t("history.branch")} value={row.locationName ?? "—"} />
              <Fact
                label={t("history.soldTo")}
                value={
                  row.saleId ? (
                    <Link href={`/sales/${row.saleId}`} className="underline-offset-2 hover:underline">
                      {[row.saleNumber, row.customerName].filter(Boolean).join(" · ") || "—"}
                    </Link>
                  ) : (
                    "—"
                  )
                }
              />
              <Fact label={t("history.warranty")} value={row.warrantyUntil ? t("history.warrantyUntil", { date: row.warrantyUntil }) : "—"} />
            </div>
            <ol className="space-y-1.5 border-l ps-3" aria-label={t("history.title")}>
              {row.history.map((event, index) => {
                const href = documentHref(event.refType, event.refId);
                const place = [event.fromLocation, event.toLocation].filter(Boolean).join(" → ");
                return (
                  <li key={`${row._id}-${index}`} className="text-xs">
                    <span className="text-muted-foreground">
                      <DateCell date={event.at} format="long" />
                    </span>{" "}
                    <span className="font-medium">{t(`event.${event.refType}`)}</span>
                    {event.refNumber ? (
                      <>
                        {" "}
                        {href ? (
                          <Link href={href} className="font-mono underline-offset-2 hover:underline">
                            {event.refNumber}
                          </Link>
                        ) : (
                          <span className="font-mono">{event.refNumber}</span>
                        )}
                      </>
                    ) : null}
                    {event.party ? <span> · {event.party}</span> : null}
                    {place ? <span className="text-muted-foreground"> · {place}</span> : null}
                    <span className="text-muted-foreground"> · {t(`status.${event.kind}`)}</span>
                    {event.by ? <span className="text-muted-foreground"> · {event.by}</span> : null}
                    {event.note ? <span className="italic text-muted-foreground"> · {event.note}</span> : null}
                  </li>
                );
              })}
            </ol>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <p className="text-xs uppercase text-muted-foreground">{label}</p>
      <div className="mt-0.5">{value}</div>
    </div>
  );
}
