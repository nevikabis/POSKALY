"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { BarChart3 } from "@/components/icons/i/bar-chart-3";
import { Pencil } from "@/components/icons/i/pencil";
import { Plus } from "@/components/icons/i/plus";
import { Power } from "@/components/icons/i/power";
import { TicketPercent } from "@/components/icons/i/ticket-percent";
import Link from "@/components/language/link";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { StatusBadge } from "@/components/common/status-badge";
import { DataTable, type DataTableAction, type DataTableColumn } from "@/components/ui/data-table";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { CouponStatus } from "@/lib/marketing/coupons/coupon-rules";
import type { CouponView } from "@/lib/marketing/coupons/coupons";
import { useCurrency } from "@/providers/currency-provider";
import { CouponForm } from "./coupon-form";
import { describeCouponValue, describeEligibility, lastDayOf, startDayOf, type CouponOptions } from "./coupon-summary";

const STATUSES = ["all", "active", "scheduled", "expired", "used_up", "inactive"] as const;
type StatusTab = (typeof STATUSES)[number];
const PAGE_SIZE = 25;

/**
 * Marketing → Coupons (docs/CRM_PLAN.md §4.10): the coupons with their state,
 * uses and what they gave, by status and by name or code; a new one and
 * changes through the form (`marketing.coupons`). A used coupon is switched
 * off, never deleted: its uses stay in the reports.
 */
export function CouponsContent({ options, initialSearch = "" }: { options: CouponOptions; initialSearch?: string }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const { formatPrice, currency } = useCurrency();
  const currencySymbol = currency.symbol;
  const [status, setStatus] = useState<StatusTab>("all");
  const [search, setSearch] = useState(initialSearch);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ items: CouponView[]; total: number }>({ items: [], total: 0 });
  const [isLoading, setIsLoading] = useState(true);
  const [editing, setEditing] = useState<CouponView | "new" | null>(null);
  const loadId = useRef(0);

  const load = useCallback(async () => {
    const id = ++loadId.current;
    setIsLoading(true);
    try {
      const params = new URLSearchParams({ page: String(page), limit: String(PAGE_SIZE) });
      if (status !== "all") params.set("status", status);
      if (search.trim()) params.set("search", search.trim());
      const result = await apiClient.get<{ items: CouponView[]; total: number }>(`/api/marketing/coupons?${params.toString()}`);
      if (id === loadId.current) setData({ items: result.items, total: result.total });
    } catch (error) {
      if (id === loadId.current) toast.error(describeApiError(error, tSafe("marketing.coupons.loadFailed", "Coupons could not be loaded")));
    } finally {
      if (id === loadId.current) setIsLoading(false);
    }
  }, [page, search, status, tSafe]);

  useEffect(() => {
    void load();
  }, [load]);

  const switchCoupon = useCallback(
    async (coupon: CouponView) => {
      try {
        await apiClient.patch(`/api/marketing/coupons/${coupon.id}`, { isActive: !coupon.isActive }, { headers: { "Idempotency-Key": `coupon-${crypto.randomUUID()}` } });
        toast.success(coupon.isActive ? tSafe("marketing.coupons.switchedOff", "Coupon switched off") : tSafe("marketing.coupons.switchedOn", "Coupon switched on"));
        await load();
      } catch (error) {
        toast.error(describeApiError(error, tSafe("marketing.coupons.saveFailed", "The coupon was not saved")));
      }
    },
    [load, tSafe],
  );

  const day = useCallback((value: string) => (value ? new Date(`${value}T00:00:00`).toLocaleDateString(locale) : ""), [locale]);
  const statusLabel = useCallback(
    (value: CouponStatus) =>
      ({
        active: tSafe("marketing.coupons.status.active", "Active"),
        scheduled: tSafe("marketing.coupons.status.scheduled", "Not started"),
        expired: tSafe("marketing.coupons.status.expired", "Ended"),
        used_up: tSafe("marketing.coupons.status.used_up", "Used up"),
        inactive: tSafe("marketing.coupons.status.inactive", "Off"),
      })[value],
    [tSafe],
  );

  // The list's own look as on the other lists; the page header above names it.
  const tableHeader = buildAdminCommerceTableHeader({ title: "" });

  const columns = useMemo<DataTableColumn<CouponView>[]>(
    () => [
      {
        id: "name",
        header: tSafe("marketing.coupons.columns.coupon", "Coupon"),
        cell: (row) => (
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-body font-medium text-ink">{row.name}</span>
            <span className="font-mono text-caption text-ink-3">{row.code ?? tSafe("marketing.coupons.personalCodes", "A code for each customer")}</span>
          </div>
        ),
      },
      {
        id: "value",
        header: tSafe("marketing.coupons.columns.discount", "Discount"),
        cell: (row) => (
          <div className="flex flex-col gap-0.5 text-sm">
            <span>{describeCouponValue(row, tSafe, formatPrice)}</span>
            {row.minSpend > 0 ? <span className="text-ink-3 text-caption">{tSafe("marketing.coupons.minSpendShort", "Sale of {amount} or more", { amount: formatPrice(row.minSpend) })}</span> : null}
          </div>
        ),
      },
      {
        id: "who",
        header: tSafe("marketing.coupons.columns.who", "Who"),
        className: "hidden md:table-cell",
        headerClassName: "hidden md:table-cell",
        cell: (row) => <span className="text-sm">{describeEligibility(row.eligibility, tSafe, options)}</span>,
      },
      {
        id: "dates",
        header: tSafe("marketing.coupons.columns.dates", "Runs"),
        className: "hidden lg:table-cell",
        headerClassName: "hidden lg:table-cell",
        cell: (row) => {
          const from = day(startDayOf(row.startsAt));
          const to = day(lastDayOf(row.endsAt));
          return (
            <span className="text-ink-3 text-small">
              {from && to
                ? tSafe("marketing.coupons.datesBetween", "{from} – {to}", { from, to })
                : from
                  ? tSafe("marketing.coupons.datesFrom", "From {from}", { from })
                  : to
                    ? tSafe("marketing.coupons.datesUntil", "Until {to}", { to })
                    : tSafe("marketing.coupons.datesAlways", "No end")}
            </span>
          );
        },
      },
      {
        id: "uses",
        header: tSafe("marketing.coupons.columns.uses", "Uses"),
        className: "w-[120px] text-end",
        headerClassName: "text-end",
        cell: (row) => (
          <div className="flex flex-col items-end gap-0.5 text-sm tabular-nums">
            <span>{row.totalLimit !== null ? `${row.uses.toLocaleString(locale)} / ${row.totalLimit.toLocaleString(locale)}` : row.uses.toLocaleString(locale)}</span>
            {row.perCustomerLimit !== null ? (
              <span className="text-ink-3 text-caption">{tSafe("marketing.coupons.perCustomerShort", "{count} per customer", { count: row.perCustomerLimit })}</span>
            ) : null}
          </div>
        ),
      },
      {
        id: "given",
        header: tSafe("marketing.coupons.columns.given", "Discount given"),
        className: "hidden sm:table-cell w-[120px] text-end",
        headerClassName: "hidden sm:table-cell text-end",
        cell: (row) => <span className="text-sm tabular-nums">{formatPrice(row.discountGiven)}</span>,
      },
      {
        id: "status",
        header: tSafe("marketing.coupons.columns.status", "Status"),
        className: "w-[110px]",
        cell: (row) => (
          <StatusBadge domain="coupon" state={row.status} look="cell" label={statusLabel(row.status)} />
        ),
      },
    ],
    [day, formatPrice, locale, options, statusLabel, tSafe],
  );

  const rowActions = (row: CouponView): DataTableAction[] => [
    { id: "edit", label: tSafe("marketing.coupons.edit", "Edit"), icon: <Pencil className="h-4 w-4" />, onClick: () => setEditing(row), next: true },
    {
      id: "switch",
      label: row.isActive ? tSafe("marketing.coupons.switchOff", "Switch off") : tSafe("marketing.coupons.switchOn", "Switch on"),
      icon: <Power className="h-4 w-4" />,
      onClick: () => void switchCoupon(row),
    },
  ];

  return (
    <PageShell data-testid="coupons-content">
      <PageHeader
        title={tSafe("marketing.coupons.title", "Coupons")}
        description={tSafe("marketing.coupons.intro", "Discount codes your customers use at the till or on an invoice.")}
        info={tSafe(
          "marketing.coupons.description",
          "Discount codes your customers use at the till or on an invoice. Coupons need the till online: offline, the till does not offer them.",
        )}
        secondary={[
          <Button key="report" asChild variant="secondary">
            <Link href="/reports/sales?report=coupons">
              <BarChart3 aria-hidden />
              {tSafe("marketing.coupons.report", "Coupons report")}
            </Link>
          </Button>,
        ]}
        primary={
          <Button type="button" onClick={() => setEditing("new")}>
            <Plus aria-hidden />
            {tSafe("marketing.coupons.add", "New coupon")}
          </Button>
        }
      />
      <DataTable
        data={data.items}
        columns={columns}
        keyField="id"
        isLoading={isLoading}
        {...tableHeader}
        // Nothing above the list: its buttons are the page's.
        actions={undefined}
        tabs={STATUSES.map((value) => ({ id: value, label: value === "all" ? tSafe("marketing.coupons.status.all", "All") : statusLabel(value) }))}
        activeTab={status}
        onTabChange={(tab) => {
          setStatus(tab as StatusTab);
          setPage(1);
        }}
        searchable
        searchValue={search}
        searchPlaceholder={tSafe("marketing.coupons.search", "Name or code")}
        onSearchChange={(value) => {
          setSearch(value);
          setPage(1);
        }}
        rowActions={rowActions}
        rowActionsHeader={tSafe("marketing.coupons.actions", "Actions")}
        pagination={{ page, pageSize: PAGE_SIZE, total: data.total, totalPages: Math.max(1, Math.ceil(data.total / PAGE_SIZE)) }}
        onPageChange={setPage}
        emptyMessage={tSafe("marketing.coupons.empty", "No coupons yet. \"PLAT10: 10% off for Platinum members, once each\" is a common first one.")}
        emptyIcon={<TicketPercent className="h-10 w-10" />}
      />
      {editing !== null ? (
        <CouponForm
          coupon={editing === "new" ? null : editing}
          options={options}
          currencySymbol={currencySymbol}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await load();
          }}
        />
      ) : null}
    </PageShell>
  );
}
