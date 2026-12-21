"use client";

import { useCallback, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Download } from "@/components/icons/i/download";
import { Eye } from "@/components/icons/i/eye";
import { FileUp } from "@/components/icons/i/file-up";
import { Gift } from "@/components/icons/i/gift";
import { ScanSearch } from "@/components/icons/i/scan-search";
import { DataTable, DateCell, TextCell, type DataTableAction, type DataTableColumn, type DataTableFilter, type DataTableTab } from "@/components/ui/data-table";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { Button } from "@/components/ui/button";
import { periodPickerConfig } from "@/components/common/period-picker-config";
import { toast } from "@/components/ui/toast-notification";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import { GiftCardIssueDialog, type GiftCardIssueSettings } from "@/components/gift-cards/gift-card-issue-dialog";
import { GiftCardLookupDialog } from "@/components/gift-cards/gift-card-lookup-dialog";
import { GiftCardStatusBadge, looksLikeWholeCode } from "@/components/gift-cards/gift-card-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { useRouter } from "@/hooks/use-locale-navigation";
import { maskGiftCardCode } from "@/lib/gift-cards/gift-card-rules";
import type { GiftCardListSummary } from "@/lib/gift-cards/gift-card-reports";
import type { GiftCardView } from "@/lib/gift-cards/gift-cards";
import { useRowCurrencyFormatter } from "@/providers/currency-provider";

export type GiftCardListRow = GiftCardView & { customerName: string | null };

interface GiftCardsContentProps {
  data: GiftCardListRow[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
  /** R9: the tiles above the list, in the business currency. */
  summary?: GiftCardListSummary;
  /** The server's clock (ISO), so the date picker's "today" matches the list it filtered. */
  now?: string;
  /** R6: who may issue a card with nothing paid, or import the cards a business already owed. */
  can?: { issue: boolean; import: boolean };
  issueSettings?: GiftCardIssueSettings;
}

/** The URL params that narrow the list; the export sends the same ones. */
const FILTER_IDS = ["date"];

/**
 * Gift cards: every card issued, newest first, by status and the day it was
 * issued, searched by card number or the last four of a code. A whole code is
 * never searched for here (the search sits in the address bar): "Check a
 * code" looks it up by POST. "Issue gift card" gives one from the back office
 * and "Import" brings in existing cards (R6). Tiles say what the cards hold
 * and what moved this month; Export writes the filter's cards, never a code
 * (R9). Each card's money reads in its own currency (R8).
 */
export function GiftCardsContent({ data, pagination, summary, now: serverNow, can, issueSettings }: GiftCardsContentProps) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const router = useRouter();
  const money = useRowCurrencyFormatter();
  const [now] = useState(() => serverNow ?? new Date().toISOString());
  const [lookupOpen, setLookupOpen] = useState(false);
  const [issueOpen, setIssueOpen] = useState(false);
  const canIssue = Boolean(can?.issue && issueSettings);
  const canImport = Boolean(can?.import);

  const list = useListNavigation<GiftCardListRow>({ items: data, pagination, filterIds: FILTER_IDS, defaultSortBy: "issuedAt", defaultSortOrder: "desc", defaultPageSize: 20 });
  const { handleSearchChange } = list;

  const datePicker = useMemo(() => periodPickerConfig(tSafe, locale, new Date(now)), [locale, now, tSafe]);
  const filters = useMemo<DataTableFilter[]>(
    () => [{ id: "date", label: tSafe("giftCards.filters.issued", "Issued"), type: "date", date: { locale, ...datePicker, maxDate: new Date(now) } }],
    [datePicker, locale, now, tSafe],
  );

  // The file holds every card the tab, search and date select — not only this page.
  const { activeTab, search, filters: activeFilters } = list;
  const exportCsv = useCallback(() => {
    const params = new URLSearchParams();
    if (activeTab && activeTab !== "all") params.set("status", activeTab);
    if (search.trim() && !looksLikeWholeCode(search)) params.set("search", search.trim());
    for (const [id, value] of Object.entries(activeFilters)) if (value && value !== "all") params.set(id, value);
    const query = params.toString();
    window.location.assign(`/api/gift-cards/export${query ? `?${query}` : ""}`);
  }, [activeFilters, activeTab, search]);

  const onSearchChange = useCallback(
    (value: string) => {
      if (looksLikeWholeCode(value)) {
        toast.warning(tSafe("giftCards.list.codeInSearch", "That looks like a whole code. Use \"Check a code\" so it stays out of the address bar."));
        return;
      }
      handleSearchChange(value);
    },
    [handleSearchChange, tSafe],
  );

  const columns = useMemo<DataTableColumn<GiftCardListRow>[]>(
    () => [
      {
        id: "number",
        header: tSafe("giftCards.columns.number", "Number"),
        cell: (row) => (
          <div>
            <span className="font-mono text-sm font-medium">{row.number}</span>
            <div className="font-mono text-micro text-muted-foreground">{maskGiftCardCode(row.last4)}</div>
            <div className="mt-1 flex gap-1 md:hidden">
              <GiftCardStatusBadge status={row.status} />
            </div>
          </div>
        ),
        className: "w-[150px]",
      },
      {
        id: "buyer",
        header: tSafe("giftCards.columns.buyer", "Buyer"),
        // A card issued or imported with nobody named was not bought by a walk-in.
        cell: (row) => <TextCell value={row.customerName || (row.source === "sale" ? tSafe("giftCards.walkIn", "Walk-in") : "—")} />,
        className: "min-w-[120px] hidden sm:table-cell",
        headerClassName: "hidden sm:table-cell",
      },
      {
        id: "initialValue",
        header: tSafe("giftCards.columns.initialValue", "Initial value"),
        cell: (row) => <span className="tabular-nums">{money(row.initialValue, row.currency)}</span>,
        className: "w-[120px] text-end hidden lg:table-cell",
        headerClassName: "text-end hidden lg:table-cell",
      },
      {
        id: "balance",
        header: tSafe("giftCards.columns.balance", "Balance"),
        cell: (row) => <span className="font-semibold tabular-nums">{money(row.balance, row.currency)}</span>,
        className: "w-[120px] text-end",
        headerClassName: "text-end",
      },
      {
        id: "status",
        header: tSafe("giftCards.columns.status", "Status"),
        cell: (row) => <GiftCardStatusBadge status={row.status} />,
        className: "w-[100px] hidden md:table-cell",
        headerClassName: "hidden md:table-cell",
      },
      {
        id: "issuedAt",
        header: tSafe("giftCards.columns.issued", "Issued"),
        cell: (row) => <DateCell date={row.issuedAt} format="medium" />,
        className: "w-[130px] hidden md:table-cell",
        headerClassName: "hidden md:table-cell",
      },
      {
        id: "expiresAt",
        header: tSafe("giftCards.columns.expires", "Expires"),
        cell: (row) => (row.expiresAt ? <DateCell date={row.expiresAt} format="medium" /> : <span className="text-muted-foreground">{tSafe("giftCards.never", "Never")}</span>),
        className: "w-[130px] hidden xl:table-cell",
        headerClassName: "hidden xl:table-cell",
      },
    ],
    [money, tSafe],
  );

  const tabs = useMemo<DataTableTab[]>(
    () => [
      { id: "all", label: tSafe("giftCards.tabs.all", "All") },
      { id: "active", label: tSafe("giftCards.status.active", "Active") },
      { id: "redeemed", label: tSafe("giftCards.status.redeemed", "Spent") },
      { id: "blocked", label: tSafe("giftCards.status.blocked", "Blocked") },
      { id: "void", label: tSafe("giftCards.status.void", "Void") },
      { id: "expired", label: tSafe("giftCards.status.expired", "Expired") },
    ],
    [tSafe],
  );

  const tableHeader = useMemo(
    () =>
      buildAdminCommerceTableHeader({
        // The page header above names the list and holds its buttons; the table keeps only its toolbar.
        title: "",
        importExportAction: { id: "toolbar-export", label: tSafe("giftCards.list.export", "Export"), icon: <Download className="h-4 w-4" />, variant: "outline", onClick: exportCsv },
      }),
    [exportCsv, tSafe],
  );

  const rowActions = (row: GiftCardListRow): DataTableAction[] => [
    { id: "open", label: tSafe("giftCards.list.view", "View"), icon: <Eye className="h-4 w-4" />, onClick: () => router.push(`/gift-cards/${row.id}`), next: true },
  ];

  return (
    <PageShell>
      <PageHeader
        title={tSafe("giftCards.list.title", "Gift cards")}
        primary={
          canIssue ? (
            <Button type="button" onClick={() => setIssueOpen(true)}>
              <Gift aria-hidden />
              {tSafe("giftCards.issue.open", "Issue gift card")}
            </Button>
          ) : undefined
        }
        secondary={[
          <Button key="lookup" type="button" variant="outline" onClick={() => setLookupOpen(true)}>
            <ScanSearch aria-hidden />
            {tSafe("giftCards.lookup.open", "Check a code")}
          </Button>,
          canImport ? (
            <Button key="import" type="button" variant="outline" onClick={() => router.push("/gift-cards/import")}>
              <FileUp aria-hidden />
              {tSafe("giftCards.import.open", "Import")}
            </Button>
          ) : undefined,
        ]}
      />
      {summary ? <GiftCardSummaryTiles summary={summary} /> : null}
      <DataTable
        data={list.items}
        columns={columns}
        keyField="id"
        isLoading={list.isLoading}
        loadingMode="rows"
        toolbarActions={tableHeader.toolbarActions}
        tabs={tabs}
        activeTab={list.activeTab}
        onTabChange={list.handleTabChange}
        searchable
        searchPlaceholder={tSafe("giftCards.list.searchPlaceholder", "Card number or last four of a code")}
        searchValue={list.search}
        onSearchChange={onSearchChange}
        filters={filters}
        filterValues={list.filters}
        onFilterChange={list.handleFilterChange}
        toolbarLayout={tableHeader.toolbarLayout}
        tabsVariant={tableHeader.tabsVariant}
        filtersVariant={tableHeader.filtersVariant}
        appearance={tableHeader.appearance}
        stackedTopControls={tableHeader.stackedTopControls}
        showToolbarSortButton={tableHeader.showToolbarSortButton}
        pagination={list.pagination}
        onPageChange={list.handlePageChange}
        onPageSizeChange={list.handlePageSizeChange}
        onRowClick={(row) => router.push(`/gift-cards/${row.id}`)}
        rowActions={rowActions}
        rowActionsHeader={tSafe("giftCards.list.actions", "Actions")}
        rowActionsVariant="dropdown"
        emptyMessage={tSafe("giftCards.list.empty", "No gift cards yet. Cards are sold at the POS.")}
      />
      <GiftCardLookupDialog open={lookupOpen} onOpenChange={setLookupOpen} />
      {canIssue && issueSettings ? <GiftCardIssueDialog open={issueOpen} onOpenChange={setIssueOpen} settings={issueSettings} /> : null}
    </PageShell>
  );
}

/**
 * R9: what live cards hold now, what cards past their date still hold (owed
 * until breakage takes it off), what was issued and what was spent this
 * month, in the business currency. Cards in another currency hold money of
 * their own: named under the tiles, never added in (R8).
 */
function GiftCardSummaryTiles({ summary }: { summary: GiftCardListSummary }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const money = useRowCurrencyFormatter();
  const cards = (count: number) => tSafe("giftCards.summary.cards", "{count, plural, one {# card} other {# cards}}", { count });
  return (
    <div className="space-y-2">
      <StatStrip hideWhenEmpty>
        <StatStripCell
          label={tSafe("giftCards.summary.outstanding", "Owed on live cards")}
          value={money(summary.outstanding.amount, summary.currency)}
          hint={cards(summary.outstanding.cards)}
          empty={summary.outstanding.amount === 0}
          strong
        />
        <StatStripCell
          label={tSafe("giftCards.summary.expiredHeld", "Left on expired cards")}
          value={money(summary.expiredHeld.amount, summary.currency)}
          hint={cards(summary.expiredHeld.cards)}
          empty={summary.expiredHeld.amount === 0}
        />
        <StatStripCell
          label={tSafe("giftCards.summary.issuedThisMonth", "Issued this month")}
          value={money(summary.issuedThisMonth.amount, summary.currency)}
          hint={cards(summary.issuedThisMonth.cards)}
          empty={summary.issuedThisMonth.amount === 0}
        />
        <StatStripCell
          label={tSafe("giftCards.summary.spentThisMonth", "Spent this month")}
          value={money(summary.spentThisMonth.amount, summary.currency)}
          help={tSafe("giftCards.summary.spentHint", "Less what returns and voids gave back")}
          empty={summary.spentThisMonth.amount === 0}
        />
      </StatStrip>
      {summary.otherCurrencies.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          {tSafe("giftCards.summary.otherCurrencies", "Also owed on cards in other currencies, not added in above: {list}", {
            list: summary.otherCurrencies.map((row) => `${money(row.amount, row.currency)} (${cards(row.cards)})`).join(", "),
          })}
        </p>
      ) : null}
    </div>
  );
}
