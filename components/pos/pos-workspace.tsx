"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";
import { ArrowLeftRight } from "@/components/icons/i/arrow-left-right";
import { MonitorSmartphone } from "@/components/icons/i/monitor-smartphone";
import { Store } from "@/components/icons/i/store";
import { useHeaderToolsSlot } from "@/components/layout/header-tools-slot";
import { POSTerminal, type POSMobileTab, type POSRegisterPlace } from "@/components/pos/pos-terminal";
import { POSSearchBar, type POSScanFeedback } from "@/components/pos/pos-search-bar";
import { POSOfflineBanner } from "@/components/pos/pos-offline-banner";
import { POSOfflineLocked } from "@/components/pos/pos-offline-locked";
import { POSOfflineReviewDialog } from "@/components/pos/pos-offline-review-dialog";
import { POSRegisterPicker } from "@/components/pos/pos-register-picker";
import { toast } from "@/components/ui/toast-notification";
import { cn } from "@/lib/utils";
import { formatCurrency } from "@/lib/intl/money";
import { cleanScannedCode } from "@/lib/catalog/barcodes";
import { getPurchasableQuantity } from "@/lib/products/stock-policy";
import { customerPriceOf, type CustomerPricing } from "@/lib/customers/group-pricing";
import { withTillOversellPolicy, type ScaleBarcodeMode } from "@/lib/settings/sections/pos";
import { resolvePOSBarcodeMatch } from "@/lib/products/barcode-lookup";
import { isQuotationNumber } from "@/lib/pos/quotation-cart";
import { isKioskOrderNumber } from "@/lib/kiosk/order-number";
import { scaleLineQuantity } from "@/lib/barcode/scale-barcode";
import { findOfflineSerial, findScaleLabelProduct } from "@/lib/pos/offline-catalog";
import { findTillSerial, type TillSerialMatch } from "@/components/pos/serial/till-serial";
import { configurePOSSounds, playPOSSound } from "@/lib/pos/pos-sounds";
import { usePOSOffline } from "@/hooks/use-pos-offline";
import { usePOSHardwareScanner } from "@/hooks/use-pos-hardware-scanner";
import { useApplyOnChange } from "@/hooks/use-apply-on-change";
import { useHydrated } from "@/hooks/use-client-value";
import { offlineSessionWindowMs } from "@/lib/pos/offline-session";
import { getHeldOrders, heldOrdersScope } from "@/lib/pos/held-orders";
import { clearDeviceRegister, pushRecentRegister, readDeviceRegister, readRecentRegisters, writeDeviceRegister } from "@/lib/pos/register-device";
import { readTillLayout, writeTillLayout, type POSTillLayout } from "@/lib/pos/till-layout";
import type { POSCartItem, POSCartModifier, POSCategory, POSPack, POSProduct, POSSettings, POSVariant } from "@/lib/pos/pos-types";
// Posmic CG-37 (D-490): a line sold in a pack (a carton of 24), priced as the server prices it.
import { cartPackOf, packLineId, packLinePrices, packsOf } from "@/lib/pack-units/pack-cart";
import { wholePacks } from "@/lib/till-core/pack-units";
import { modifiedUnitPrice, modifierLineId } from "@/lib/pos/restaurant/modifier-price";
import { ModifierPickerDialog } from "@/components/pos/restaurant/modifier-picker-dialog";
import type { TillBranch } from "@/lib/locations/registers";
import { getProductKindHandler, interceptAdd, type TillAddExtra } from "@/components/pos/till-extensions";
import { piecedLineOf } from "@/lib/hardware/till-hardware";
import { comboCartFields, comboMaxStock, newCartShortage, type CartShortage } from "@/lib/pos/combo-cart";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { TerminalTabOrder } from "@/components/pos/pos-terminal";
import { RestaurantTill } from "@/components/pos/restaurant/restaurant-till";
import { OrderedRow, TabOrderTitle, TillModeSwitch } from "@/components/pos/restaurant/tab-order-parts";
import { RemoveItemDialog } from "@/components/pos/restaurant/remove-item-dialog";
import { TakeOverDialog } from "@/components/pos/restaurant/take-over-dialog";
import { useLineRemoval } from "@/components/pos/restaurant/use-line-removal";
import { useSoldOut } from "@/components/pos/restaurant/use-sold-out";
import { useTabOrder } from "@/components/pos/restaurant/use-tab-order";
import { parsePosIntent, takeTableLink, type TableLink } from "@/lib/pos/pos-deep-link";
import { orderedQty, payBlockOf, removableRows, sendCount, stageRows, tabCartOf, tillModeAtStart, type PayBlock, type TillMode, type TillTab } from "@/lib/pos/restaurant/tab-order";
import { roomsAtStart, TillRooms, TillRoomsSwitch } from "@/components/hotel/room-map/till-rooms";

/**
 * The register page's client root (main-app's pos-workspace, re-homed on
 * M2's Register): which register this device stands at, the search and scan
 * bar, the offline state, and the terminal under them.
 *
 * The register is CLIENT state, remembered per device
 * (lib/pos/register-device.ts): a till is a physical machine, and two
 * machines in one shop sell at two registers. The server still decides what
 * the id is ALLOWED to be — every request carrying it goes back through
 * `loadTillRegister` — so this holds a preference, never an authority.
 */

type POSStockStatusFilter = "all" | "in_stock" | "out_of_stock";
type POSScanSource = "hardware" | "camera";
type POSScanQueueItem = { code: string; source: POSScanSource };
type POSBarcodeApiResponse = {
  success?: boolean;
  code?: string;
  message?: string;
  data?: {
    status?: "matched";
    match?: { field: "barcode" | "sku" | "scale"; scope: "product" | "variant"; product: POSProduct; variant?: POSVariant; pack?: POSPack };
    /** CRM 2 P44: the code was a scale's label: what it printed. */
    scale?: POSScaleLabel;
  };
};
/** CRM 2 P44: a scale label's weight or price (lib/barcode/scale-barcode.ts). */
type POSScaleLabel = { mode: ScaleBarcodeMode; value: number };

interface POSWorkspaceProps {
  settings: POSSettings;
  /** Every register this cashier may stand at, grouped by branch, as the server render saw it. */
  branches: TillBranch[];
  cashierName: string | null;
}

/** Why a table's order cannot be paid yet, as the review says it (`restaurant.till` messages). */
const PAY_BLOCK_WORDS: Record<PayBlock, string> = { round: "order.sendFirst", unsent: "order.unsentFirst", held: "order.heldFirst", empty: "order.nothingToPay" };

function placeOf(branches: TillBranch[], registerId: string | null): POSRegisterPlace | null {
  if (!registerId) return null;
  for (const branch of branches) {
    const register = branch.registers.find((row) => row.id === registerId);
    if (register) {
      return {
        registerId: register.id,
        registerName: register.name,
        registerCode: register.code,
        branchId: branch.id,
        branchName: branch.name,
        receiptPrefix: register.receiptPrefix,
        printerProfile: register.printerProfile,
        drawerKick: register.drawerKick,
      };
    }
  }
  return null;
}

export function POSWorkspace({ settings, branches: initialBranches, cashierName }: POSWorkspaceProps) {
  const t = useTranslations("pos");

  const [searchQuery, setSearchQuery] = React.useState("");
  const [scanQuery, setScanQuery] = React.useState("");
  const [stockStatus, setStockStatus] = React.useState<POSStockStatusFilter>("all");
  const [isScanResolving, setIsScanResolving] = React.useState(false);
  const [showCameraScanner, setShowCameraScanner] = React.useState(false);
  const [scanQueueLength, setScanQueueLength] = React.useState(0);
  const [lastScanFeedback, setLastScanFeedback] = React.useState<POSScanFeedback | null>(null);
  const searchInputRef = React.useRef<HTMLInputElement>(null);
  const scanInputRef = React.useRef<HTMLInputElement>(null);
  const scanQueueRef = React.useRef<POSScanQueueItem[]>([]);
  const isScanResolvingRef = React.useRef(false);
  const [mobileTab, setMobileTab] = React.useState<POSMobileTab>("products");
  const [cart, setCart] = React.useState<POSCartItem[]>([]);
  // The attached customer's group pricing (the terminal reports it): new items are priced for them.
  const [customerPricing, setCustomerPricing] = React.useState<CustomerPricing | null>(null);
  const [products, setProducts] = React.useState<POSProduct[]>([]);
  const [categories, setCategories] = React.useState<POSCategory[]>([]);
  const [layout, setLayout] = React.useState<POSTillLayout>("beam");
  // Where the till's rail goes (every layout, wide screens): on the page, left of the bar and the terminal.
  const [railSlot, setRailSlot] = React.useState<HTMLDivElement | null>(null);
  // Where the terminal puts the drawer and the sales: in the toolbar, after the register badge (wide screens).
  const [toolbarSlot, setToolbarSlot] = React.useState<HTMLDivElement | null>(null);
  const changeLayout = React.useCallback((next: POSTillLayout) => {
    setLayout(next);
    writeTillLayout(next);
  }, []);

  // Which register this device stands at.
  const [branches, setBranches] = React.useState<TillBranch[]>(initialBranches);
  const [registerId, setRegisterId] = React.useState<string | null>(null);
  const [needsPick, setNeedsPick] = React.useState(false);
  const [hasBooted, setHasBooted] = React.useState(false);
  const [recentRegisterIds, setRecentRegisterIds] = React.useState<string[]>([]);
  const [isSaleBusy, setIsSaleBusy] = React.useState(false);
  const [showOfflineReview, setShowOfflineReview] = React.useState(false);

  const offline = usePOSOffline({
    registerId,
    initialProducts: [],
    initialCategories: [],
    initialSnapshot: null,
    sessionWindowMs: offlineSessionWindowMs(settings.offlineHours),
  });
  const { reportReachable, reportUnreachable } = offline;

  // W5-T1 (ui-spec 2.2, O3): a restaurant's till works its tables or the counter, and a table's order on the counter's own
  // parts ("Add items on the same till"). Off, or without `restaurant.tables`, none of this draws and the till is unchanged.
  const tRestaurant = useTranslations("restaurant.till");
  const restaurant = settings.restaurant;
  const tablesOn = restaurant?.tables === true;
  const [tillMode, setTillMode] = React.useState<TillMode>("counter");
  const [tableLink, setTableLink] = React.useState<TableLink | null>(null);
  const [tablesToolsSlot, setTablesToolsSlot] = React.useState<HTMLDivElement | null>(null);
  const tabOrder = useTabOrder({ registerId });
  const order = tabOrder.order;
  const lineRemoval = useLineRemoval({ tab: order?.tab ?? null, registerId, sending: tabOrder.sending, removeLine: tabOrder.removeLine });
  // Leaving an order with new items not sent: where to, once the person says what becomes of them.
  const [leaving, setLeaving] = React.useState<TillMode | null>(null);
  // Leaving an order settles its last add first (`settleThenLeave`): nothing is added to the order meanwhile. The ref is what
  // the add reads (state lags a render behind a tap); the state draws the till as busy.
  const [settling, setSettling] = React.useState(false);
  const settlingRef = React.useRef(false);
  const roundRef = React.useRef(tabOrder.round);
  React.useEffect(() => {
    roundRef.current = tabOrder.round;
  }, [tabOrder.round]);
  const showTables = tablesOn && tillMode === "tables";
  const tablesView = showTables && !order;
  // D-820 (posify port): a hotel's till works its rooms or the counter (settings.hotel: the seat may read the front desk).
  const [roomsShown, setRoomsShown] = React.useState(false);
  const [roomFloorsSlot, setRoomFloorsSlot] = React.useState<HTMLDivElement | null>(null);
  const roomsView = Boolean(settings.hotel) && roomsShown;
  /**
   * A board's link to a tab or a table (?open=tab|table), taken off the address bar for the Tables screen. Only where it can
   * be honoured, so it is called as the Tables screen comes up online: offline the link stays in the address bar, for the
   * Tables screen once the connection is back.
   */
  const takeBoardLink = () => {
    const link = takeTableLink();
    if (link) setTableLink(link);
  };

  // The device's register is readable only once hydrated.
  const hydrated = useHydrated();
  useApplyOnChange([hydrated], () => {
    if (!hydrated) return;
    setHasBooted(true);
    setLayout(readTillLayout());
    if (settings.hotel) setRoomsShown(roomsAtStart(offline.isOffline));
    // W5-T1: where the till opens (Settings → Restaurant, a link from the board, a counter's own link). Offline that is the
    // counter, and the board's link is left in the address bar.
    if (tablesOn) {
      const start = tillModeAtStart({ restaurant, offline: offline.isOffline || (typeof navigator !== "undefined" && navigator.onLine === false), intent: parsePosIntent(window.location.search) });
      setTillMode(start);
      if (start === "tables") takeBoardLink();
    }
    setRecentRegisterIds(readRecentRegisters());
    const stored = readDeviceRegister();
    const all = branches.flatMap((branch) => branch.registers);
    if (stored && all.some((register) => register.id === stored)) {
      setRegisterId(stored);
      return;
    }
    if (all.length === 1 && !stored) {
      setRegisterId(all[0]!.id);
      writeDeviceRegister(all[0]!.id);
      return;
    }
    // Never asked, or the remembered register is gone: ask before the first sale.
    setNeedsPick(true);
  });

  /**
   * Re-read which registers exist when the cashier comes back to the tab: a
   * register is left open for a whole shift, and an admin may deactivate one
   * under it. Focus rather than an interval.
   */
  React.useEffect(() => {
    let cancelled = false;
    const refresh = async () => {
      if (typeof document !== "undefined" && document.hidden) return;
      try {
        const res = await fetch("/api/pos/registers");
        const json = await res.json();
        if (!cancelled && json?.success && Array.isArray(json.data?.branches)) setBranches(json.data.branches);
      } catch {
        // Offline, or mid-deploy: the list the page rendered with still stands.
      }
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);

  const place = React.useMemo(() => placeOf(branches, registerId), [branches, registerId]);
  // W5-T1: the kitchen's sold-out marks at this branch, while the restaurant is on: refused as they are added, counter or order.
  const soldOut = useSoldOut(place?.branchId ?? null, { enabled: restaurant?.on === true, offline: offline.isOffline });
  const registerVanished = Boolean(registerId) && hasBooted && !place;

  // The terminal hands its "park the sale" action up, so a register switch can park first.
  const holdSaleRef = React.useRef<((label: string) => boolean) | null>(null);
  const registerHoldSale = React.useCallback((hold: ((label: string) => boolean) | null) => {
    holdSaleRef.current = hold;
  }, []);
  // docs/QUOTATION_PLAN.md §4.6: a quotation's number scanned opens it, when the terminal may open one.
  const openQuotationRef = React.useRef<((number: string) => void) | null>(null);
  const registerQuotationScan = React.useCallback((open: ((number: string) => void) | null) => {
    openQuotationRef.current = open;
  }, []);
  const openKioskOrderRef = React.useRef<((number: string) => void) | null>(null);
  const registerKioskScan = React.useCallback((open: ((number: string) => void) | null) => {
    openKioskOrderRef.current = open;
  }, []);

  const commitRegister = React.useCallback(
    (nextId: string) => {
      const next = placeOf(branches, nextId);
      if (!next) return;
      // The register it already stands at: nothing moves, and nothing is emptied. (Emptied, the
      // grid's query would not change, so the products and categories never came back.)
      if (nextId === registerId && place) {
        setNeedsPick(false);
        return;
      }
      // Moving: an open sale is parked at the register it was rung up at first.
      if (place && cart.length > 0) {
        const parked = holdSaleRef.current?.(t("register.holdLabel", { register: place.registerName }));
        if (!parked) return;
      }
      setRegisterId(nextId);
      writeDeviceRegister(nextId);
      pushRecentRegister(nextId);
      setRecentRegisterIds(readRecentRegisters());
      setNeedsPick(false);
      setProducts([]);
      setCategories([]);
      toast.success(t("register.nowSellingAt", { register: next.registerName, branch: next.branchName }));
    },
    [branches, cart.length, place, registerId, t],
  );

  /** Ask which register to move to; the open sale is parked only once another is picked. */
  const requestRegisterSwitch = React.useCallback(() => {
    if (isSaleBusy || order) return toast.error(t("register.busy"));
    setNeedsPick(true);
  }, [isSaleBusy, order, t]);
  // Asked to switch, the question can be put away; the first pick cannot.
  const cancelRegisterPick = React.useCallback(() => setNeedsPick(false), []);

  // The register went away under the cashier (deactivated, or unassigned). An
  // empty counter asks again; one with a sale on it blocks the next payment.
  useApplyOnChange([registerVanished, cart.length], () => {
    if (registerVanished && cart.length === 0) {
      clearDeviceRegister();
      setRegisterId(null);
      setNeedsPick(true);
    }
  });
  const saleBlockedReason = registerVanished && cart.length > 0 ? t("register.saleBlocked") : null;

  React.useEffect(() => {
    configurePOSSounds(settings.sounds);
  }, [settings.sounds]);

  const oversellPolicy = offline.snapshot?.settings.pos.oversellPolicy ?? "product";
  // CRM 2 P44: how this business's scale prints its labels, for a scan the server cannot answer.
  const offlineScaleBarcodes = offline.snapshot?.settings.pos.scaleBarcodes;
  const shortageText = React.useCallback(
    (short: CartShortage, oversell: boolean) =>
      t(oversell ? "combo.shortBelowZero" : "combo.short", { name: short.name, onHand: short.onHand, need: short.need, unit: short.unit }),
    [t],
  );
  /** What one unit costs on a new line: the branch's price, then the attached customer's group price over it. */
  const linePriceOf = React.useCallback(
    (product: POSProduct, variant?: POSVariant) => {
      const shelfPrice = variant ? variant.price : product.price;
      const groupPrices = product.combo ? undefined : variant ? variant.groupPrices : product.groupPrices;
      return customerPriceOf({ listPrice: shelfPrice, kind: product.kind, groupPrices, pricing: customerPricing, currency: settings.currency }).price;
    },
    [customerPricing, settings.currency],
  );

  /**
   * `scaled` (CRM 2 P44): a scale label's line, at the quantity it printed or priced. Each label
   * is its own line (two packs of fish weigh differently), never added onto another.
   */
  // W5-T1: while a table's order is open the cart is its round of new items; an item added from its review starts the next round.
  const setActiveCart = order ? tabOrder.setRound : setCart;
  const reviewing = order?.phase === "review";
  const setOrderPhase = tabOrder.setPhase;
  // BT port wave 2: a module that asked first (the cut pieces) adds the item again with what it picked.
  const addAgain = React.useRef<((product: POSProduct, variant?: POSVariant, scaled?: { quantity: number }, serial?: string, extra?: TillAddExtra | null, modifiers?: POSCartModifier[], pack?: POSPack) => void) | null>(null);
  // rst-t1 (posmic RST2, D-326): an item with options waits on the picker, then is added again with what was chosen.
  const [modifierPick, setModifierPick] = React.useState<{ product: POSProduct; variant?: POSVariant; proceed: (chosen: POSCartModifier[]) => void } | null>(null);
  const addToCart = React.useCallback(
    (product: POSProduct, variant?: POSVariant, scaled?: { quantity: number }, serial?: string, extra?: TillAddExtra | null, modifiers?: POSCartModifier[], pack?: POSPack) => {
      // Leaving the order, its last add being settled: an item added now would be dropped with the order.
      if (settlingRef.current) return;
      // W5-T1 (Posmic W7.T2): an item the kitchen marked sold out is not added, at the counter or to an order.
      const mark = soldOut.markOf(product._id, variant?._id);
      if (mark) {
        toast.error(t("soldOutToday", { name: variant?.name ? `${product.name} - ${variant.name}` : product.name }));
        playPOSSound("error");
        return;
      }
      if (reviewing) setOrderPhase("add");
      // A kind a module takes over (L1: a gift card's amount is chosen in its own dialog).
      const handler = getProductKindHandler(product.kind);
      if (handler) {
        handler({
          product,
          variant,
          addLine: (line) => {
            // A kind's own dialog can answer after the till began leaving the order.
            if (settlingRef.current) return;
            setActiveCart((prev) => [...prev, line]);
            playPOSSound("addToCart");
          },
        });
        return;
      }
      if (modifiers === undefined && product.modifierGroups?.length && !product.combo) {
        setModifierPick({ product, variant, proceed: (chosen) => addAgain.current?.(product, variant, scaled, serial, extra, chosen, pack) });
        return;
      }
      if (extra === undefined && !product.combo && !scaled && !serial && interceptAdd({ product, variant, proceed: (picked) => addAgain.current?.(product, variant, scaled, serial, picked, modifiers, pack) })) return;
      const pieced = piecedLineOf(extra ?? null, product.unit.decimals);
      // Posmic CG-37 (D-490): a pack's line is its own line (and its options').
      const itemId = packLineId(modifierLineId(variant ? `${product._id}-${variant._id}` : product._id, modifiers) + (pieced ? pieced.idSuffix : ""), pack);
      // The branch's price, then the attached customer's group price over it (lib/customers/group-pricing.ts).
      // A combo sells at its own price, worked out from its parts (docs/COMBO_PLAN.md P6).
      const unitShelfPrice = variant ? variant.price : product.price;
      const groupPrices = product.combo ? undefined : variant ? variant.groupPrices : product.groupPrices;
      const basePrice = linePriceOf(product, variant);
      const unitPrice = modifiers?.length ? modifiedUnitPrice(basePrice, modifiers.map((modifier) => modifier.priceDelta), settings.currency) : basePrice;
      // Posmic CG-37 (D-490): a pack at its own price, else the customer's price × factor, the options per pack.
      const packs = packsOf(product, variant);
      const packPrices = pack ? packLinePrices({ shelfPrice: unitShelfPrice, kind: product.kind, groupPrices, modifiers }, pack, customerPricing, settings.currency) : null;
      const shelfPrice = packPrices ? packPrices.shelfPrice : unitShelfPrice;
      const price = packPrices ? packPrices.listPrice : unitPrice;
      // Not the raw count: a product that does not track stock, or one the
      // business sells into the negative (Settings → POS), is never capped.
      // A combo: as many as its parts' shelves make.
      const policyProduct = withTillOversellPolicy({ oversellPolicy }, product);
      const unitMaxStock = product.combo ? comboMaxStock(product.combo, { oversellPolicy }) : getPurchasableQuantity(policyProduct, variant ? variant.stock : product.stock);
      const maxStock = pack ? wholePacks(unitMaxStock, pack.factor) : unitMaxStock;
      const image = variant?.image || product.images?.[0];
      let added = false;
      // The whole cart's demand on an item a combo takes part of (docs/COMBO_PLAN.md §4.5):
      // a line's own limit cannot see the combo's share, or the loose item's.
      const withinShelves = (prev: POSCartItem[], next: POSCartItem[]): boolean => {
        const short = newCartShortage(prev, next, { oversellPolicy });
        if (!short) return true;
        if (short.blocking) {
          toast.error(shortageText(short, false));
          playPOSSound("error");
          return false;
        }
        toast.warning(shortageText(short, true));
        return true;
      };
      setActiveCart((prev) => {
        if (scaled) {
          const onCart = prev.reduce((sum, item) => (item.productId === product._id && item.variantId === variant?._id ? sum + item.quantity : sum), 0);
          if (onCart + scaled.quantity > maxStock) {
            toast.error(t("outOfStock"));
            playPOSSound("error");
            return prev;
          }
        }
        // CRM 2 P36: a unit is on the sale once.
        if (serial && prev.some((item) => item.serials?.includes(serial))) {
          toast.error(t("serial.onCart", { serial }));
          playPOSSound("error");
          return prev;
        }
        const existing = scaled || pieced ? undefined : prev.find((item) => item.id === itemId);
        if (existing) {
          if (existing.quantity >= maxStock) {
            toast.error(t("outOfStock"));
            playPOSSound("error");
            return prev;
          }
          const next = prev.map((item) =>
            item.id === itemId ? { ...item, quantity: item.quantity + 1, ...(serial ? { serials: [...(item.serials ?? []), serial] } : {}) } : item,
          );
          if (!withinShelves(prev, next)) return prev;
          added = true;
          return next;
        }
        if (maxStock <= 0) {
          toast.error(t("outOfStock"));
          playPOSSound("error");
          return prev;
        }
        const next: POSCartItem[] = [
          ...prev,
          {
            id: scaled ? `${itemId}-scale-${crypto.randomUUID()}` : itemId,
            productId: product._id,
            variantId: variant?._id,
            kind: product.kind,
            name: product.name,
            variantName: variant?.name,
            ...(product.size ? { size: product.size } : {}),
            sku: variant?.sku || product.sku,
            price,
            listPrice: price,
            shelfPrice,
            ...(groupPrices?.length ? { groupPrices } : {}),
            quantity: pieced?.quantity ?? scaled?.quantity ?? 1,
            ...(pieced ? { pieces: pieced.pieces } : {}),
            // Whole combos only. Posmic CG-37 (D-490): a pack's line counts packs.
            unit: product.combo ? { ...product.unit, decimals: 0 } : pack ? { name: pack.name, symbol: pack.symbol, decimals: pack.decimals } : product.unit,
            ...(pack ? { pack: cartPackOf(pack) } : {}),
            ...(packs.length && !scaled && !pieced ? { packing: { choices: packs, unit: product.unit, shelfPrice: unitShelfPrice, maxStock: unitMaxStock } } : {}),
            image,
            maxStock,
            taxGroupId: product.taxGroupId,
            chargeTax: product.chargeTax,
            ...comboCartFields(product),
            ...(product.planKind ? { planKind: product.planKind } : {}),
            ...(modifiers?.length ? { modifiers } : {}),
            // CRM 2 P36: one serial per unit; a scanned one is the first.
            ...(product.trackSerials
              ? { trackSerials: true as const, serials: serial ? [serial] : [], ...(product.warrantyMonths ? { warrantyMonths: product.warrantyMonths } : {}) }
              : {}),
          },
        ];
        if (!withinShelves(prev, next)) return prev;
        added = true;
        return next;
      });
      if (added) playPOSSound("addToCart");
    },
    [customerPricing, linePriceOf, oversellPolicy, reviewing, setActiveCart, setOrderPhase, settings.currency, shortageText, soldOut, t],
  );
  React.useEffect(() => {
    addAgain.current = addToCart;
  }, [addToCart]);

  const resolveSingleScan = React.useCallback(
    async ({ code }: POSScanQueueItem) => {
      if (!registerId) return;
      // A kiosk ticket number always opens the branch-scoped staff queue. It
      // is not a product barcode and is never placed into an offline cart.
      if (openKioskOrderRef.current && isKioskOrderNumber(code)) {
        setScanQuery("");
        setLastScanFeedback({ status: "success", code, message: code, detail: "KIOSK_ORDER" });
        openKioskOrderRef.current(code);
        return;
      }
      // A quotation's printed number (its QR or barcode, `QT-`): the terminal opens it rather than a product.
      if (openQuotationRef.current && isQuotationNumber(code, settings.quotationPrefix)) {
        setScanQuery("");
        setLastScanFeedback({ status: "success", code, message: code, detail: "QUOTATION" });
        openQuotationRef.current(code);
        return;
      }
      const fail = (message: string, detail?: string) => {
        playPOSSound("error");
        toast.error(message);
        setLastScanFeedback({ status: "error", code, message, detail });
      };
      // Posmic CG-37 (D-490): a pack's own barcode adds one pack.
      const done = (product: POSProduct, variant: POSVariant | undefined, detail: string, label?: POSScaleLabel, pack?: POSPack) => {
        let scaled: { quantity: number } | undefined;
        if (label) {
          // CRM 2 P44: the weight is the quantity; a price is the line's total, at the price this sale charges.
          const fit = scaleLineQuantity(label, { unitPrice: linePriceOf(product, variant), unitDecimals: product.unit.decimals, currency: settings.currency });
          if (!fit.ok) {
            const message = fit.reason === "unit" ? t("scale.unitDecimals", { unit: product.unit.symbol }) : fit.reason === "price" ? t("scale.priceMismatch") : t("scale.empty");
            fail(message, "SCALE_QUANTITY");
            return;
          }
          scaled = { quantity: fit.quantity };
        }
        addToCart(product, variant, scaled, undefined, undefined, undefined, scaled ? undefined : pack);
        const name = pack ? `${variant?.name ? `${product.name} - ${variant.name}` : product.name} (${pack.name})` : variant?.name ? `${product.name} - ${variant.name}` : product.name;
        setLastScanFeedback({ status: "success", code, message: scaled ? `${name} · ${scaled.quantity.toFixed(product.unit.decimals)} ${product.unit.symbol}` : name, detail });
        setScanQuery("");
        scanInputRef.current?.focus();
      };
      // CRM 2 P36: a unit scanned by its serial (IMEI): its item, with that serial on the line.
      const doneSerial = (unit: TillSerialMatch, detail: string) => {
        addToCart(unit.product, unit.variant, undefined, unit.serial);
        const name = unit.variant?.name ? `${unit.product.name} - ${unit.variant.name}` : unit.product.name;
        setLastScanFeedback({ status: "success", code, message: `${name} · ${unit.serial}`, detail });
        setScanQuery("");
        scanInputRef.current?.focus();
      };
      try {
        const res = await fetch(`/api/pos/barcode?${new URLSearchParams({ registerId, code }).toString()}`);
        const json = (await res.json()) as POSBarcodeApiResponse;
        const match = json.data?.match;
        if (res.status !== 401 && res.status !== 403) reportReachable();
        // CRM 2 P36: a code no item has may be a unit's serial on this branch's shelf.
        if (json.code === "NO_MATCH") {
          const unit = await findTillSerial({ registerId, code, offlineProducts: offline.offlineProducts, offline: false });
          if (unit) return doneSerial(unit, "SERIAL");
        }
        if (!res.ok || !json.success || !match?.product) {
          const message =
            json.code === "MULTIPLE_MATCHES"
              ? t("scan.multipleMatches")
              : json.code === "OUT_OF_STOCK"
                ? t("outOfStock")
                : json.code === "VARIANT_REQUIRED"
                  ? t("scan.variantRequired")
                  : json.code === "NO_MATCH"
                    ? t("scan.noMatch")
                    : json.code === "SCALE_CHECK_DIGIT"
                      ? t("scale.checkDigit")
                      : json.code === "SCALE_NO_ITEM"
                        ? t("scale.noItem")
                        : json.message || t("scan.lookupFailed");
          fail(message, json.code);
          return;
        }
        done(match.product, match.variant, match.field.toUpperCase(), json.data?.scale, match.pack);
      } catch {
        // The request never reached the server: the same matcher the route runs, on the snapshot.
        reportUnreachable();
        const local = resolvePOSBarcodeMatch(offline.offlineProducts, code);
        if (local.status === "matched") {
          done(local.match.product, local.match.variant, "OFFLINE", undefined, local.match.pack);
          return;
        }
        // CRM 2 P36: a code no item has may be a unit's serial in the offline catalogue.
        if (local.status === "none") {
          const unit = findOfflineSerial(offline.offlineProducts, code);
          if (unit) {
            const variant = unit.variantId ? unit.product.variants.find((entry) => entry._id === unit.variantId) : undefined;
            return doneSerial({ product: unit.product, ...(variant ? { variant } : {}), serial: unit.serial }, "OFFLINE");
          }
        }
        // CRM 2 P44: a code no item has may be a scale's label, read as the route reads it.
        if (local.status === "none") {
          const label = findScaleLabelProduct(offline.offlineProducts, code, offlineScaleBarcodes);
          if (label.status === "matched") return done(label.product, undefined, "OFFLINE", label);
          if (label.status === "bad_check_digit") return fail(t("scale.checkDigit"), "SCALE_CHECK_DIGIT");
          if (label.status === "no_item") return fail(t("scale.noItem"), "SCALE_NO_ITEM");
        }
        fail(local.status === "multiple" ? t("scan.multipleMatches") : t("scan.noMatch"), local.status === "multiple" ? "MULTIPLE_MATCHES" : "OFFLINE_NO_MATCH");
      }
    },
    [addToCart, linePriceOf, offline.offlineProducts, offlineScaleBarcodes, registerId, reportReachable, reportUnreachable, settings.currency, settings.quotationPrefix, t],
  );

  const processScanQueue = React.useCallback(async () => {
    if (isScanResolvingRef.current) return;
    const nextScan = scanQueueRef.current.shift();
    setScanQueueLength(scanQueueRef.current.length);
    if (!nextScan) return;
    isScanResolvingRef.current = true;
    setIsScanResolving(true);
    try {
      await resolveSingleScan(nextScan);
    } finally {
      isScanResolvingRef.current = false;
      setIsScanResolving(false);
      if (scanQueueRef.current.length > 0) window.setTimeout(() => void processScanQueue(), 0);
    }
  }, [resolveSingleScan]);

  const enqueueScannedCode = React.useCallback(
    (rawCode: string, source: POSScanSource = "hardware") => {
      const code = cleanScannedCode(rawCode);
      if (!code) return;
      scanQueueRef.current = [...scanQueueRef.current.slice(-4), { code, source }];
      setScanQueueLength(scanQueueRef.current.length);
      void processScanQueue();
    },
    [processScanQueue],
  );

  const handleScanKeyDown = React.useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      enqueueScannedCode(event.currentTarget.value, "hardware");
      setScanQuery("");
    },
    [enqueueScannedCode],
  );
  const handleCameraScan = React.useCallback((code: string) => enqueueScannedCode(code, "camera"), [enqueueScannedCode]);

  // A USB or Bluetooth scanner, read wherever focus is.
  usePOSHardwareScanner({
    // The floor takes no scan (a table's order does: it is the counter's parts).
    enabled: !offline.isLocked && Boolean(registerId) && !tablesView,
    searchInputRef,
    onScan: (code, inSearch) => {
      if (inSearch) setSearchQuery((query) => (query.endsWith(code) ? query.slice(0, -code.length) : query));
      // A scan behind a dialog would change a cart mid-way through something.
      if (needsPick || document.querySelector('[role="dialog"], [role="alertdialog"]')) {
        playPOSSound("error");
        toast.error(t("scan.closeDialogFirst"));
        return;
      }
      enqueueScannedCode(code, "hardware");
    },
  });

  // ---------------------------------------------------------------- restaurant (W5-T1)
  /** The open order on the counter's parts: this round as the cart while adding, the order's lines while reviewing. */
  const catalogue = React.useMemo(() => (products.length > 0 ? [...offline.offlineProducts, ...products] : offline.offlineProducts), [offline.offlineProducts, products]);
  const reviewCart = React.useMemo(() => (order ? tabCartOf(order.tab, catalogue) : []), [order, catalogue]);
  const noCartChange = React.useCallback<React.Dispatch<React.SetStateAction<POSCartItem[]>>>(() => undefined, []);
  // "Seated 12 min": read when an order opens and every 30 s while it is open.
  const [clock, setClock] = React.useState(() => Date.now());
  const openOrderId = order?.tab.id ?? null;
  React.useEffect(() => {
    if (!openOrderId) return;
    const timer = window.setInterval(() => setClock(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [openOrderId]);
  const openOrder = React.useCallback(
    (tab: TillTab, intent: "add" | "review" | "checkout") => {
      setClock(Date.now());
      tabOrder.open(tab, intent);
    },
    [tabOrder],
  );

  /** The floor or the counter, shown. The floor coming up online takes a board's link still waiting in the address bar. */
  const showMode = (next: TillMode) => {
    setTillMode(next);
    if (next === "tables" && !offline.isOffline) takeBoardLink();
  };

  /** Out of the open order, to the floor or the counter. */
  const leaveOrderFor = (next: TillMode) => {
    tabOrder.close();
    setLeaving(null);
    showMode(next);
  };

  /**
   * Leaves the order once its last add is settled (an add whose answer never came: if it landed, what it put on the order is
   * shown instead of the floor). Settling can take a read and a time limit, while the till stays on screen: adds are refused
   * meanwhile (`settlingRef`, and the till is drawn busy), and the order is left only if the round is still empty, so nothing
   * the cashier put on it is dropped with it.
   */
  const settleThenLeave = async (next: TillMode | null) => {
    if (settlingRef.current) return;
    settlingRef.current = true;
    setSettling(true);
    try {
      const settled = await tabOrder.settle();
      if (settled && next && roundRef.current.length === 0) leaveOrderFor(next);
    } finally {
      settlingRef.current = false;
      setSettling(false);
      setLeaving(null);
    }
  };

  /**
   * The switch, Back and Esc. An open order's new items are never dropped unseen (D-73): they are kept on the order, sent or
   * discarded first. A counter sale in progress is held (the held list, ui-spec 4.3) before the floor shows.
   */
  const goToMode = (next: TillMode) => {
    // A sale being taken (its payment sent, its answer awaited) is not walked away from, as the register switch refuses it.
    if (isSaleBusy) return void toast.error(tRestaurant("order.saleBusy"));
    if (order) {
      if (tabOrder.round.length > 0) setLeaving(next);
      // Nothing left to add: an add whose answer never came is settled first, so nothing it put on the order stays unsent unseen.
      else void settleThenLeave(next);
      return;
    }
    if (next === tillMode) return;
    if (next === "tables" && cart.length > 0 && !holdSaleRef.current?.(tRestaurant("order.counterHeld"))) return;
    showMode(next);
  };
  const goToModeRef = React.useRef(goToMode);
  React.useEffect(() => {
    goToModeRef.current = goToMode;
  });
  // Esc leaves an open order for the floor (COUNTER-2 §5), unless a dialog or a menu holds the key.
  React.useEffect(() => {
    if (!openOrderId) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) return;
      event.preventDefault();
      goToModeRef.current("tables");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openOrderId]);

  const payBlockWords = (block: PayBlock | null): string | null => (block ? tRestaurant(PAY_BLOCK_WORDS[block]) : null);
  const terminalTabOrder: TerminalTabOrder | null = order
    ? {
        tabId: order.tab.id,
        version: order.tab.version,
        phase: order.phase,
        sendCount: sendCount(order.tab, tabOrder.round),
        sending: tabOrder.sending,
        payBlock: payBlockWords(payBlockOf(order.tab, tabOrder.round)),
        payOnOpen: order.payOnOpen,
        cartTop:
          order.phase === "add" ? <OrderedRow count={orderedQty(order.tab)} total={formatCurrency(Number(order.tab.subtotal), settings.currency)} onReview={() => tabOrder.setPhase("review")} /> : null,
        onSend: () => void tabOrder.send(),
        onReview: () => tabOrder.setPhase("review"),
        onAddItems: () => tabOrder.setPhase("add"),
        onPayStarted: tabOrder.payStarted,
        onStale: tabOrder.reload,
        onOwnedElsewhere: tabOrder.ownedElsewhere,
        onPaid: tabOrder.close,
        removable: removableRows(order.tab),
        stages: stageRows(order.tab),
        onRemove: lineRemoval.request,
      }
    : null;
  /** A register of this business by its name, as the person may work at it; null for one this till does not know. */
  const registerNameOf = (id: string | null | undefined): string | null => (id ? (branches.flatMap((branch) => branch.registers).find((row) => row.id === id)?.name ?? null) : null);
  const modeSwitch =
    settings.hotel && place ? (
      <TillRoomsSwitch rooms={roomsView} onRooms={setRoomsShown} disabled={isSaleBusy} />
    ) : tablesOn && place ? (
      <>
        <TillModeSwitch mode={showTables ? "tables" : "counter"} onMode={goToMode} tablesOff={offline.isOffline && !showTables ? tRestaurant("order.needsConnection") : null} />
        {order ? <TabOrderTitle tab={order.tab} phase={order.phase} now={clock} onBack={() => goToMode("tables")} /> : null}
      </>
    ) : null;

  const heldHere = place ? getHeldOrders(heldOrdersScope(place.registerId)).length : 0;
  const registerBadge = place ? (
    <button
      type="button"
      onClick={requestRegisterSwitch}
      disabled={isSaleBusy || Boolean(order)}
      title={t("register.switchHint")}
      className={cn(
        "inline-flex h-10 max-w-[12rem] shrink-0 items-center gap-1.5 rounded-xl border border-border/60 bg-card px-2.5 text-xs font-medium transition-colors hover:border-foreground/30 disabled:opacity-60",
        registerVanished && "border-status-warning/50 text-status-warning-ink",
      )}
    >
      <MonitorSmartphone className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      <span className="truncate">{place.registerName}</span>
      <span className="hidden items-center gap-1 text-muted-foreground lg:inline-flex">
        <Store className="h-3 w-3" />
        <span className="max-w-[6rem] truncate">{place.branchName}</span>
      </span>
      {heldHere > 0 ? <span className="ml-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 text-[10px] font-semibold text-white">{heldHere}</span> : null}
    </button>
  ) : null;

  // While the till's rail holds the account menu, the register reads as a line under the
  // cashier's name there instead of a badge in the toolbar; the same button, switching registers.
  const { accountNoteSlot } = useHeaderToolsSlot();
  const registerNote = place ? (
    <button
      type="button"
      onClick={requestRegisterSwitch}
      disabled={isSaleBusy}
      title={t("register.switchHint")}
      className={cn(
        "group/register flex min-w-0 items-center gap-1 text-start text-caption font-normal leading-tight text-muted-foreground transition-colors hover:text-foreground disabled:opacity-60",
        registerVanished && "text-status-warning-ink",
      )}
    >
      <MonitorSmartphone className="h-3 w-3 shrink-0" />
      <span className="truncate underline-offset-2 group-hover/register:underline">
        {place.registerName} · {place.branchName}
      </span>
      {heldHere > 0 ? <span className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-status-warning px-1 text-caption font-semibold text-white">{heldHere}</span> : null}
      {/* It changes the counter: say so, a plain grey line reads as a caption. */}
      <ArrowLeftRight aria-hidden className="h-3 w-3 shrink-0 opacity-70 group-hover/register:opacity-100" />
    </button>
  ) : null;

  return (
    <div className="relative -mx-6 -my-6 flex h-[calc(100dvh-var(--dashboard-header-height,4rem))] flex-col overflow-hidden bg-muted/40 p-2 sm:p-3">
      {offline.isLocked ? (
        <POSOfflineLocked session={offline.session} queuedCount={offline.queued.length} />
      ) : (
        <>
          <div className="flex min-h-0 flex-1">
            {/* The till's rail stands on the page beside the bar and the terminal, in every layout; the terminal fills it. */}
            <div ref={setRailSlot} className="hidden lg:me-3 lg:flex" />
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              <POSOfflineBanner
                isOffline={offline.isOffline}
                snapshotAt={offline.snapshotAt}
                queued={offline.queued}
                isSyncing={offline.isSyncing}
                sessionExpired={offline.sessionExpired}
                onSync={() => void offline.sync()}
                onReview={() => setShowOfflineReview(true)}
              />
              {roomsView && place ? (
                // D-820: the rooms' top row: the switch, the register badge, and the map's floors (RoomMap portals them into the slot).
                <div className="shrink-0 rounded-control border border-border/60 bg-card p-2 shadow-sm sm:p-2.5" data-rooms-top="">
                  <div className="flex min-h-11 flex-wrap items-center gap-2">
                    {modeSwitch}
                    {hasBooted && !needsPick && !accountNoteSlot ? registerBadge : null}
                    <div ref={setRoomFloorsSlot} className="ms-auto flex min-w-0 max-w-full flex-1 items-center justify-end" data-rooms-floors="" />
                  </div>
                </div>
              ) : tablesView ? (
                // W5-T1 (ui-spec 2.2): the Tables screen's top row, the same card and height: the switch, the register badge, and the
                // floor's chips and figures (TablesTopBar portals them into the slot). No search or scan: the floor takes none.
                <div className="shrink-0 rounded-control border border-border/60 bg-card p-2 shadow-sm sm:p-2.5" data-tables-top="">
                  <div className="flex min-h-11 flex-wrap items-center gap-2">
                    {modeSwitch}
                    {hasBooted && !needsPick && !accountNoteSlot ? registerBadge : null}
                    {/* Sized by what it holds, so on a narrow till it wraps to a line of its own instead of running over the switch. */}
                    <div ref={setTablesToolsSlot} className="ms-auto flex max-w-full flex-wrap items-center justify-end gap-2" data-tables-tools="" />
                  </div>
                </div>
              ) : (
              <>
              {/* The phone's cart tab hides the search row: the switch and the open order's title (its way back) stay. */}
              {modeSwitch && mobileTab === "cart" ? (
                <div className="flex shrink-0 flex-wrap items-center gap-2 rounded-control border border-border/60 bg-card p-2 shadow-sm lg:hidden" data-till-phone-top="">
                  {modeSwitch}
                </div>
              ) : null}
              <POSSearchBar
                className={cn(mobileTab === "cart" && "hidden lg:block")}
                start={modeSwitch}
                leading={
                  hasBooted && !needsPick ? (
                    <>
                      {accountNoteSlot ? null : registerBadge}
                      <div ref={setToolbarSlot} className="hidden lg:contents" />
                    </>
                  ) : null
                }
                searchQuery={searchQuery}
                onSearchChange={setSearchQuery}
                searchInputRef={searchInputRef}
                scanQuery={scanQuery}
                onScanQueryChange={setScanQuery}
                onScanKeyDown={handleScanKeyDown}
                scanInputRef={scanInputRef}
                isScanResolving={isScanResolving}
                scanQueueLength={scanQueueLength}
                lastScanFeedback={lastScanFeedback}
                onOpenCameraScanner={() => setShowCameraScanner(true)}
                showCameraScanner={showCameraScanner}
                onCameraOpenChange={setShowCameraScanner}
                onCameraScan={handleCameraScan}
                stockStatus={stockStatus}
                onStockStatusChange={setStockStatus}
                layout={layout}
                onLayoutChange={changeLayout}
              />
              </>
              )}
              {/* While the order is being left (its last add settled) nothing on the till takes a tap: the grid, scans and the cart wait. */}
              <div
                aria-busy={settling || undefined}
                inert={settling}
                className={cn("mt-2 flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-border/50 bg-card shadow-sm transition-opacity sm:mt-3", settling && "opacity-60")}
              >
                {place && settings.hotel && roomsView ? (
                  <TillRooms branchId={place.branchId} can={settings.hotel} onCounter={() => setRoomsShown(false)} floorsSlot={roomFloorsSlot} />
                ) : place && restaurant && tablesView ? (
                  <RestaurantTill
                    place={place}
                    settings={settings}
                    restaurant={restaurant}
                    isOffline={offline.isOffline}
                    onCounter={() => setTillMode("counter")}
                    link={tableLink}
                    onLinkDone={() => setTableLink(null)}
                    toolsSlot={tablesToolsSlot}
                    onOpenOrder={openOrder}
                    registerNameOf={registerNameOf}
                  />
                ) : place ? (
                  <POSTerminal
                    // A table's order and the counter are separate sales: each its own terminal state (customer, discount, note).
                    key={order ? `order-${order.tab.id}` : "counter"}
                    settings={settings}
                    place={place}
                    offline={offline}
                    // Aisle draws the sale across the middle: a table's order keeps the cart in its column.
                    layout={order && layout === "aisle" ? "beam" : layout}
                    railSlot={railSlot}
                    toolbarSlot={toolbarSlot}
                    tabOrder={terminalTabOrder}
                    controlledState={{
                      searchQuery,
                      setSearchQuery,
                      stockStatus,
                      setStockStatus,
                      cart: order ? (order.phase === "review" ? reviewCart : tabOrder.round) : cart,
                      setCart: order ? (order.phase === "review" ? noCartChange : tabOrder.setRound) : setCart,
                      products,
                      setProducts,
                      categories,
                      setCategories,
                      mobileTab,
                      setMobileTab,
                      addToCart,
                      soldOut,
                      // An order's items are priced by the server for the tab's own customer: a customer named in its review is
                      // the payment's, and prices nothing at the till.
                      onCustomerPricingChange: order ? undefined : setCustomerPricing,
                      // An order is not held, and a scanned quotation or kiosk ticket is the counter's.
                      registerHoldSale: order ? undefined : registerHoldSale,
                      registerQuotationScan: order ? undefined : registerQuotationScan,
                      registerKioskScan: order ? undefined : registerKioskScan,
                      onSaleBusyChange: setIsSaleBusy,
                      saleBlockedReason,
                    }}
                  />
                ) : (
                  <div className="flex flex-1 items-center justify-center p-8 text-center text-sm text-muted-foreground">
                    {branches.length === 0 ? t("register.noneAvailable") : t("register.pickFirst")}
                  </div>
                )}
              </div>
            </div>
          </div>
          {accountNoteSlot && registerNote && hasBooted && !needsPick ? createPortal(registerNote, accountNoteSlot) : null}
          <POSOfflineReviewDialog
            open={showOfflineReview}
            onOpenChange={setShowOfflineReview}
            entries={offline.queued.filter((entry) => entry.status === "needs_review")}
            onRetry={offline.retry}
            onDiscard={offline.discard}
            formatPrice={(value) => formatCurrency(value, settings.currency)}
            registerNameFor={registerNameOf}
          />
          <Dialog open={leaving !== null} onOpenChange={(open) => (!open && !tabOrder.sending ? setLeaving(null) : undefined)}>
            <DialogContent className="sm:max-w-sm" data-leave-order="">
              <DialogHeader>
                <DialogTitle>{tRestaurant("order.leaveTitle", { label: order?.tab.label ?? "" })}</DialogTitle>
                <DialogDescription>{tRestaurant("order.leaveDescription", { count: tabOrder.round.reduce((sum, item) => sum + item.quantity, 0) })}</DialogDescription>
              </DialogHeader>
              <DialogFooter className="gap-2 sm:flex-col sm:items-stretch">
                <Button
                  type="button"
                  variant="strong"
                  size="lg"
                  loading={tabOrder.sending}
                  disabled={offline.isOffline}
                  onClick={() => {
                    const next = leaving;
                    void tabOrder.keep().then((kept) => kept && next && leaveOrderFor(next));
                  }}
                  data-leave-keep=""
                >
                  {tRestaurant("order.leaveKeep")}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="lg"
                  disabled={tabOrder.sending}
                  onClick={() => {
                    const next = leaving;
                    // Discarded, the round is nothing to add: an add of it whose answer never came is settled first, as when leaving with an empty round.
                    tabOrder.setRound([]);
                    roundRef.current = [];
                    void settleThenLeave(next);
                  }}
                  data-leave-discard=""
                >
                  {tRestaurant("order.leaveDiscard")}
                </Button>
                <Button type="button" variant="quiet" size="lg" disabled={tabOrder.sending} onClick={() => setLeaving(null)}>
                  {tRestaurant("order.leaveStay")}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
          <RemoveItemDialog {...lineRemoval.dialog} />
          {modifierPick ? (
            <ModifierPickerDialog
              open
              itemName={modifierPick.variant ? `${modifierPick.product.name} · ${modifierPick.variant.name}` : modifierPick.product.name}
              groups={modifierPick.product.modifierGroups ?? []}
              basePrice={linePriceOf(modifierPick.product, modifierPick.variant)}
              currency={settings.currency}
              formatPrice={(value) => formatCurrency(value, settings.currency)}
              onCancel={() => setModifierPick(null)}
              onConfirm={(chosen) => {
                const { proceed } = modifierPick;
                setModifierPick(null);
                proceed(chosen);
              }}
            />
          ) : null}
          <TakeOverDialog
            open={Boolean(order && tabOrder.owner)}
            label={order?.tab.label ?? ""}
            ownerName={registerNameOf(tabOrder.owner?.registerId)}
            busy={tabOrder.sending}
            onTakeOver={() => void tabOrder.takeOver()}
            onClose={tabOrder.dismissOwner}
          />
          {needsPick && branches.length > 0 ? (
            <POSRegisterPicker
              branches={branches}
              recentRegisterIds={recentRegisterIds}
              preselectedRegisterId={registerId || undefined}
              onConfirm={commitRegister}
              onCancel={registerId && place ? cancelRegisterPick : undefined}
              cashierName={cashierName}
            />
          ) : null}
        </>
      )}
    </div>
  );
}
