"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { AlertTriangle } from "@/components/icons/i/alert-triangle";
import { Filter } from "@/components/icons/i/filter";
import { Pencil } from "@/components/icons/i/pencil";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import { DataTable, type DataTableAction, type DataTableColumn } from "@/components/ui/data-table";
import { Badge } from "@/components/ui/badge";
import { toast } from "@/components/ui/toast-notification";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { localeConfig, type Locale } from "@/config/i18n.config";
import type { SegmentRow } from "@/lib/marketing/segments";
import { useCurrency } from "@/providers/currency-provider";
import { describeRules, type SegmentOptions, type SummaryFormat } from "./segment-summary";
import { SegmentBuilder, type SegmentViewerFlags } from "./segment-builder";

/**
 * Customers → Segments (docs/CRM_PLAN.md §4.7): the segments with who each
 * matches today, and, for marketing.manage, the builder. The line under the
 * title says how a segment differs from a group.
 */
export function SegmentsContent({
  canManage,
  viewer,
  options,
}: {
  canManage: boolean;
  viewer: SegmentViewerFlags;
  options: SegmentOptions;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const { formatPrice } = useCurrency();
  const { confirm } = useConfirmation();
  const [segments, setSegments] = useState<SegmentRow[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [editing, setEditing] = useState<SegmentRow | "new" | null>(null);

  const format = useMemo<SummaryFormat>(() => {
    const months = new Intl.DateTimeFormat(locale, { month: "short", timeZone: "UTC" });
    return {
      money: formatPrice,
      month: (month) => months.format(new Date(Date.UTC(2000, month - 1, 1))),
      language: (code) => localeConfig[code as Locale]?.nativeName ?? code,
    };
  }, [formatPrice, locale]);

  const load = useCallback(async () => {
    setIsLoading(true);
    try {
      setSegments((await apiClient.get<{ segments: SegmentRow[] }>("/api/marketing/segments")).segments);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("marketing.segments.loadFailed", "Segments could not be loaded")));
    } finally {
      setIsLoading(false);
    }
  }, [tSafe]);

  useEffect(() => {
    void load();
  }, [load]);

  const remove = useCallback(
    async (segment: SegmentRow) => {
      const confirmed = await confirm({
        title: tSafe("marketing.segments.deleteTitle", "Delete the segment {name}?", { name: segment.name }),
        description: tSafe(
          "marketing.segments.deleteDescription",
          "No customer is changed. An automatic message that used it goes to everyone who agreed again.",
        ),
        confirmText: tSafe("marketing.segments.delete", "Delete"),
        cancelText: tSafe("common.cancel", "Cancel"),
        variant: "destructive",
      });
      if (!confirmed) return;
      try {
        await apiClient.delete(`/api/marketing/segments/${segment.id}`);
        toast.success(tSafe("marketing.segments.deleted", "Segment deleted"));
        await load();
      } catch (error) {
        toast.error(describeApiError(error, tSafe("marketing.segments.deleteFailed", "The segment was not deleted")));
      }
    },
    [confirm, load, tSafe],
  );

  const columns: DataTableColumn<SegmentRow>[] = [
    {
      id: "name",
      header: tSafe("marketing.segments.name", "Segment"),
      cell: (row) => (
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-body font-medium text-ink">{row.name}</span>
          {row.broken ? (
            <span className="text-status-danger-ink flex items-center gap-1 text-xs">
              <AlertTriangle className="size-3.5" aria-hidden />
              {tSafe("marketing.segments.broken", "Its rules cannot be read; it matches nobody until they are saved again.")}
            </span>
          ) : (
            <span className="flex flex-wrap gap-1">
              {describeRules(row.rules, tSafe, options, format).map((phrase) => (
                <Badge key={phrase} variant="chip" className="font-normal">
                  {phrase}
                </Badge>
              ))}
            </span>
          )}
        </div>
      ),
    },
    {
      id: "count",
      header: tSafe("marketing.segments.customers", "Customers"),
      className: "w-[140px] text-end",
      headerClassName: "text-end",
      cell: (row) =>
        row.count === null ? (
          <span className="text-ink-3 text-caption">{tSafe("marketing.segments.countHidden", "Hidden for you")}</span>
        ) : (
          <span className="text-sm tabular-nums">{row.count.toLocaleString(locale)}</span>
        ),
    },
    {
      id: "updated",
      header: tSafe("marketing.segments.updated", "Changed"),
      className: "w-[160px]",
      cell: (row) => <span className="text-ink-3 text-small">{new Date(row.updatedAt).toLocaleDateString(locale)}</span>,
    },
  ];

  const rowActions = (row: SegmentRow): DataTableAction[] =>
    canManage
      ? [
          { id: "edit", label: tSafe("marketing.segments.edit", "Edit"), icon: <Pencil className="h-4 w-4" />, onClick: () => setEditing(row) },
          {
            id: "delete",
            label: tSafe("marketing.segments.delete", "Delete"),
            icon: <Trash2 className="h-4 w-4" />,
            variant: "destructive" as const,
            onClick: () => void remove(row),
          },
        ]
      : [];

  // The customer list's own header and look (docs/CRM_PLAN.md §14 U1); how a segment differs from a group is the line under the title.
  const tableHeader = buildAdminCommerceTableHeader({
    title: tSafe("marketing.segments.title", "Segments"),
    addAction: canManage
      ? { id: "add", label: tSafe("marketing.segments.add", "New segment"), icon: <Plus className="h-4 w-4" />, onClick: () => setEditing("new") }
      : undefined,
  });
  const explainer = [
    tSafe(
      "marketing.segments.explainer",
      "You put customers in a group by hand, and a group can have its own prices. A segment changes by itself with its rules, and is only for lists and messages.",
    ),
    ...(viewer.limited
      ? [
          tSafe(
            "marketing.segments.limitedNote",
            "You work at some branches only: the counts here are the customers who bought at your branches, and what they bought there.",
          ),
        ]
      : []),
  ].join(" ");

  return (
    <div className="flex flex-col gap-4">
      <DataTable
        data={segments}
        columns={columns}
        keyField="id"
        isLoading={isLoading}
        {...tableHeader}
        description={explainer}
        rowActions={canManage ? rowActions : undefined}
        rowActionsHeader={tSafe("marketing.segments.actions", "Actions")}
        emptyMessage={tSafe(
          "marketing.segments.empty",
          "No segments yet. \"Gold and up who have not come for 60 days\" or \"Birthday this month\" are common ones.",
        )}
        emptyIcon={<Filter className="h-10 w-10" />}
      />
      {editing !== null ? (
        <SegmentBuilder
          segment={editing === "new" ? null : editing}
          viewer={viewer}
          options={options}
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
