"use client";

import { useMemo } from "react";
import { LayoutGrid } from "@/components/icons/i/layout-grid";
import { TriangleAlert } from "@/components/icons/i/triangle-alert";
import { useTranslations } from "next-intl";
import Link from "@/components/language/link";
import { NotLiveStrip } from "@/components/pos/restaurant/tables-screen";
import { useRestaurantFloor } from "@/components/pos/restaurant/use-restaurant-floor";
import { EmptyState } from "@/components/common/empty-state";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { tableStateOf, tabsByTable } from "@/lib/pos/restaurant/tables-model";
import { floorSummary, tillPathOf } from "@/lib/restaurant/tables-board";
import { RESTAURANT_PATHS, type BranchChoice, type PrintTillChoice } from "@/lib/restaurant/restaurant-view";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { NoBranch, RestaurantPageHeader } from "./restaurant-page-header";
import { TablesFloor, type TablesFloorBoard } from "./tables-floor";
import { TablesOrders } from "./tables-orders";
// --- rst-t6 ---
import { QrIntakePanel, useQrFloor } from "./qr/qr-intake-panel";

/**
 * CG-TB (D-464): Restaurant → Tables (`/restaurant/tables`, `restaurant.tables`): the branch's floor as the till sees it now, by the
 * till's own floor hook (`useRestaurantFloor`, the branch's change counter every 4 s, D6): the floors as tabs, each table free, busy
 * (its total, guests, waiter, minutes open) or waiting to be cleared; the tabs at no table beside it; the branch in figures over it.
 *
 * Someone who may open the till (`pos.access`) opens a tab or a table there from a tile. Anyone else watches it read-only and is
 * told why. A branch with no tables says so and leads to Floor plan, for whoever sets it up. A manager who also holds the till's
 * key (`orderTills`) sees which till has each open order under the floor, and may move one to another till or cancel it
 * (`TablesOrders`): the way out for an order whose till cannot finish it. Bookings, blocking a table, a guest's QR orders and
 * the kitchen's unprinted slips are not in v1.1 (PLAN D2; Wave Q).
 */
export function TablesBoard({
  branches,
  branch,
  canOpenTill,
  canSetUp,
  orderTills = null,
}: {
  branches: readonly BranchChoice[];
  branch: BranchChoice | null;
  /** `pos.access`: the tiles lead into the till. */
  canOpenTill: boolean;
  /** `restaurant.manage`: an empty branch leads to Floor plan. */
  canSetUp: boolean;
  /**
   * The branch's tills, for someone who may move or cancel another till's order (`restaurant.manage` and the tab routes' own
   * keys); null or absent for anyone else, who gets no such actions.
   */
  orderTills?: readonly PrintTillChoice[] | null;
}) {
  const t = useTranslations("restaurant.tables");
  const tTill = useTranslations("restaurant.till");
  const formatPrice = useCurrencyFormatter();
  const floor = useRestaurantFloor({ branchId: branch?.id ?? "", enabled: branch !== null, loadFailed: tTill("loadFailed") });
  const floorTabs = useMemo(() => tabsByTable(floor.tabs), [floor.tabs]);
  const summary = useMemo(() => floorSummary(floor.floors, floor.tabs), [floor.floors, floor.tabs]);
  const board = useMemo<TablesFloorBoard>(() => ({ hrefOf: canOpenTill ? tillPathOf : null }), [canOpenTill]);

  // --- rst-t6 --- the guests' QR orders and calls at the branch (Confirm and Reject need the till's key too).
  const qr = useQrFloor(branch?.id ?? null);
  const header = <RestaurantPageHeader title={t("title")} description={t("blurb")} branches={branches} branch={branch} />;

  if (!branch) {
    return (
      <div className="space-y-6">
        {header}
        <NoBranch choose={branches.length > 1} />
      </div>
    );
  }

  let body;
  if (floor.loadError && !floor.plan) {
    body = (
      <div className="bg-card rounded-card shadow-card border" data-tables-error="">
        <EmptyState
          kind="empty"
          icon={<TriangleAlert />}
          title={tTill("loadFailed")}
          description={floor.loadError}
          primary={
            <Button type="button" variant="secondary" onClick={() => void floor.load()}>
              {tTill("retry")}
            </Button>
          }
        />
      </div>
    );
  } else if (!floor.plan) {
    body = (
      <div className="space-y-4 [&_[data-slot=skeleton]]:animate-none" aria-busy="true" data-tables-loading="">
        <Skeleton className="h-14 w-full" />
        <Skeleton className="h-72 w-full" />
      </div>
    );
  } else if (summary.tables === 0) {
    body = (
      <div className="bg-card rounded-card shadow-card border" data-tables-empty="">
        <EmptyState
          kind="empty"
          icon={<LayoutGrid />}
          title={t("empty")}
          description={canSetUp ? undefined : t("askManager")}
          primary={
            canSetUp ? (
              <Button asChild>
                <Link href={`${RESTAURANT_PATHS.floors}?branch=${encodeURIComponent(branch.id)}`} data-tables-set-up="">
                  <LayoutGrid className="size-4" />
                  {t("setUp")}
                </Link>
              </Button>
            ) : null
          }
        />
      </div>
    );
  } else {
    // The tables that want someone: waiting to be cleared, or food ready at the pass.
    const attention = floor.floors
      .flatMap((each) => each.tables)
      .filter((table) => {
        const state = tableStateOf(floorTabs.get(table.id), table);
        return state === "clearing" || state === "ready";
      }).length;
    const figures: Array<{ key: string; label: string; value: number; hint?: string }> = [
      { key: "busy", label: t("summary.occupied"), value: summary.busy, hint: t("summary.ofTables", { count: summary.tables }) },
      { key: "orders", label: t("summary.openOrders"), value: summary.openTabs, hint: formatPrice(summary.openTotal) },
      { key: "covers", label: t("summary.covers"), value: summary.covers },
      ...(attention > 0 ? [{ key: "attention", label: t("summary.attention"), value: attention }] : []),
    ];
    // A quiet floor (every figure 0) says nothing in a strip: it shows once there is something to count (B5).
    const quiet = figures.every((figure) => figure.value === 0);
    body = (
      <>
        {quiet ? null : (
          <StatStrip role="group" aria-label={t("summary.label")} data-tables-summary="">
            {figures.map((figure) => (
              <div key={figure.key} className="contents" data-summary={figure.key}>
                <StatStripCell label={figure.label} value={figure.value} hint={figure.hint} icon={figure.key === "attention" ? <TriangleAlert /> : undefined} tone={figure.key === "attention" ? "rose" : undefined} />
              </div>
            ))}
          </StatStrip>
        )}
        <QrIntakePanel floor={qr.floor} canDecide={canOpenTill} formatPrice={formatPrice} onChanged={() => { qr.reload(); void floor.load().catch(() => undefined); }} />
        <TablesFloor floors={floor.floors} tabs={floor.tabs} now={floor.now} formatPrice={formatPrice} board={board} hint={canOpenTill ? t("openHint") : t("readOnly")} />
        {orderTills ? <TablesOrders tabs={floor.tabs} tills={orderTills} now={floor.now} formatPrice={formatPrice} onChanged={() => void floor.load().catch(() => undefined)} /> : null}
      </>
    );
  }

  return (
    <div className="space-y-4" data-restaurant-tables={branch.id} data-live={floor.live ? "yes" : "no"}>
      {header}
      {floor.live ? null : <NotLiveStrip className="rounded-card" signedOut={floor.signedOut} />}
      {body}
    </div>
  );
}
