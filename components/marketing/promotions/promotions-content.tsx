"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { BadgePercent } from "@/components/icons/i/badge-percent";
import { BarChart3 } from "@/components/icons/i/bar-chart-3";
import { Pencil } from "@/components/icons/i/pencil";
import { Plus } from "@/components/icons/i/plus";
import { Power } from "@/components/icons/i/power";
import { DataTable, type DataTableAction, type DataTableColumn } from "@/components/ui/data-table";
import { Badge } from "@/components/ui/badge";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { PromotionStatus } from "@/lib/marketing/promotions/promotion-rules";
import type { PromotionView } from "@/lib/marketing/promotions/promotions";
import { cn } from "@/lib/utils";
import { useCurrency } from "@/providers/currency-provider";
import { lastDayOf, startDayOf } from "@/components/marketing/coupons/coupon-summary";
import { PromotionForm } from "./promotion-form";
import {
  describePromotionBranches,
  describePromotionItems,
  describePromotionRule,
  describePromotionSchedule,
  describePromotionWho,
  promotionTypeLabel,
  type PromotionOptions,
} from "./promotion-summary";

const STATUSES = ["all", "active", "scheduled", "ended", "inactive"] as const;
type StatusTab = (typeof STATUSES)[number];
const PAGE_SIZE = 25;

const STATUS_STYLE: Record<PromotionStatus, string> = {
  active: "border-status-success-line bg-status-success-soft text-status-success-ink",
  scheduled: "border-status-info-line bg-status-info-soft text-status-info-ink",
  ended: "border-status-neutral-line bg-status-neutral-soft text-status-neutral-ink",
  inactive: "border-status-neutral-line bg-status-neutral-soft text-status-neutral-ink",
};

/**
 * Marketing → Promotions (docs/CRM_PLAN.md P38–P42): the automatic offers
 * with their rule, items, customers, branches and when they hold, by status
 * and by name; a new one and changes through the form (`marketing.promotions`).
 * An offer is switched off, never deleted: its sales name it.
 */
export function PromotionsContent({ options, initialSearch = "" }: { options: PromotionOptions; initialSearch?: string }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const { formatPrice, currency } = useCurrency();
  const [status, setStatus] = useState<StatusTab>("all");
  const [search, setSearch] = useState(initialSearch);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ items: PromotionView[]; total: number }>({ items: [], total: 0 });
  const [isLoading, setIsLoading] = useState(true);
  const [editing, setEditing] = useState<PromotionView | "new" | null>(null);
  const loadId = useRef(0);

  const load = useCallback(async () => {
    const id = ++loadId.current;
    setIsLoading(true);
    try {
      const params = new URLSearchParams({ page: String(page), limit: String(PAGE_SIZE) });
      if (status !== "all") params.set("status", status);
      if (search.trim()) params.set("search", search.trim());
      const result = await apiClient.get<{ items: PromotionView[]; total: number }>(`/api/marketing/promotions?${params.toString()}`);
      if (id === loadId.current) setData({ items: result.items, total: result.total });
    } catch (error) {
      if (id === loadId.current) toast.error(describeApiError(error, tSafe("marketing.promotions.loadFailed", "Promotions could not be loaded")));
    } finally {
      if (id === loadId.current) setIsLoading(false);
    }
  }, [page, search, status, tSafe]);

  useEffect(() => {
    void load();
  }, [load]);

  const switchPromotion = useCallback(
    async (promotion: PromotionView) => {
      try {
        await apiClient.patch(`/api/marketing/promotions/${promotion.id}`, { isActive: !promotion.isActive }, { headers: { "Idempotency-Key": `promotion-${crypto.randomUUID()}` } });
        toast.success(promotion.isActive ? tSafe("marketing.promotions.switchedOff", "Promotion switched off") : tSafe("marketing.promotions.switchedOn", "Promotion switched on"));
        await load();
      } catch (error) {
        toast.error(describeApiError(error, tSafe("marketing.promotions.saveFailed", "The promotion was not saved")));
      }
    },
    [load, tSafe],
  );

  const day = useCallback((value: string) => (value ? new Date(`${value}T00:00:00`).toLocaleDateString(locale) : ""), [locale]);
  const statusLabel = useCallback(
    (value: PromotionStatus) =>
      ({
        active: tSafe("marketing.promotions.status.active", "Running"),
        scheduled: tSafe("marketing.promotions.status.scheduled", "Not started"),
        ended: tSafe("marketing.promotions.status.ended", "Ended"),
        inactive: tSafe("marketing.promotions.status.inactive", "Off"),
      })[value],
    [tSafe],
  );

  const columns = useMemo<DataTableColumn<PromotionView>[]>(
    () => [
      {
        id: "name",
        header: tSafe("marketing.promotions.columns.promotion", "Promotion"),
        cell: (row) => (
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-sm font-medium">{row.name}</span>
            {row.receiptLabel && row.receiptLabel !== row.name ? (
              <span className="text-muted-foreground text-xs">{tSafe("marketing.promotions.onReceipt", "On the receipt: {label}", { label: row.receiptLabel })}</span>
            ) : null}
          </div>
        ),
      },
      {
        id: "rule",
        header: tSafe("marketing.promotions.columns.offer", "Offer"),
        cell: (row) => (
          <div className="flex flex-col gap-0.5 text-sm">
            <span>{describePromotionRule(row, tSafe, formatPrice)}</span>
            <span className="text-muted-foreground text-xs">{promotionTypeLabel(row.type, tSafe)}</span>
          </div>
        ),
      },
      {
        id: "items",
        header: tSafe("marketing.promotions.columns.items", "Items"),
        className: "hidden md:table-cell",
        headerClassName: "hidden md:table-cell",
        cell: (row) => <span className="text-sm">{describePromotionItems(row.targets, row.excludes, tSafe, options)}</span>,
      },
      {
        id: "who",
        header: tSafe("marketing.promotions.columns.who", "Who and where"),
        className: "hidden lg:table-cell",
        headerClassName: "hidden lg:table-cell",
        cell: (row) => (
          <div className="flex flex-col gap-0.5 text-sm">
            <span>{describePromotionWho(row.eligibility, tSafe, options)}</span>
            <span className="text-muted-foreground text-xs">{describePromotionBranches(row.locationIds, tSafe, options)}</span>
          </div>
        ),
      },
      {
        id: "when",
        header: tSafe("marketing.promotions.columns.when", "When"),
        className: "hidden lg:table-cell",
        headerClassName: "hidden lg:table-cell",
        cell: (row) => {
          const from = day(startDayOf(row.startsAt));
          const to = day(lastDayOf(row.endsAt));
          const hours = describePromotionSchedule(row.schedule, tSafe, locale);
          return (
            <div className="flex flex-col gap-0.5 text-sm">
              <span className="text-muted-foreground">
                {from && to
                  ? tSafe("marketing.promotions.datesBetween", "{from} – {to}", { from, to })
                  : from
                    ? tSafe("marketing.promotions.datesFrom", "From {from}", { from })
                    : to
                      ? tSafe("marketing.promotions.datesUntil", "Until {to}", { to })
                      : tSafe("marketing.promotions.datesAlways", "No end")}
              </span>
              {hours ? <span className="text-xs">{hours}</span> : null}
            </div>
          );
        },
      },
      {
        id: "status",
        header: tSafe("marketing.promotions.columns.status", "Status"),
        className: "w-[110px]",
        cell: (row) => (
          <Badge variant="outline" className={cn("font-medium", STATUS_STYLE[row.status])}>
            {statusLabel(row.status)}
          </Badge>
        ),
      },
    ],
    [day, formatPrice, locale, options, statusLabel, tSafe],
  );

  const rowActions = (row: PromotionView): DataTableAction[] => [
    { id: "edit", label: tSafe("marketing.promotions.edit", "Edit"), icon: <Pencil className="h-4 w-4" />, onClick: () => setEditing(row) },
    {
      id: "switch",
      label: row.isActive ? tSafe("marketing.promotions.switchOff", "Switch off") : tSafe("marketing.promotions.switchOn", "Switch on"),
      icon: <Power className="h-4 w-4" />,
      onClick: () => void switchPromotion(row),
    },
  ];

  return (
    <div className="flex flex-col gap-4" data-testid="promotions-content">
      <DataTable
        data={data.items}
        columns={columns}
        keyField="id"
        isLoading={isLoading}
        title={tSafe("marketing.promotions.title", "Promotions")}
        description={tSafe(
          "marketing.promotions.description",
          "Offers the till applies by itself, online and offline: buy X get Y, buy more pay less, spend and save, or a sale price for some dates and hours.",
        )}
        titleIcon={<BadgePercent className="h-5 w-5" />}
        tabs={STATUSES.map((value) => ({ id: value, label: value === "all" ? tSafe("marketing.promotions.status.all", "All") : statusLabel(value) }))}
        activeTab={status}
        onTabChange={(tab) => {
          setStatus(tab as StatusTab);
          setPage(1);
        }}
        searchable
        searchValue={search}
        searchPlaceholder={tSafe("marketing.promotions.search", "Name")}
        onSearchChange={(value) => {
          setSearch(value);
          setPage(1);
        }}
        actions={[
          { id: "report", label: tSafe("marketing.promotions.report", "Promotions report"), icon: <BarChart3 className="h-4 w-4" />, href: "/reports/sales?report=promotions", variant: "outline" },
          { id: "add", label: tSafe("marketing.promotions.add", "New promotion"), icon: <Plus className="h-4 w-4" />, onClick: () => setEditing("new") },
        ]}
        rowActions={rowActions}
        rowActionsHeader={tSafe("marketing.promotions.actions", "Actions")}
        pagination={{ page, pageSize: PAGE_SIZE, total: data.total, totalPages: Math.max(1, Math.ceil(data.total / PAGE_SIZE)) }}
        onPageChange={setPage}
        emptyMessage={tSafe("marketing.promotions.empty", "No promotions yet. \"Friday 5–7 pm: 10% off all drinks\" is a common first one.")}
        emptyIcon={<BadgePercent className="h-10 w-10" />}
      />
      {editing !== null ? (
        <PromotionForm
          promotion={editing === "new" ? null : editing}
          options={options}
          currencySymbol={currency.symbol}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await load();
          }}
        />
      ) : null}
    </div>
  );
}
