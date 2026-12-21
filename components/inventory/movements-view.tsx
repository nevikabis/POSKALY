"use client";

import { useCallback, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { X } from "@/components/icons/i/x";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import { periodPickerConfig } from "@/components/common/period-picker-config";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { DataTable, DateCell, type DataTableColumn, type DataTableFilter, type DataTableTab } from "@/components/ui/data-table";
import { StockStatusBadge, useFormatQuantity, useFormatSigned, useMovementKindLabel } from "@/components/inventory/inventory-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError } from "@/lib/api/client";
import { toast } from "@/components/ui/toast-notification";
import { STOCK_MOVEMENT_KINDS, type StockMovementKind } from "@/lib/inventory/stock-kinds";
import type { MovementPage, MovementRow } from "@/lib/inventory/stock-movements";
import { cn } from "@/lib/utils";
import { useCurrency } from "@/providers/currency-provider";

export interface MovementFilters {
  productId?: string;
  variantId?: string;
  location?: string;
  kind?: StockMovementKind;
  oversold?: boolean;
  /** The period picker's value: a named period, or two days joined by `_`; none is all time. */
  date?: string;
}

/** Where a movement's source document opens, when it has a screen. */
function sourceHref(source: NonNullable<MovementRow["source"]>): string | null {
  if (!source.id) return null;
  if (source.kind === "stock_adjustment" || source.kind === "stock_count") return `/inventory/adjustments/${source.id}`;
  if (source.kind === "transfer") return `/inventory/transfers/${source.id}`;
  return null;
}

function queryOf(filters: MovementFilters, cursor?: string): Record<string, string> {
  return {
    ...(filters.productId ? { productId: filters.productId } : {}),
    ...(filters.variantId ? { variantId: filters.variantId } : {}),
    ...(filters.location ? { location: filters.location } : {}),
    ...(filters.kind ? { kind: filters.kind } : {}),
    ...(filters.oversold ? { oversold: "1" } : {}),
    ...(filters.date ? { date: filters.date } : {}),
    ...(cursor ? { cursor } : {}),
  };
}

/**
 * Inventory → Movements: the stock ledger, newest first, with the running
 * balance after each line, drawn as every list is (2026-10-27): the date,
 * branch and type as the toolbar's filters, "sold below zero" as a tab.
 * Filters live in the URL (the page reads them); "Show more" follows the
 * server's cursor, so a page never repeats a row or skips one while new
 * movements arrive.
 */
export function MovementsView({
  initial,
  filters,
  now,
  itemLabel,
  locations,
  canViewCost,
}: {
  initial: MovementPage;
  filters: MovementFilters;
  /** The server's clock, so the Date filter's periods are the ones the list was read for. */
  now: string;
  /** The name of the filtered item, when the page is about one. */
  itemLabel?: string;
  locations: Array<{ _id: string; name: string }>;
  canViewCost: boolean;
}) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const locale = useLocale();
  const router = useRouter();
  const kindLabel = useMovementKindLabel();
  const formatQuantity = useFormatQuantity();
  const formatSigned = useFormatSigned();
  const { formatPrice } = useCurrency();

  // The server renders the first page for these filters; "show more" appends.
  const [rows, setRows] = useState(initial.items);
  const [cursor, setCursor] = useState(initial.nextCursor);
  const [loading, setLoading] = useState(false);
  const [seed, setSeed] = useState(initial);
  if (seed !== initial) {
    setSeed(initial);
    setRows(initial.items);
    setCursor(initial.nextCursor);
  }

  const navigate = useCallback(
    (next: MovementFilters) => {
      const query = new URLSearchParams(queryOf(next));
      router.replace(`/inventory/movements${query.size > 0 ? `?${query.toString()}` : ""}`);
    },
    [router],
  );

  const loadMore = async () => {
    if (!cursor) return;
    setLoading(true);
    try {
      const page = await apiClient.get<MovementPage>("/api/inventory/movements", { query: queryOf(filters, cursor) });
      setRows((current) => [...current, ...page.items]);
      setCursor(page.nextCursor);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("inventory.movements.loadFailed", "More movements could not be loaded")));
    } finally {
      setLoading(false);
    }
  };

  const columns = useMemo<DataTableColumn<MovementRow>[]>(
    () => [
      {
        id: "date",
        header: tSafe("inventory.adjustments.date", "Date"),
        // The branch is the date's second line (S-A-2): one column less, so Source is not cut off at 1280.
        cell: (row) => (
          <div className="whitespace-nowrap">
            <DateCell date={row.at} format="datetime" />
            {/* A dated movement (a goods receipt's received-on day) keeps its date as its own line. */}
            {row.movedAt ? (
              <p className="text-caption text-ink-3" data-testid="movement-dated">
                {tSafe("inventory.movements.datedOn", "Dated {day}", { day: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(row.movedAt)) })}
              </p>
            ) : null}
            <p className="text-caption text-ink-3">{row.locationName}</p>
          </div>
        ),
        className: "whitespace-nowrap",
      },
      {
        id: "kind",
        header: tSafe("inventory.movements.kind", "Type"),
        cell: (row) => (
          <span>
            {kindLabel(row.kind)}
            {row.oversold ? (
              <span className="ms-2 inline-block align-middle">
                <StockStatusBadge status="negative" />
              </span>
            ) : null}
          </span>
        ),
      },
      {
        id: "product",
        header: tSafe("inventory.list.product", "Product"),
        // A page about one item names it once, above the list.
        hidden: Boolean(filters.productId),
        cell: (row) => (
          <Link
            href={`/inventory/movements?productId=${row.productId}${row.variantId ? `&variantId=${row.variantId}` : ""}`}
            className="font-medium hover:underline"
          >
            {row.variantName ? `${row.productName} / ${row.variantName}` : row.productName}
          </Link>
        ),
      },
      {
        id: "change",
        header: tSafe("inventory.adjustments.change", "Change"),
        cell: (row) => <span className={cn("font-medium", row.qty < 0 ? "text-status-danger-ink" : "text-status-success-ink")}>{formatSigned(row.qty)}</span>,
        className: "text-end tabular-nums",
        headerClassName: "text-end",
      },
      {
        id: "balance",
        header: tSafe("inventory.movements.balance", "Balance"),
        cell: (row) => <span className={row.qtyAfter < 0 ? "font-medium text-status-danger-ink" : undefined}>{formatQuantity(row.qtyAfter)}</span>,
        className: "text-end tabular-nums",
        headerClassName: "text-end",
      },
      {
        id: "unitCost",
        header: tSafe("inventory.movements.unitCost", "Unit cost"),
        hidden: !canViewCost,
        // B4: a page with no cost on any line has nothing to show here.
        hideWhenEmpty: (row) => typeof row.unitCost !== "number",
        cell: (row) => <span className="text-muted-foreground">{typeof row.unitCost === "number" ? formatPrice(row.unitCost) : "—"}</span>,
        className: "text-end tabular-nums",
        headerClassName: "text-end",
      },
      {
        id: "source",
        header: tSafe("inventory.adjustments.source", "Source"),
        cell: (row) => {
          const href = row.source ? sourceHref(row.source) : null;
          return (
            <div>
              {row.source?.number ? (
                href ? (
                  <Link href={href} className="font-mono text-xs hover:underline">
                    {row.source.number}
                  </Link>
                ) : (
                  <span className="font-mono text-xs">{row.source.number}</span>
                )
              ) : (
                <span className="text-muted-foreground">—</span>
              )}
              {row.reason ? <p className="mt-0.5 max-w-[16rem] truncate text-caption text-ink-3">{row.reason}</p> : null}
              {row.actorName ? <p className="mt-0.5 max-w-[16rem] truncate text-caption text-ink-3">{tSafe("inventory.movements.byName", "By {name}", { name: row.actorName })}</p> : null}
            </div>
          );
        },
      },
    ],
    [canViewCost, filters.productId, formatPrice, formatQuantity, formatSigned, kindLabel, locale, tSafe],
  );

  const tabs = useMemo<DataTableTab[]>(
    () => [
      { id: "all", label: t("common.all") },
      { id: "oversold", label: tSafe("inventory.movements.onlyOversold", "Only sold below zero") },
    ],
    [t, tSafe],
  );

  const datePicker = useMemo(() => periodPickerConfig(tSafe, locale, new Date(now)), [locale, now, tSafe]);
  const tableFilters = useMemo<DataTableFilter[]>(
    () => [
      { id: "date", label: tSafe("inventory.adjustments.date", "Date"), type: "date", date: { locale, ...datePicker, maxDate: new Date(now) } },
      {
        id: "location",
        label: tSafe("inventory.list.branch", "Branch"),
        type: "select",
        options: [
          { label: tSafe("inventory.list.allBranches", "All branches"), value: "all" },
          ...locations.map((location) => ({ label: location.name, value: location._id })),
        ],
      },
      {
        id: "kind",
        label: tSafe("inventory.movements.kind", "Type"),
        type: "select",
        options: [{ label: t("common.all"), value: "all" }, ...STOCK_MOVEMENT_KINDS.map((kind) => ({ label: kindLabel(kind), value: kind }))],
      },
    ],
    [datePicker, kindLabel, locale, locations, now, t, tSafe],
  );

  const onFilterChange = (id: string, value: string) => {
    const picked = value && value !== "all" ? value : undefined;
    if (id === "date") navigate({ ...filters, date: picked });
    else if (id === "location") navigate({ ...filters, location: picked });
    else if (id === "kind") navigate({ ...filters, kind: picked as StockMovementKind | undefined });
  };

  const header = buildAdminCommerceTableHeader({ title: tSafe("inventory.movements.title", "Stock movements") });

  return (
    <div className="space-y-4" data-testid="movements-view">
      {filters.productId ? (
        <div className="flex w-fit max-w-full items-center gap-2 rounded-full border border-border bg-subtle px-3 py-1.5 text-small" data-testid="movements-item-filter">
          <span className="min-w-0 truncate font-medium">{itemLabel ?? tSafe("inventory.movements.oneItem", "One item")}</span>
          <button
            type="button"
            className="shrink-0 text-ink-3 hover:text-foreground"
            aria-label={tSafe("inventory.movements.clearItem", "Show every item")}
            onClick={() => navigate({ ...filters, productId: undefined, variantId: undefined })}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      ) : null}

      <DataTable
        data={rows}
        columns={columns}
        keyField="id"
        title={header.title}
        description={tSafe("inventory.movements.subtitle", "Every unit that arrived or left, newest first. Entries are never edited.")}
        tabs={tabs}
        activeTab={filters.oversold ? "oversold" : "all"}
        onTabChange={(tab) => navigate({ ...filters, oversold: tab === "oversold" || undefined })}
        filters={tableFilters}
        filterValues={{ date: filters.date ?? "all", location: filters.location ?? "all", kind: filters.kind ?? "all" }}
        onFilterChange={onFilterChange}
        toolbarLayout={header.toolbarLayout}
        tabsVariant={header.tabsVariant}
        filtersVariant={header.filtersVariant}
        appearance={header.appearance}
        stackedTopControls={header.stackedTopControls}
        showToolbarSortButton={header.showToolbarSortButton}
        emptyMessage={tSafe("inventory.movements.empty", "No movements match")}
      />

      {cursor ? (
        <div className="flex justify-center">
          <Button type="button" variant="outline" disabled={loading} onClick={() => void loadMore()}>
            {loading ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null}
            {tSafe("inventory.movements.showMore", "Show more")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
