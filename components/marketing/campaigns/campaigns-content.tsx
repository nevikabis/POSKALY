"use client";

import { useMemo } from "react";
import { useFormatter } from "next-intl";
import { Eye } from "@/components/icons/i/eye";
import { Mail } from "@/components/icons/i/mail";
import { Plus } from "@/components/icons/i/plus";
import { Send } from "@/components/icons/i/send";
import { Smartphone } from "@/components/icons/i/smartphone";
import { Zap } from "@/components/icons/i/zap";
import { AutomationsTab, type AutomationChoices } from "@/components/marketing/automations/automations-tab";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge } from "@/components/common/status-badge";
import { UnderlineTabsList, UnderlineTabsTrigger } from "@/components/common/underline-tabs";
import Link from "@/components/language/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTable, DateCell, type DataTableAction, type DataTableColumn, type DataTableFilter } from "@/components/ui/data-table";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { useRouter } from "@/hooks/use-locale-navigation";
import type { AutomationView } from "@/lib/marketing/automations";
import type { CampaignListPage, CampaignSummary } from "@/lib/marketing/campaign-results";
import { CAMPAIGN_STATUSES } from "@/lib/marketing/marketing-values";
import { useCampaignLabels } from "./campaign-labels";

/**
 * Marketing → Campaigns (docs/CRM_PLAN.md §4.6): two tabs.
 *
 * - "One-off": every campaign sent once to an audience, newest first, with
 *   a Status filter, each with who it was for and how many it reached; a row
 *   opens its results. The list is the URL's (`?status=&page=`), read by the
 *   page.
 * - "Automatic": the messages that go by themselves (birthday, win-back,
 *   first purchase, tier up; §4.8), components/marketing/automations.
 *
 * "New campaign" (marketing.send), top right of the page, opens the wizard at
 * /marketing/campaigns/new.
 */
export function CampaignsContent({
  list,
  canSend,
  automatic,
  initialTab = "one_off",
}: {
  list: CampaignListPage;
  canSend: boolean;
  automatic: { automations: AutomationView[]; choices: AutomationChoices; canManage: boolean; loyaltyOn: boolean };
  initialTab?: "one_off" | "automatic";
}) {
  const { tSafe, status, channel } = useCampaignLabels();
  const format = useFormatter();
  const router = useRouter();

  const nav = useListNavigation<CampaignSummary>({
    items: list.rows,
    pagination: { page: list.page, limit: list.pageSize, total: list.total, totalPages: Math.max(1, Math.ceil(list.total / list.pageSize)) },
    filterIds: ["status"],
    defaultSortBy: "createdAt",
    defaultPageSize: 25,
  });
  const statusFilter = nav.filters.status ?? "all";

  // The state is a filter, not a second row of tabs under One-off and
  // Automatic (docs/CRM_PLAN.md §14 UP4): the states that have a
  // campaign, and the one picked even when it has none left.
  const all = Object.values(list.byStatus).reduce((sum, n) => sum + (n ?? 0), 0);
  const filters = useMemo<DataTableFilter[]>(
    () => [
      {
        id: "status",
        label: tSafe("marketing.campaigns.filter.status", "Status"),
        type: "select",
        options: [
          { label: tSafe("marketing.campaigns.filter.all", "All"), value: "all" },
          ...CAMPAIGN_STATUSES.filter((value) => (list.byStatus[value] ?? 0) > 0 || value === statusFilter).map((value) => ({
            label: tSafe("marketing.campaigns.filter.statusCount", "{status} ({count})", {
              status: status(value),
              count: format.number(list.byStatus[value] ?? 0),
            }),
            value,
          })),
        ],
      },
    ],
    [format, list.byStatus, status, statusFilter, tSafe],
  );

  // The list's buttons and look as on the other lists; the tab bar above names it, so no title.
  const tableHeader = buildAdminCommerceTableHeader({ title: "" });

  const columns = useMemo<DataTableColumn<CampaignSummary>[]>(
    () => [
      {
        id: "name",
        header: tSafe("marketing.campaigns.columns.name", "Campaign"),
        cell: (row) => (
          <div className="min-w-[12rem]">
            <p className="text-body font-medium text-ink">{row.name}</p>
            <div className="mt-1 flex flex-wrap gap-1">
              {row.channels.map((value) => (
                <Badge key={value} variant="outline" className="font-normal">
                  {value === "sms" ? <Smartphone aria-hidden /> : <Mail aria-hidden />}
                  {channel(value)}
                </Badge>
              ))}
            </div>
          </div>
        ),
      },
      {
        id: "status",
        header: tSafe("marketing.campaigns.columns.status", "Status"),
        className: "w-[130px]",
        cell: (row) => <StatusBadge domain="campaign" state={row.status} look="cell" />,
      },
      {
        id: "when",
        header: tSafe("marketing.campaigns.columns.when", "When"),
        className: "w-[170px] hidden md:table-cell",
        headerClassName: "hidden md:table-cell",
        cell: (row) => <DateCell date={row.finishedAt ?? row.startedAt ?? row.scheduledAt ?? row.createdAt} format="medium" />,
      },
      {
        id: "recipients",
        header: tSafe("marketing.campaigns.columns.recipients", "Chosen"),
        className: "w-[100px] text-end",
        headerClassName: "text-end",
        cell: (row) => <span className="tabular-nums">{format.number(row.recipients)}</span>,
      },
      {
        id: "sent",
        header: tSafe("marketing.campaigns.columns.sent", "Sent"),
        className: "w-[100px] text-end",
        headerClassName: "text-end",
        cell: (row) => <span className="tabular-nums">{format.number(row.sent)}</span>,
      },
      {
        id: "failed",
        header: tSafe("marketing.campaigns.columns.failedSkipped", "Failed · left out"),
        className: "w-[130px] text-end hidden lg:table-cell",
        headerClassName: "text-end hidden lg:table-cell",
        cell: (row) => (
          <span className="text-ink-3 tabular-nums">
            {format.number(row.failed)} · {format.number(row.skipped)}
          </span>
        ),
      },
    ],
    [channel, format, tSafe],
  );

  const open = (row: CampaignSummary) => router.push(`/marketing/campaigns/${row.id}`);
  const rowActions = (row: CampaignSummary): DataTableAction[] => [
    { id: "open", label: tSafe("marketing.campaigns.openResults", "Results"), icon: <Eye className="h-4 w-4" />, onClick: () => open(row) },
  ];

  return (
    <div className="space-y-6" data-testid="marketing-campaigns">
      <PageHeader
        title={tSafe("marketing.campaigns.title", "Campaigns")}
        description={tSafe(
          "marketing.campaigns.description",
          "Offers you send to your customers by SMS or email, and what came of them. Offers go only to customers who agreed to them.",
        )}
        primary={
          canSend ? (
            <Button asChild>
              <Link href="/marketing/campaigns/new" data-testid="campaign-new">
                <Plus className="h-4 w-4" aria-hidden />
                {tSafe("marketing.campaigns.new", "New campaign")}
              </Link>
            </Button>
          ) : undefined
        }
      />

      <Tabs defaultValue={initialTab}>
        <UnderlineTabsList>
          <UnderlineTabsTrigger value="one_off" icon={Send} count={all}>
            {tSafe("marketing.campaigns.tabs.oneOff", "One-off")}
          </UnderlineTabsTrigger>
          <UnderlineTabsTrigger value="automatic" icon={Zap} count={automatic.automations.filter((row) => row.isEnabled).length}>
            {tSafe("marketing.campaigns.tabs.automatic", "Automatic")}
          </UnderlineTabsTrigger>
        </UnderlineTabsList>

        <TabsContent value="one_off" className="mt-4">
          <DataTable
            data={nav.items}
            columns={columns}
            keyField="id"
            isLoading={nav.isLoading}
            loadingMode="rows"
            {...tableHeader}
            // Nothing above the list: its button is the page's.
            actions={undefined}
            filters={filters}
            filterValues={nav.filters}
            onFilterChange={nav.handleFilterChange}
            pagination={nav.pagination}
            onPageChange={nav.handlePageChange}
            onPageSizeChange={nav.handlePageSizeChange}
            onRowClick={open}
            rowActions={rowActions}
            rowActionsHeader={tSafe("marketing.campaigns.columns.actions", "Actions")}
            emptyIcon={<Send className="h-10 w-10" />}
            emptyMessage={
              statusFilter !== "all"
                ? tSafe("marketing.campaigns.emptyFiltered", "No campaigns in this state.")
                : tSafe("marketing.campaigns.empty", "No campaigns yet.")
            }
            emptyDescription={
              statusFilter === "all"
                ? tSafe("marketing.campaigns.emptyHint", "Write an offer in Templates, then send it to a group of customers from here.")
                : undefined
            }
          />
        </TabsContent>

        <TabsContent value="automatic" className="mt-4">
          <AutomationsTab {...automatic} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
