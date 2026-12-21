"use client";

import { BellRing } from "@/components/icons/i/bell-ring";
import { useTranslations } from "next-intl";
import { IconTile } from "@/components/common/icon-tile";
import { Button } from "@/components/ui/button";
import type { AttentionRow } from "@/lib/pos/restaurant/floor-attention";
import type { TabIntent } from "@/lib/pos/restaurant/table-actions";
import { openFor } from "@/lib/pos/restaurant/tables-model";
import { cn } from "@/lib/utils";
import type { FloorActions } from "./use-floor-actions";

/**
 * The colour a compact row sits on, and the ink of the wait under its title (D-16: a tint of the colour it sits on, never the
 * amber warning ink on a violet soft, which falls under 4.5:1). Food ready is violet, as the kitchen display's ready column.
 */
const READY_SOFT = "bg-status-violet-soft";
const READY_INK = "text-status-violet-ink";

/** What a row's button does lives with the screen: it owns the floor's writes. */
export interface AttentionRowHandlers {
  actions: FloorActions;
  can: { serve: boolean };
  onOpenTab: (tabId: string, intent: TabIntent) => void;
  /** The row's text was tapped: its table's panel. */
  onSelectTable: (tableId: string) => void;
}

/**
 * D4.3: one request (the header's Needs you popover and the table panel): the reason, how long, and the one button that does the job.
 * In v1.1 the only reason is food ready at the pass ("Mark served"); a guest's QR order or call join with Wave Q.
 */
export function AttentionRowView({ row, now, handlers, compact = false, informOnly = false }: { row: AttentionRow; now: number; handlers: AttentionRowHandlers; compact?: boolean; informOnly?: boolean }) {
  const t = useTranslations("restaurant.till.rt");
  const { actions, can, onOpenTab, onSelectTable } = handlers;
  const minutes = Number.isFinite(Date.parse(row.since)) ? Math.max(0, Math.floor((now - Date.parse(row.since)) / 60_000)) : null;
  const time = minutes === null ? "" : openFor(minutes);
  const title = t("attention.ready", { table: row.tableName });
  const detail = time ? t("common.waiting", { time }) : "";
  const loading = actions.busy !== null && actions.busy === row.tabId;
  const idle = actions.busy === null;
  // TOUCH (owner, 26 Nov): every action 48 high; in the table panel it is the ink pill.
  const actionClass = "h-12 shrink-0 rounded-xl px-4 text-small font-bold";

  const select = () => {
    if (row.tableId) onSelectTable(row.tableId);
    else if (row.tabId) onOpenTab(row.tabId, "review");
  };

  const tabId = row.tabId;
  const action =
    can.serve && tabId ? (
      <Button type="button" variant={compact ? "strong" : "primary"} size="lg" className={actionClass} loading={loading} disabled={!idle} onClick={() => void actions.serveTab(tabId)}>
        {t("attention.markServed")}
      </Button>
    ) : null;

  return (
    <li className={cn("flex items-center gap-3 rounded-2xl px-3 py-2", informOnly ? "min-h-12" : "min-h-16", compact ? READY_SOFT : "bg-card text-foreground lg:odd:last:col-span-2")} data-rt-attention-row={row.kind}>
      <Button type="button" variant={null} size={null} onClick={select} className="flex min-w-0 shrink flex-1 items-center justify-start gap-3 whitespace-normal rounded-control text-start font-normal outline-none focus-visible:ring-[3px] focus-visible:ring-ring-soft focus-visible:ring-offset-0">
        {compact ? null : <IconTile icon={<BellRing />} tone="neutral" size="md" />}
        {/* TOUCH: the request on one line ("T2 · Food is ready"), how long it has waited under it. */}
        <span className="flex min-w-0 flex-col">
          <span className="line-clamp-2 text-body font-semibold text-foreground">{title}</span>
          {detail ? <span className={cn("truncate text-caption font-medium", compact ? READY_INK : "text-status-warning-ink")}>{detail}</span> : null}
        </span>
      </Button>
      {informOnly ? null : action}
    </li>
  );
}
