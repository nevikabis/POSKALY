"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Archive } from "@/components/icons/i/archive";
import { ArchiveRestore } from "@/components/icons/i/archive-restore";
import { ChevronsUpDown } from "@/components/icons/i/chevrons-up-down";
import { Contact } from "@/components/icons/i/contact";
import { Download } from "@/components/icons/i/download";
import { Filter } from "@/components/icons/i/filter";
import { Mail } from "@/components/icons/i/mail";
import { Merge } from "@/components/icons/i/merge";
import { MessageSquare } from "@/components/icons/i/message-square";
import { Pencil } from "@/components/icons/i/pencil";
import { Plus } from "@/components/icons/i/plus";
import { Smartphone } from "@/components/icons/i/smartphone";
import { Tag } from "@/components/icons/i/tag";
import { Tags as TagsIcon } from "@/components/icons/i/tags";
import { Trash2 } from "@/components/icons/i/trash-2";
import { Upload } from "@/components/icons/i/upload";
import { Users } from "@/components/icons/i/users";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import {
  DataTable,
  type DataTableAction,
  type DataTableBulkAction,
  type DataTableColumn,
  type DataTableFilter,
} from "@/components/ui/data-table";
import { Badge } from "@/components/ui/badge";
import { PersonAvatar } from "@/components/ui/avatar";
import { StatusBadge } from "@/components/common/status-badge";
import { toast } from "@/components/ui/toast-notification";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { useRouter } from "@/hooks/use-locale-navigation";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useCurrency } from "@/providers/currency-provider";
import { apiClient, describeApiError } from "@/lib/api/client";
import { formatPartyPhone } from "@/lib/parties/contact";
import { cn } from "@/lib/utils";
import type { ListResult } from "@/lib/api/list-query";
import type {
  CustomerFormOptions,
  CustomerGroupRow,
  CustomerListCounts,
  CustomerListRow,
  CustomerRow,
  CustomerStatusFilter,
} from "@/lib/customers/customer-types";
import { CONSENT_STATES, type ConsentState } from "@/lib/marketing/marketing-values";
import type { CustomerBulkAction } from "@/lib/customers/customer-schemas";
import { CustomerBadges } from "./customer-badges";
import { CustomerBulkDialog, type CustomerBulkPrompt } from "./customer-bulk-dialog";
import { CustomerImportDialog } from "./customer-import-dialog";
import { CustomerMergeDialog, type MergeParty } from "./customer-merge-dialog";
import { useConfirmArchive, useConfirmArchivePoints } from "./use-confirm-archive-points";

const ANY = "all";
const PAGE_SIZE = 20;
const badgeClass = "px-1.5 py-0 text-micro";

/** A column's name under its amount, where the folded row of a phone has no head to say it. */
const onPhone = (name: string) => <span className="hidden text-caption font-normal text-ink-2 max-sm:block">{name}</span>;

type ListResponse = ListResult<CustomerListRow> & { counts: CustomerListCounts };

/** The column a header click sorts by, and the list query's `sortBy` for it (CRM §4.3). */
const SORT_OF_COLUMN = {
  customer: "name",
  due: "due",
  storeCredit: "storeCredit",
  points: "lifetimePoints",
  spent: "spent",
  lastVisit: "lastVisit",
} as const;
type SortColumn = keyof typeof SORT_OF_COLUMN;

/** How a consent state reads in the Offers column: agreed stands out, a refusal or a dead address is marked. */
const CONSENT_CLASS: Record<ConsentState, string> = {
  subscribed: "text-green-700 dark:text-green-400",
  unsubscribed: "text-red-700 dark:text-red-400",
  invalid: "text-amber-700 dark:text-amber-400",
  not_asked: "text-muted-foreground",
};

/**
 * Customers (main-app's customers table, on the ERP's customer): one row per
 * customer with how to reach them, their group, what they owe and the store
 * credit they hold. Tabs by status (owing, holding credit, archived), search
 * by name, phone or email, filters by group and tag; import and export for
 * whoever may.
 *
 * CRM (docs/CRM_PLAN.md §4.3, P6–P11): each name carries its badges (tier and
 * group); the points earned, the birthday and the offer consent show for
 * everyone, what they spent and when they last came only for a sales reader
 * (at their branches); those columns sort, and tier, consent and birthday
 * month filter.
 */
export function CustomerListContent({
  canCreate,
  canEdit,
  canDelete,
  canImport,
  canManageCredit,
  canReadDues,
  canReadSales = false,
  tierNames = [],
  initialGroupId = null,
  canFilterBySegment = false,
  initialSegmentId = null,
  canSendMessages = false,
}: {
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  canImport: boolean;
  canManageCredit: boolean;
  /** Every customer's dues (the Owes column, the Owing tab): the finance readers' only. */
  canReadDues: boolean;
  /** `sales.view`: what each customer spent and when they last came (CRM P11). */
  canReadSales?: boolean;
  /** The loyalty tiers, lowest first; none while loyalty is off (no tier column or filter, P7). */
  tierNames?: string[];
  /** `?groupId=` of the page's address: a group's "View customers" link opens the list filtered by it. */
  initialGroupId?: string | null;
  /** `marketing.view`: the saved segments to filter by (CRM §4.7). */
  canFilterBySegment?: boolean;
  /** `?segmentId=` of the page's address: opens the list filtered by that segment. */
  initialSegmentId?: string | null;
  /** `marketing.send`: the selection's "Send message" opens the campaign wizard with them picked (CRM §4.6 step 1). */
  canSendMessages?: boolean;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const router = useRouter();
  const { confirm } = useConfirmation();
  const confirmArchivePoints = useConfirmArchivePoints({ duesReadable: canReadDues });
  const confirmArchive = useConfirmArchive();
  const { formatPrice } = useCurrency();
  const locale = useLocale();
  const loyaltyOn = tierNames.length > 0;
  // Gap B: the selection's bulk changes; a merge needs to delete too.
  const [selected, setSelected] = useState<CustomerListRow[]>([]);
  const [bulkPrompt, setBulkPrompt] = useState<CustomerBulkPrompt | null>(null);
  const [mergePair, setMergePair] = useState<{ keep: MergeParty; drop: MergeParty } | null>(null);
  const canMerge = canEdit && canDelete;

  const [result, setResult] = useState<ListResponse | null>(null);
  const [groups, setGroups] = useState<CustomerGroupRow[]>([]);
  const [branches, setBranches] = useState<CustomerFormOptions["branches"]>([]);
  const [locationId, setLocationId] = useState(ANY);
  const [tags, setTags] = useState<string[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [tab, setTab] = useState<CustomerStatusFilter>(ANY);
  const [search, setSearch] = useState("");
  const [groupId, setGroupId] = useState(initialGroupId ?? ANY);
  const [tag, setTag] = useState(ANY);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(PAGE_SIZE);
  const [importOpen, setImportOpen] = useState(false);
  const [tier, setTier] = useState(ANY);
  const [smsConsent, setSmsConsent] = useState(ANY);
  const [emailConsent, setEmailConsent] = useState(ANY);
  const [birthdayMonth, setBirthdayMonth] = useState(ANY);
  const [segmentId, setSegmentId] = useState(initialSegmentId ?? ANY);
  const [segments, setSegments] = useState<Array<{ id: string; name: string }>>([]);
  // None chosen: the server's order, newest first.
  const [sort, setSort] = useState<{ column: SortColumn; direction: "asc" | "desc" } | null>(null);

  const query = useMemo(() => {
    const params = new URLSearchParams();
    if (search.trim()) params.set("search", search.trim());
    if (tab !== ANY) params.set("status", tab);
    if (groupId !== ANY) params.set("groupId", groupId);
    if (tag !== ANY) params.set("tag", tag);
    if (locationId !== ANY) params.set("locationId", locationId);
    if (tier !== ANY) params.set("tier", tier);
    if (smsConsent !== ANY) params.set("smsConsent", smsConsent);
    if (emailConsent !== ANY) params.set("emailConsent", emailConsent);
    if (birthdayMonth !== ANY) params.set("birthdayMonth", birthdayMonth);
    if (segmentId !== ANY) params.set("segmentId", segmentId);
    if (sort) {
      params.set("sortBy", SORT_OF_COLUMN[sort.column]);
      params.set("sortOrder", sort.direction);
    }
    return params;
  }, [search, tab, groupId, tag, locationId, tier, smsConsent, emailConsent, birthdayMonth, segmentId, sort]);

  const load = useCallback(async () => {
    setIsLoading(true);
    try {
      const params = new URLSearchParams(query);
      params.set("page", String(page));
      params.set("limit", String(pageSize));
      setResult(await apiClient.get<ListResponse>(`/api/customers?${params.toString()}`));
      // A selection is of the rows on screen: another page or filter starts it again.
      setSelected([]);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("customers.listFailed", "Customers could not be loaded")));
    } finally {
      setIsLoading(false);
    }
  }, [page, pageSize, query, tSafe]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    void Promise.all([
      apiClient.get<CustomerFormOptions>("/api/customers/form-options"),
      apiClient.get<{ tags: string[] }>("/api/customers/tags"),
    ])
      .then(([groupData, tagData]) => {
        setGroups(groupData.groups);
        setBranches(groupData.branches);
        setTags(tagData.tags);
      })
      .catch(() => undefined);
  }, []);

  // CRM §4.7: the saved segments, for those who may read them.
  useEffect(() => {
    if (!canFilterBySegment) return;
    apiClient
      .get<{ segments: Array<{ id: string; name: string }> }>("/api/marketing/segments")
      .then((data) => setSegments(data.segments.map((segment) => ({ id: segment.id, name: segment.name }))))
      .catch(() => undefined);
  }, [canFilterBySegment]);

  const setArchived = useCallback(
    async (row: CustomerRow, archived: boolean) => {
      if (archived && !(await confirmArchivePoints(row))) return;
      try {
        await apiClient.patch(`/api/customers/${row.id}`, { isActive: !archived });
        toast.success(archived ? tSafe("customers.archived", "Customer archived") : tSafe("customers.restored", "Customer restored"));
        await load();
      } catch (error) {
        toast.error(describeApiError(error, tSafe("customers.form.saveFailed", "The customer was not saved")));
      }
    },
    [confirmArchivePoints, load, tSafe],
  );

  const remove = useCallback(
    async (row: CustomerRow) => {
      const confirmed = await confirm({
        title: tSafe("customers.deleteTitle", "Delete {name}?", { name: row.name }),
        description: tSafe(
          "customers.deleteDescription",
          "Only a customer with no history can be deleted. Anyone with sales, notes or store credit is archived instead.",
        ),
        confirmText: tSafe("customers.delete", "Delete"),
        cancelText: tSafe("common.cancel", "Cancel"),
        variant: "destructive",
      });
      if (!confirmed) return;
      try {
        await apiClient.delete(`/api/customers/${row.id}`);
        toast.success(tSafe("customers.deleted", "{name} was deleted", { name: row.name }));
        await load();
      } catch (error) {
        toast.error(describeApiError(error, tSafe("customers.deleteFailed", "The customer was not deleted")));
      }
    },
    [confirm, load, tSafe],
  );

  const runBulk = useCallback(
    async (rows: CustomerRow[], action: CustomerBulkAction, extra: { groupId?: string | null; tag?: string } = {}) => {
      try {
        const { changed } = await apiClient.post<{ matched: number; changed: number }>("/api/customers/bulk", {
          ids: rows.map((row) => row.id),
          action,
          ...extra,
        });
        toast.success(
          tSafe("customers.bulk.done", "{changed} of {count} customers changed", { changed, count: rows.length }),
        );
        setBulkPrompt(null);
        await load();
      } catch (error) {
        toast.error(describeApiError(error, tSafe("customers.bulk.failed", "The customers were not changed")));
      }
    },
    [load, tSafe],
  );

  const bulkArchive = useCallback(
    async (rows: CustomerRow[], archived: boolean) => {
      if (archived && !(await confirmArchive(rows, { duesReadable: canReadDues }))) return;
      await runBulk(rows, archived ? "archive" : "restore");
    },
    [canReadDues, confirmArchive, runBulk],
  );

  const bulkActions = useMemo<DataTableBulkAction<CustomerListRow>[]>(
    () => [
      // CRM §4.6 step 1: the selection becomes a campaign's picked customers.
      ...(canSendMessages
        ? [
            {
              id: "send-message",
              label: tSafe("marketing.sendMessage.bulk", "Send message"),
              icon: <MessageSquare className="h-4 w-4" />,
              onClick: (rows: CustomerListRow[]) => router.push(`/marketing/campaigns/new?customers=${rows.map((row) => row.id).join(",")}`),
            },
          ]
        : []),
      ...(canEdit
        ? [
            {
              id: "group",
              label: tSafe("customers.bulk.group", "Change group"),
              icon: <Users className="h-4 w-4" />,
              onClick: () => setBulkPrompt("set_group"),
            },
            { id: "add-tag", label: tSafe("customers.bulk.addTag", "Add tag"), icon: <Tag className="h-4 w-4" />, onClick: () => setBulkPrompt("add_tag") },
            {
              id: "remove-tag",
              label: tSafe("customers.bulk.removeTag", "Remove tag"),
              icon: <TagsIcon className="h-4 w-4" />,
              onClick: () => setBulkPrompt("remove_tag"),
            },
            {
              id: "archive",
              label: tSafe("customers.archive", "Archive"),
              icon: <Archive className="h-4 w-4" />,
              onClick: (rows: CustomerListRow[]) => void bulkArchive(rows, true),
            },
            {
              id: "restore",
              label: tSafe("customers.restore", "Restore"),
              icon: <ArchiveRestore className="h-4 w-4" />,
              onClick: (rows: CustomerListRow[]) => void bulkArchive(rows, false),
            },
            ...(canMerge && selected.length === 2
              ? [
                  {
                    id: "merge",
                    label: tSafe("customers.merge.open", "Merge…"),
                    icon: <Merge className="h-4 w-4" />,
                    onClick: (rows: CustomerListRow[]) =>
                      setMergePair({ keep: { id: rows[0]!.id, name: rows[0]!.name }, drop: { id: rows[1]!.id, name: rows[1]!.name } }),
                  },
                ]
              : []),
          ]
        : []),
    ],
    [bulkArchive, canEdit, canMerge, canSendMessages, router, selected.length, tSafe],
  );

  const dayText = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: "medium" }), [locale]);
  // A birthday is a day of the year: read in UTC so no time zone moves it.
  const birthdayText = useMemo(() => new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", timeZone: "UTC" }), [locale]);
  const consentLabel = useCallback(
    (state: ConsentState) =>
      tSafe(`customers.list.crm.consent.${state}`, { not_asked: "Not asked", subscribed: "Agreed", unsubscribed: "Said no", invalid: "Not valid" }[state]),
    [tSafe],
  );

  const columns = useMemo<DataTableColumn<CustomerListRow>[]>(
    () => [
      {
        id: "customer",
        header: tSafe("customers.columns.customer", "Customer"),
        sortable: true,
        // Who the row is: always shown.
        hideable: false,
        cell: (row) => (
          <div className="flex min-w-0 items-center gap-3">
            <PersonAvatar name={row.name} id={row.id} className="size-8 shrink-0" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5 max-sm:flex-nowrap">
                <span className="text-sm font-medium max-sm:truncate max-sm:font-semibold">{row.name}</span>
                {/* CRM D2: the tier (while loyalty is on) and the group, each in its colour. */}
                <CustomerBadges size="xs" tier={row.tier} group={row.groupName ? { name: row.groupName, colour: row.groupColour ?? null } : null} />
                {!row.isActive ? <StatusBadge domain="customer" state="archived" className="px-1.5 py-0 text-micro" /> : null}
                {row.taxExempt ? (
                  <Badge variant="outline" className={badgeClass}>
                    {tSafe("customers.fields.taxExempt", "Tax exempt")}
                  </Badge>
                ) : null}
              </div>
              <span className="text-muted-foreground block truncate text-xs max-sm:font-normal">
                {[formatPartyPhone(row.phone), row.email, row.company].filter(Boolean).join(" · ") || "—"}
              </span>
            </div>
          </div>
        ),
        // The one column that gives way: it takes what the figures leave, so the last column never scrolls behind an arrow.
        className: "w-full min-w-[16rem] max-w-0",
        phone: "title",
      },
      ...(canReadDues
        ? [
            {
              id: "due",
              header: tSafe("customers.columns.due", "Owes"),
              className: "w-[120px] text-end",
              headerClassName: "text-end",
              sortable: true,
              phone: "end" as const,
              cell: (row: CustomerListRow) => {
                const due = row.balances.due ?? 0;
                // Nothing owed: an empty cell, not a row of zeros.
                return due > 0 ? (
                  <span className="text-sm font-medium tabular-nums">
                    {formatPrice(due)}
                    {onPhone(tSafe("customers.columns.due", "Owes"))}
                  </span>
                ) : null;
              },
            },
          ]
        : []),
      {
        id: "storeCredit",
        header: tSafe("customers.columns.storeCredit", "Store credit"),
        className: "w-[120px] text-end",
        headerClassName: "text-end",
        sortable: true,
        // A phone shows what matters most to the shop: what the customer owes, else the credit they hold.
        phone: "end",
        cell: (row) =>
          row.balances.storeCredit > 0 ? (
            <span className={cn("text-sm tabular-nums", canReadDues && (row.balances.due ?? 0) > 0 && "max-sm:hidden")}>
              {formatPrice(row.balances.storeCredit)}
              {onPhone(tSafe("customers.columns.storeCredit", "Store credit"))}
            </span>
          ) : null,
      },
      {
        id: "tags",
        header: tSafe("customers.fields.tags", "Tags"),
        className: "w-[180px]",
        hideWhenEmpty: (row) => row.tags.length === 0,
        cell: (row) =>
          row.tags.length === 0 ? null : (
            <div className="flex flex-wrap gap-1">
              {row.tags.slice(0, 3).map((entry) => (
                <Badge key={entry} variant="chip" className={badgeClass}>
                  {entry}
                </Badge>
              ))}
              {row.tags.length > 3 ? <span className="text-muted-foreground text-xs">+{row.tags.length - 3}</span> : null}
            </div>
          ),
      },
      ...(loyaltyOn
        ? [
            {
              id: "points",
              label: tSafe("customers.list.crm.columns.points", "Points earned"),
              header: (
                <span title={tSafe("customers.list.crm.pointsHint", "Points earned and kept in all: the tier comes from these.")}>
                  {tSafe("customers.list.crm.columns.points", "Points earned")}
                </span>
              ),
              className: "w-[120px] text-end",
              headerClassName: "text-end",
              sortable: true,
              cell: (row: CustomerListRow) => (
                <span className={`text-sm tabular-nums ${(row.lifetimePoints ?? 0) > 0 ? "" : "text-muted-foreground"}`}>
                  {(row.lifetimePoints ?? 0).toLocaleString(locale)}
                </span>
              ),
            },
          ]
        : []),
      // CRM P11: what they bought, at the viewer's branches, for a sales reader only.
      ...(canReadSales
        ? [
            {
              id: "spent",
              label: tSafe("customers.list.crm.columns.spent", "Spent"),
              header: (
                <span title={tSafe("customers.list.crm.spentHint", "What they bought at your branches, voided sales left out.")}>
                  {tSafe("customers.list.crm.columns.spent", "Spent")}
                </span>
              ),
              className: "w-[120px] text-end",
              headerClassName: "text-end",
              sortable: true,
              cell: (row: CustomerListRow) =>
                (row.purchases?.spent ?? 0) > 0 ? <span className="text-sm tabular-nums">{formatPrice(row.purchases?.spent ?? 0)}</span> : null,
            },
            {
              id: "lastVisit",
              header: tSafe("customers.list.crm.columns.lastVisit", "Last visit"),
              className: "w-[130px]",
              sortable: true,
              cell: (row: CustomerListRow) =>
                row.purchases?.lastAt ? (
                  <span className="text-sm">{dayText.format(new Date(row.purchases.lastAt))}</span>
                ) : (
                  <span className="text-muted-foreground text-sm">{tSafe("customers.list.crm.never", "Never")}</span>
                ),
            },
          ]
        : []),
      {
        id: "birthday",
        header: tSafe("customers.list.crm.columns.birthday", "Birthday"),
        className: "w-[100px]",
        // Mostly empty: shown from the Columns menu by whoever wants it (U7).
        defaultHidden: true,
        cell: (row) =>
          row.birthdayMonth && row.birthdayDay ? (
            <span className="text-sm">{birthdayText.format(new Date(Date.UTC(2000, row.birthdayMonth - 1, row.birthdayDay)))}</span>
          ) : (
            <span className="text-muted-foreground text-sm">—</span>
          ),
      },
      {
        id: "consent",
        header: tSafe("customers.list.crm.columns.consent", "Offers"),
        className: "w-[90px]",
        // One icon per channel in the state's colour (docs/CRM_PLAN.md §14 U7); the words are its tooltip and what a screen reader says.
        cell: (row) => (
          <div className="flex items-center gap-2">
            {(
              [
                ["sms", tSafe("customers.list.crm.sms", "SMS"), row.smsConsent, Smartphone],
                ["email", tSafe("customers.list.crm.email", "Email"), row.emailConsent, Mail],
              ] as const
            ).map(([key, channel, state, Icon]) => {
              const words = tSafe("customers.list.crm.consentOf", "{channel}: {state}", { channel, state: consentLabel(state) });
              return (
                <span key={key} className={CONSENT_CLASS[state]} title={words} data-testid={`consent-${key}-${state}`}>
                  <Icon className="h-4 w-4" aria-hidden />
                  <span className="sr-only">{words}</span>
                </span>
              );
            })}
          </div>
        ),
      },
    ],
    [birthdayText, canReadDues, canReadSales, consentLabel, dayText, formatPrice, locale, loyaltyOn, tSafe],
  );

  const rowActions = useCallback(
    (row: CustomerListRow): DataTableAction[] => {
      const list: DataTableAction[] = [
        {
          id: "open",
          label: tSafe("customers.open", "Open"),
          icon: <Pencil className="h-4 w-4" />,
          onClick: () => router.push(`/customers/${row.id}`),
        },
      ];
      if (canEdit) {
        list.push({
          id: "archive",
          label: row.isActive ? tSafe("customers.archive", "Archive") : tSafe("customers.restore", "Restore"),
          icon: row.isActive ? <Archive className="h-4 w-4" /> : <ArchiveRestore className="h-4 w-4" />,
          onClick: () => void setArchived(row, row.isActive),
        });
      }
      if (canDelete) {
        list.push({
          id: "delete",
          label: tSafe("customers.delete", "Delete"),
          icon: <Trash2 className="h-4 w-4" />,
          variant: "destructive",
          onClick: () => void remove(row),
        });
      }
      return list;
    },
    [canDelete, canEdit, remove, router, setArchived, tSafe],
  );

  const counts = result?.counts;
  const tabs = [
    { id: ANY, label: tSafe("common.all", "All"), count: counts?.all },
    { id: "active", label: tSafe("customers.status.active", "Active"), count: counts?.active },
    ...(canReadDues ? [{ id: "owing", label: tSafe("customers.status.owing", "Owing"), count: counts?.owing }] : []),
    { id: "credit", label: tSafe("customers.status.credit", "With store credit"), count: counts?.credit },
    { id: "archived", label: tSafe("customers.status.archived", "Archived"), count: counts?.archived },
  ];

  const filters: DataTableFilter[] = [
    // One list for the business; the branch a customer was first added at filters it.
    ...(branches.length > 1
      ? [
          {
            id: "branch",
            label: tSafe("customers.form.branch", "Added at"),
            type: "select" as const,
            options: [
              { label: tSafe("customers.allBranches", "All branches"), value: ANY },
              ...branches.map((branch) => ({ label: branch.name, value: branch.id })),
            ],
          },
        ]
      : []),
    {
      id: "group",
      label: tSafe("customers.fields.group", "Group"),
      type: "select",
      options: [
        { label: tSafe("customers.allGroups", "All groups"), value: ANY },
        ...groups.map((group) => ({ label: group.name, value: group.id })),
      ],
    },
    ...(loyaltyOn
      ? [
          {
            id: "tier",
            label: tSafe("customers.list.crm.filters.tier", "Tier"),
            type: "select" as const,
            options: [
              { label: tSafe("customers.list.crm.filters.allTiers", "All tiers"), value: ANY },
              ...tierNames.map((name) => ({ label: name, value: name })),
            ],
          },
        ]
      : []),
    ...(
      [
        ["sms", tSafe("customers.list.crm.filters.sms", "SMS offers")],
        ["email", tSafe("customers.list.crm.filters.email", "Email offers")],
      ] as const
    ).map(([id, label]) => ({
      id,
      label,
      type: "select" as const,
      options: [
        { label: tSafe("customers.list.crm.filters.anyConsent", "Any"), value: ANY },
        ...CONSENT_STATES.map((state) => ({ label: consentLabel(state), value: state })),
      ],
    })),
    {
      id: "birthdayMonth",
      label: tSafe("customers.list.crm.filters.birthdayMonth", "Birthday month"),
      type: "select",
      options: [
        { label: tSafe("customers.list.crm.filters.anyMonth", "Any month"), value: ANY },
        ...Array.from({ length: 12 }, (_, index) => ({
          label: new Intl.DateTimeFormat(locale, { month: "long", timeZone: "UTC" }).format(new Date(Date.UTC(2000, index, 1))),
          value: String(index + 1),
        })),
      ],
    },
    ...(segments.length > 0
      ? [
          {
            id: "segment",
            label: tSafe("marketing.audience.segment", "Segment"),
            type: "select" as const,
            options: [
              { label: tSafe("marketing.audience.allSegments", "All customers"), value: ANY },
              ...segments.map((segment) => ({ label: segment.name, value: segment.id })),
            ],
          },
        ]
      : []),
    ...(tags.length > 0
      ? [
          {
            id: "tag",
            label: tSafe("customers.fields.tags", "Tags"),
            type: "select" as const,
            options: [{ label: tSafe("customers.allTags", "All tags"), value: ANY }, ...tags.map((entry) => ({ label: entry, value: entry }))],
          },
        ]
      : []),
  ];

  // A file download, not a page: the browser saves it and stays here.
  const exportAction: DataTableAction = {
    id: "toolbar-export",
    label: tSafe("customers.export", "Export"),
    icon: <Download className="h-4 w-4" />,
    variant: "outline",
    onClick: () => window.location.assign(`/api/customers/export?${query.toString()}`),
  };
  // Beside the filters, as on the other lists: one Import/Export menu when both are allowed.
  const tableHeader = buildAdminCommerceTableHeader({
    title: tSafe("customers.title", "Customers"),
    addAction: canCreate
      ? { id: "add", label: tSafe("customers.add", "Add customer"), icon: <Plus className="h-4 w-4" />, href: "/customers/new" }
      : undefined,
    // The pages beside this list, as the sidebar has them; Segments for whoever may read them (marketing.view).
    secondaryActions: [
      { id: "groups", label: tSafe("nav.customerGroups", "Groups"), icon: <Users className="h-4 w-4" />, href: "/customers/groups" },
      ...(canFilterBySegment
        ? [{ id: "segments", label: tSafe("nav.customerSegments", "Segments"), icon: <Filter className="h-4 w-4" />, href: "/customers/segments" }]
        : []),
    ],
    importExportAction: !canImport
      ? undefined
      : canCreate
        ? {
            id: "import-export",
            label: tSafe("admin.productsDataTable.actions.importExport", "Import / Export"),
            icon: <ChevronsUpDown className="h-4 w-4" />,
            variant: "outline",
            items: [
              exportAction,
              { id: "toolbar-import", label: tSafe("customers.import.open", "Import"), icon: <Upload className="h-4 w-4" />, onClick: () => setImportOpen(true) },
            ],
          }
        : exportAction,
  });

  return (
    <>
      <DataTable
        data={result?.items ?? []}
        columns={columns}
        keyField="id"
        isLoading={isLoading}
        title={tableHeader.title}
        tabs={tabs}
        activeTab={tab}
        onTabChange={(next) => {
          setTab(next as CustomerStatusFilter);
          setPage(1);
        }}
        actions={tableHeader.actions}
        toolbarActions={tableHeader.toolbarActions}
        toolbarLayout={tableHeader.toolbarLayout}
        tabsVariant={tableHeader.tabsVariant}
        filtersVariant={tableHeader.filtersVariant}
        appearance={tableHeader.appearance}
        stackedTopControls={tableHeader.stackedTopControls}
        showToolbarSortButton={tableHeader.showToolbarSortButton}
        // Which columns show, kept in this browser (docs/CRM_PLAN.md §14 U7).
        columnsKey="customers.list"
        searchable
        searchPlaceholder={tSafe("customers.searchPlaceholder", "Search by name, phone or email…")}
        searchValue={search}
        onSearchChange={(value) => {
          setSearch(value);
          setPage(1);
        }}
        filters={filters}
        filterValues={{ group: groupId, tag, branch: locationId, tier, sms: smsConsent, email: emailConsent, birthdayMonth, segment: segmentId }}
        onFilterChange={(id, value) => {
          if (id === "group") setGroupId(value || ANY);
          if (id === "tag") setTag(value || ANY);
          if (id === "branch") setLocationId(value || ANY);
          if (id === "tier") setTier(value || ANY);
          if (id === "sms") setSmsConsent(value || ANY);
          if (id === "email") setEmailConsent(value || ANY);
          if (id === "birthdayMonth") setBirthdayMonth(value || ANY);
          if (id === "segment") setSegmentId(value || ANY);
          setPage(1);
        }}
        sortColumn={sort?.column}
        sortDirection={sort?.direction}
        onSortChange={(column, direction) => {
          if (!(column in SORT_OF_COLUMN)) return;
          // A figure reads best biggest first; a name, A to Z.
          const fresh = sort?.column !== column;
          setSort({ column: column as SortColumn, direction: fresh ? (column === "customer" ? "asc" : "desc") : direction });
          setPage(1);
        }}
        pagination={
          result ? { page: result.page, pageSize: result.limit, total: result.total, totalPages: result.totalPages } : undefined
        }
        onPageChange={setPage}
        onPageSizeChange={(size) => {
          setPageSize(size);
          setPage(1);
        }}
        onRowClick={(row) => router.push(`/customers/${row.id}`)}
        selectable={canEdit || canSendMessages}
        selectedItems={selected}
        onSelectionChange={setSelected}
        bulkActions={bulkActions}
        rowActions={rowActions}
        rowActionsHeader={tSafe("customers.columns.actions", "Actions")}
        emptyMessage={tSafe("customers.empty", "No customers yet. Add the first one, or import a file.")}
        emptyIcon={<Contact className="h-10 w-10" />}
      />
      {canImport && canCreate ? (
        <CustomerImportDialog
          open={importOpen}
          onOpenChange={setImportOpen}
          canUpdateExisting={canEdit}
          canSetCredit={canManageCredit}
          onFinished={() => void load()}
        />
      ) : null}
      {canEdit ? (
        <CustomerBulkDialog
          prompt={bulkPrompt}
          count={selected.length}
          groups={groups}
          tags={tags}
          onCancel={() => setBulkPrompt(null)}
          onApply={async (value) => {
            if (bulkPrompt === "set_group") await runBulk(selected, "set_group", { groupId: value });
            else if (bulkPrompt && value) await runBulk(selected, bulkPrompt, { tag: value });
          }}
        />
      ) : null}
      {canMerge ? (
        <CustomerMergeDialog
          open={mergePair !== null}
          onOpenChange={(next) => (next ? null : setMergePair(null))}
          keep={mergePair?.keep ?? null}
          drop={mergePair?.drop ?? null}
          onMerged={() => {
            setMergePair(null);
            void load();
          }}
        />
      ) : null}
    </>
  );
}
