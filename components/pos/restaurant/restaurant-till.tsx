"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { WifiOff } from "@/components/icons/i/wifi-off";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast-notification";
import type { POSRegisterPlace } from "@/components/pos/pos-terminal";
import { describeRefusal } from "@/lib/api/client";
import { formatCurrency } from "@/lib/intl/money";
import type { TableLink } from "@/lib/pos/pos-deep-link";
import type { POSRestaurantSettings, POSSettings } from "@/lib/pos/pos-types";
import { playPOSSound } from "@/lib/pos/pos-sounds";
import { liveLines, newlyReady, readyByTab, type PickedQty, type TillTab } from "@/lib/pos/restaurant/tab-order";
import type { OpenTabTarget, TabIntent } from "@/lib/pos/restaurant/table-actions";
import type { TabSummary } from "@/lib/pos/restaurant/tables-model";
import { restaurantApi, takeOverAtTill } from "@/lib/restaurant/restaurant-client";
import { CancelOrderDialog } from "./cancel-order-dialog";
import { MoveTableDialog } from "./move-table-dialog";
import { DeliveriesPanel } from "./deliveries-panel";
import { DeliveryOrderDialog } from "./delivery-order-dialog";
import { OpenTabDialog } from "./open-tab-dialog";
import { PickLinesDialog } from "./pick-lines-dialog";
import { TakeOverDialog } from "./take-over-dialog";
import { TillPayTipsButton } from "./till-pay-tips"; // rst-t3
import { TablesScreen } from "./tables-screen";
import { useOrderDialog, type OrderDialog } from "./use-order-dialog";
import { useRestaurantFloor } from "./use-restaurant-floor";
// --- rst-t6 --- guests' QR orders and calls on the floor.
import { QrIntakePanel, QrTableOrdersDialog, useQrFloor } from "@/components/restaurant/qr/qr-intake-panel";
import { QrTableMarksProvider } from "@/components/restaurant/qr/qr-table-marks";

/** One key per attempt: the same open sent again answers the first tab. */
function requestKey(prefix: string): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** What a floor action opens over the Tables screen, on the tab it was asked for. */
type FloorDialog = OrderDialog<"split" | "move" | "cancel">;

/** Another till's order a floor action was refused for: once taken over, that action opens again on it. */
type OwnedOrder = { tab: TillTab; resume: FloorDialog["kind"]; registerId: string | null };

export interface RestaurantTillProps {
  place: POSRegisterPlace;
  settings: POSSettings;
  restaurant: POSRestaurantSettings;
  isOffline: boolean;
  /** "Go to the counter" (offline, or the floor could not be reached). */
  onCounter: () => void;
  /** A link from Restaurant → Tables (`?open=tab|table`), taken once the floor is read. */
  link: TableLink | null;
  onLinkDone: () => void;
  /** The till's one top row: where the Tables screen puts its chips and figures. */
  toolsSlot: HTMLElement | null;
  /** An order to work on at the counter's parts (Add items, or Review and pay): the workspace opens it. */
  onOpenOrder: (tab: TillTab, intent: "add" | "review" | "checkout") => void;
  /** A register of this business by name, to say which till owns an order; null (or absent) when it is not known here. */
  registerNameOf?: (registerId: string | null) => string | null;
}

/**
 * W5-T1 (Posmic `restaurant-till.tsx`, rebuilt for this app's till): the Tables screen of the till. It reads the floor and its
 * open orders (`useRestaurantFloor`, the 4 s change-counter poll), opens an order at a table or at none, honours a board's
 * link to a tab or a table, chimes when food is ready at the pass, and runs the floor's own dialogs: Split bill (moving lines
 * to an order of their own, PLAN D2), Move table and Cancel order (`useOrderDialog`: a refused write keeps the dialog on
 * the order as it now stands, and a cancel that voids items the kitchen has asks a colleague's PIN when this person may not
 * void). An order another till owns is offered to be taken over, and the refused action then opens again. An order's items
 * and its payment are not here: they are
 * worked on the counter's own parts ("Add items on the same till"), which the workspace opens with `onOpenOrder`. Tables are
 * online only (D7): offline the screen says so and leads to the counter, whose sales still work.
 *
 * Not in v1.1 here: merging orders, reprinting kitchen slips and printing the bill from the floor (their panel entries are
 * not drawn), bookings, the waitlist, deliveries, tips and guests' QR orders (PLAN D2, Wave Q).
 */
export function RestaurantTill({ place, settings, restaurant, isOffline, onCounter, link, onLinkDone, toolsSlot, onOpenOrder, registerNameOf }: RestaurantTillProps) {
  const t = useTranslations("restaurant.till");
  const tOrder = useTranslations("restaurant.till.order");
  const branchId = place.branchId;
  const registerId = place.registerId;
  const formatPrice = useCallback((amount: number) => formatCurrency(amount, settings.currency), [settings.currency]);

  // Food ready at the pass for an order: chimed and said once per new ready line (the first read only learns what is ready).
  const readySeen = useRef<Map<string, number> | null>(null);
  const chimeForReady = useCallback(
    (tabs: TabSummary[]) => {
      const ready = newlyReady(readySeen.current, tabs);
      readySeen.current = readyByTab(tabs);
      if (ready.length === 0) return;
      playPOSSound("orderComplete");
      for (const tab of ready) toast.success(t("foodReady", { label: tab.label }));
    },
    [t],
  );
  // rst-t4: the delivery order and hand-in dialogs.
  const [deliveryOpen, setDeliveryOpen] = useState(false);
  const [handInOpen, setHandInOpen] = useState(false);
  const floor = useRestaurantFloor({ branchId, enabled: !isOffline, loadFailed: t("loadFailed"), onTabs: chimeForReady });
  const { floors, tabs, now, load } = floor;

  const [mineOnly, setMineOnly] = useState(false);
  const [opening, setOpening] = useState<OpenTabTarget | null>(null);
  const [opens, setOpens] = useState(false);
  const [owned, setOwned] = useState<OwnedOrder | null>(null);
  const [taking, setTaking] = useState(false);
  const [tapTable, setTapTable] = useState<string | null>(null);
  // --- rst-t6 --- the branch's waiting QR orders and calls; a table with a waiting QR order opens it, not "how many guests".
  const qr = useQrFloor(branchId, !isOffline);
  const [qrTable, setQrTable] = useState<string | null>(null);
  const startOrder = useCallback(
    (target: OpenTabTarget) => {
      if (target.kind === "table" && qr.floor.orders.some((order) => order.tableId === target.tableId)) setQrTable(target.tableId);
      else setOpening(target);
    },
    [qr.floor.orders],
  );
  const qrMarks = useMemo(() => ({ orders: new Set(qr.floor.orders.map((order) => order.tableId)), calls: new Set(qr.floor.calls.map((call) => call.tableId)) }), [qr.floor]);
  // One open per attempt: a retry after a lost answer sends the same key and gets the same tab.
  const openKey = useRef<string | null>(null);

  const reload = useCallback(() => void load().catch(() => undefined), [load]);

  // The floor's dialogs on an order. Another till's order is offered to be taken over; the action then opens again.
  const orders = useOrderDialog<FloorDialog["kind"]>({
    registerId,
    words: { readFailed: t("loadFailed"), writeFailed: tOrder("writeFailed"), closedElsewhere: (label) => t("closedElsewhere", { label }) },
    onSettled: reload,
    onOwned: (at, ownerRegisterId) => setOwned({ tab: at.tab, resume: at.kind, registerId: ownerRegisterId }),
  });
  const { dialog, readTab } = orders;
  const showDialog = orders.show;
  const busy = orders.busy || taking;

  /** Every way into an order from the floor (the panel, a tap, the strip, the list of orders at no table). */
  const openFrom = useCallback(
    async (id: string, intent: TabIntent) => {
      const tab = await readTab(id);
      if (!tab) return;
      if (tab.status !== "open") {
        toast.warning(t("closedElsewhere", { label: tab.label }));
        reload();
        return;
      }
      if (intent === "add" || intent === "review" || intent === "checkout") onOpenOrder(tab, intent);
      else if (intent === "split" || intent === "move" || intent === "cancel") showDialog({ kind: intent, tab });
      // `merge` and `slips` are not offered by this till (TablesScreen `offers`); a stray one opens the review.
      else onOpenOrder(tab, "review");
    },
    [onOpenOrder, readTab, reload, showDialog, t],
  );

  // A link from Restaurant → Tables, once the floor is read: its tab opened (this branch's, still open), or its table tapped.
  const linkTaken = useRef<TableLink | null>(null);
  useEffect(() => {
    if (!link || linkTaken.current === link || !floor.ready || isOffline) return;
    linkTaken.current = link;
    onLinkDone();
    if (link.kind === "table") {
      setTapTable(link.id);
      return;
    }
    void (async () => {
      const tab = await readTab(link.id);
      if (!tab) return;
      if (tab.locationId !== branchId) toast.error(t("link.otherBranch", { branch: place.branchName }));
      else if (tab.status !== "open") toast.warning(t("closedElsewhere", { label: tab.label }));
      else onOpenOrder(tab, "review");
    })();
  }, [branchId, floor.ready, isOffline, link, onLinkDone, onOpenOrder, place.branchName, readTab, t]);

  const openTab = async (details: { guests: number | null; label: string | null }) => {
    if (!opening || opens) return;
    setOpens(true);
    openKey.current ??= requestKey("open");
    try {
      const opened = await restaurantApi.openTab(
        {
          locationId: branchId,
          registerId,
          ...(opening.kind === "table" ? { kind: "table" as const, tableId: opening.tableId } : { kind: opening.kind, label: details.label }),
          guests: details.guests,
          clientRequestId: openKey.current,
        },
        registerId,
      );
      openKey.current = null;
      setOpening(null);
      reload();
      onOpenOrder(opened, "add");
    } catch (error) {
      toast.error(describeRefusal(error, t("openFailed")));
      reload();
    } finally {
      setOpens(false);
    }
  };

  const split = (at: FloorDialog, picked: PickedQty[], label: string | null) =>
    void orders.write(at, () => restaurantApi.splitTab(at.tab.id, { version: at.tab.version, lines: picked, label, clientRequestId: requestKey("split") }, registerId), tOrder("splitDone", { label: at.tab.label }));
  const move = (at: FloorDialog, tableId: string) =>
    void orders.write(at, () => restaurantApi.transferTab(at.tab.id, { version: at.tab.version, tableId, clientRequestId: requestKey("move") }, registerId), tOrder("moved", { label: at.tab.label }));

  /** The order another till owns, taken over to this one: the action that was refused opens again, on the order as it then stands. */
  const takeOver = async () => {
    if (!owned || busy) return;
    setTaking(true);
    try {
      const taken = await takeOverAtTill(owned.tab.id, registerId);
      toast.success(tOrder("owned.taken", { label: taken.label }));
      setOwned(null);
      showDialog({ kind: owned.resume, tab: taken });
    } catch (error) {
      toast.error(describeRefusal(error, tOrder("owned.failed")));
    } finally {
      setTaking(false);
      reload();
    }
  };

  const freeTables = useMemo(() => {
    const busyTables = new Set(tabs.map((tab) => tab.tableId).filter(Boolean));
    return floors.map((each) => ({ ...each, tables: each.tables.filter((table) => !busyTables.has(table.id)) })).filter((each) => each.tables.length > 0);
  }, [floors, tabs]);

  if (isOffline) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center" data-restaurant-offline="">
        <WifiOff aria-hidden className="size-8 text-ink-3" />
        <p className="max-w-sm text-body text-ink-2">{t("offline")}</p>
        <Button variant="strong" size="lg" type="button" onClick={onCounter} data-restaurant-to-counter="">
          {t("toCounter")}
        </Button>
      </div>
    );
  }

  const sentOf = (tab: TillTab) => liveLines(tab).filter((line) => line.status === "sent").length;

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-restaurant-till={branchId}>
      {/* rst-t3: Pay tips out of this register's drawer (managers). */}
      {registerId ? <TillPayTipsButton slot={toolsSlot} registerId={registerId} locationId={branchId} formatPrice={formatPrice} /> : null}
      <QrIntakePanel className="mx-3 mt-2" floor={qr.floor} canDecide registerId={registerId} formatPrice={formatPrice} onChanged={() => { qr.reload(); reload(); }} />
      <QrTableMarksProvider value={qrMarks}>
      <TablesScreen
        floors={floors}
        tabs={tabs}
        now={now}
        registerId={registerId}
        formatPrice={formatPrice}
        mine={{ id: settings.cashierId, only: mineOnly, onChange: setMineOnly }}
        tapOpensOrder={restaurant.tapOpensOrder}
        can={{ seeTotals: settings.canSeeExpectedCash !== false, serve: true }}
        offers={{ merge: false, slips: false, printBill: false }}
        topBar={{ slot: toolsSlot }}
        tapTable={tapTable}
        onTapTable={(found) => {
          setTapTable(null);
          if (!found) toast.error(t("link.tableMissing", { branch: place.branchName }));
        }}
        onStartOrder={startOrder}
        deliveries={{ onDelivery: () => setDeliveryOpen(true), onHandIn: () => setHandInOpen(true) }}
        onOpenTab={(id, intent) => void openFrom(id, intent)}
        onPrintBill={() => undefined}
        onChanged={reload}
        status={{ ready: floor.ready, loadError: floor.loadError, live: floor.live, signedOut: floor.signedOut, onRetry: reload }}
      />
      </QrTableMarksProvider>
      <QrTableOrdersDialog floor={qr.floor} tableId={qrTable} canDecide registerId={registerId} formatPrice={formatPrice} onChanged={() => { qr.reload(); reload(); }} onClose={() => setQrTable(null)} />
      {/* rst-t4 (posmic CG-35): a delivery order taken here opens on Add items; riders hand in what they collected. */}
      <DeliveryOrderDialog
        open={deliveryOpen}
        branchId={branchId}
        registerId={registerId}
        onClose={() => setDeliveryOpen(false)}
        onTaken={(tabId) => {
          setDeliveryOpen(false);
          reload();
          void openFrom(tabId, "add");
        }}
      />
      <DeliveriesPanel open={handInOpen} branchId={branchId} registerId={registerId} formatPrice={formatPrice} onClose={() => setHandInOpen(false)} onTakenIn={reload} />
      <OpenTabDialog target={opening} askGuests={restaurant.askGuests} busy={opens} onCancel={() => setOpening(null)} onOpen={(details) => void openTab(details)} />
      <PickLinesDialog
        mode={dialog?.kind === "split" ? "split" : null}
        lines={dialog ? liveLines(dialog.tab) : []}
        busy={busy}
        formatPrice={formatPrice}
        onCancel={orders.close}
        onConfirm={(picked, extra) => dialog && split(dialog, picked, extra.label)}
      />
      <MoveTableDialog
        open={dialog?.kind === "move"}
        label={dialog?.tab.label ?? ""}
        floors={freeTables}
        busy={busy}
        onCancel={orders.close}
        onMove={(tableId) => dialog && move(dialog, tableId)}
      />
      <CancelOrderDialog
        open={dialog?.kind === "cancel"}
        label={dialog?.tab.label ?? ""}
        sentCount={dialog ? sentOf(dialog.tab) : 0}
        paidAmount={0}
        busy={busy}
        approval={dialog?.kind === "cancel" ? orders.cancelApproval : null}
        formatPrice={formatPrice}
        onClose={orders.close}
        onConfirm={(reason, approval) => dialog && void orders.cancel(dialog, reason, approval, tOrder("cancelled", { label: dialog.tab.label }))}
      />
      <TakeOverDialog
        open={owned !== null}
        label={owned?.tab.label ?? ""}
        ownerName={owned ? (registerNameOf?.(owned.registerId) ?? null) : null}
        busy={busy}
        onTakeOver={() => void takeOver()}
        onClose={() => setOwned(null)}
      />
    </div>
  );
}
