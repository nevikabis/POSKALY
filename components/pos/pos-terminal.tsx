"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";
import { BadgePercent } from "@/components/icons/i/badge-percent";
import { Bookmark } from "@/components/icons/i/bookmark";
import { Ellipsis } from "@/components/icons/i/ellipsis";
import { FileText } from "@/components/icons/i/file-text";
import { Hash } from "@/components/icons/i/hash";
import { LayoutGrid } from "@/components/icons/filled/layout-grid";
import { List } from "@/components/icons/filled/list";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Mail } from "@/components/icons/i/mail";
import { MessageSquare } from "@/components/icons/filled/message-square";
import { Monitor } from "@/components/icons/i/monitor";
import { Package } from "@/components/icons/i/package";
import { PencilLine } from "@/components/icons/filled/pencil-line";
import { Phone } from "@/components/icons/i/phone";
import { Receipt } from "@/components/icons/i/receipt";
// BT T3 Fashion (posmic D-767): the till's RFID read.
import { Nfc } from "@/components/icons/i/nfc";
import { Rows3 } from "@/components/icons/i/rows-3";
import { Scale } from "@/components/icons/filled/scale";
import { ShoppingCart } from "@/components/icons/i/shopping-cart";
import { Star } from "@/components/icons/i/star";
import { Tag } from "@/components/icons/filled/tag";
import { Ticket } from "@/components/icons/i/ticket";
import { TicketPercent } from "@/components/icons/i/ticket-percent";
import { Trash2 } from "@/components/icons/filled/trash-2";
import { Undo2 } from "@/components/icons/i/undo-2";
import { UserPlus } from "@/components/icons/i/user-plus";
import { Vault } from "@/components/icons/i/vault";
import { X } from "@/components/icons/i/x";
import "@/components/pos/pos-extensions";
// BT port wave 4: the installment step reads the cart and the customer through this bridge.
import { useInstallmentCartBridge } from "@/components/pos/installments/installment-cart";
import { TABS_LIST_CLASS, TABS_TRIGGER_CLASS } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { IconTile } from "@/components/common/icon-tile";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { TooltipProvider } from "@/components/ui/tooltip";
import { WarningBanner } from "@/components/ui/warning-banner";
import { AppImage } from "@/components/ui/app-image";
import { toast } from "@/components/ui/toast-notification";
import { POSCategoryStrip } from "@/components/pos/pos-category-strip";
import { CartFoot, CounterFootActions, TabFootActions, TabPayFootActions } from "@/components/pos/till/cart-foot";
import { unitsInCart } from "@/lib/pos/cart-units";
import { CartLineRow, type CartCaptionPart } from "@/components/pos/till/cart-line-row";
import type { CardMenuItem } from "@/components/pos/till/card-menu";
import { CustomerRow } from "@/components/pos/till/customer-row";
import { HoldDropPane } from "@/components/pos/till/hold-drop-bar";
import { LetterIndex } from "@/components/pos/till/letter-index";
import { PerRowSelect } from "@/components/pos/till/per-row-select";
import { useMeasuredColumns } from "@/components/pos/till/use-measured-columns";
import { ProductCard } from "@/components/pos/till/product-card";
import { ProductList, ProductRow } from "@/components/pos/till/product-row";
import { moveFocusBetweenCards } from "@/components/pos/till/move-focus";
import { useFavouriteToggle } from "@/components/pos/till/use-favourite-toggle";
import { useCodeColumn } from "@/components/pos/till/product-code";
import { LETTER_INDEX_MIN, letterStrip } from "@/lib/pos/letter-index";
import { POSCounterCatalog, type POSProductTileState } from "@/components/pos/pos-counter-catalog";
import { POSAislePicker } from "@/components/pos/pos-aisle-picker";
import { AisleCustomerPanel } from "@/components/pos/till/aisle-customer-panel";
import { POSLoadMore } from "@/components/pos/pos-load-more";
import { POS_RAIL_FOLDED_WIDTH, POSTillRail } from "@/components/pos/pos-till-rail";
import { POSPromoSlider } from "@/components/pos/pos-promo-slider";
import { POSStockSelect } from "@/components/pos/pos-search-bar";
import { POSDiscountDialog, type POSDiscount } from "@/components/pos/discount-dialog";
import { POSCouponDialog, tillOffersCoupon, useCouponRecheck, type AppliedCoupon, type CouponCheckBody } from "@/components/pos/coupon-dialog";
import { POSHeldOrdersDialog } from "@/components/pos/held-orders-dialog";
import { POSKioskOrdersDialog, type KioskClaim, type StaffKioskOrderDetail } from "@/components/pos/kiosk-orders-dialog";
import { fetchQuotationForSale, POSQuotationOpenDialog, QuotationRefusedError } from "@/components/pos/quotation-open-dialog";
import { POSHoldOrderDialog } from "@/components/pos/hold-order-dialog";
import { POSLineDiscountDialog } from "@/components/pos/line-discount-dialog";
import { POSLineNoteDialog } from "@/components/pos/line-note-dialog";
import { SlidersHorizontal } from "@/components/icons/i/sliders-horizontal";
import { ModifierPickerDialog } from "@/components/pos/restaurant/modifier-picker-dialog";
import { modifiedUnitPrice, modifierLineId } from "@/lib/pos/restaurant/modifier-price";
import { POSWeighDialog } from "@/components/pos/weights/weigh-dialog";
import { SizeColourGrid } from "@/components/fashion/size-colour-grid";
import { TillSizeChartButton } from "@/components/fashion/till-size-chart";
import { sizeMatrixOf } from "@/lib/fashion/size-scale";
import { MedicineBadges } from "@/components/pharmacy/medicine-badges";
import { MedicineAlternativesDialog } from "@/components/pharmacy/medicine-alternatives-dialog";
import { TillProductFactsDialog } from "@/components/electronics/till-product-facts-dialog";
import "@/components/pos/weights/receipt-lines";
import { POSLineSerials } from "@/components/pos/serial/pos-line-serials";
import { POSSerialDialog } from "@/components/pos/serial/pos-serial-dialog";
import { lineMissingSerials } from "@/components/pos/serial/till-serial";
import { POSOperatorDialog, type POSOperator } from "@/components/pos/pos-operator-dialog";
import { fetchWithManagerApproval, ManagerApprovalHost } from "@/components/pos/manager-approval";
import { askCreditOverride, creditHoldOf, CreditOverrideHost } from "@/components/wholesale/credit/credit-override-dialog";
import { POSRegisterDialog } from "@/components/pos/pos-register-dialog";
import { POSShiftGate } from "@/components/pos/pos-shift-gate";
import { POSStaleDrawer } from "@/components/pos/pos-stale-drawer";
import { POSReturnDialog, type POSExchangeCredit } from "@/components/pos/pos-return-dialog";
import { POSSalesDialog } from "@/components/pos/pos-sales-dialog";
import { POSProductGridSkeleton } from "@/components/pos/pos-skeleton";
import { POSSaleCheckDialog, type POSSaleCheckState } from "@/components/pos/sale-check-dialog";
import { POSSaleCompleteModal } from "@/components/pos/sale-complete-modal";
import { POSTakePaymentDialog } from "@/components/pos/take-payment-dialog";
import { POSStockElsewhereLine, POSTransferRequestDialog, canRequestFromElsewhere } from "@/components/pos/pos-stock-elsewhere";
import { TillRfidDialog } from "@/components/rfid/till-rfid-dialog";
import { api, native } from "@/lib/api/native";
import { POSTaxExemptDialog } from "@/components/pos/tax-exempt-dialog";
import { customerExemptionExpired, customerExemptionHolds } from "@/lib/tax/sale-tax";
import { listReceiptSlots, receiptExtraLines } from "@/components/pos/receipt-slots";
import { TillCustomerExtensions, TillExtensionHosts, TillToolbarExtensions, tillSaleFinished } from "@/components/pos/till-extensions";
import type { POSOfflineState } from "@/hooks/use-pos-offline";
import { useCustomerDisplay } from "@/hooks/use-customer-display";
import { usePosIdleLock } from "@/hooks/use-pos-idle-lock";
import { useLocaleHref } from "@/hooks/use-locale-navigation";
import { usePOSQuickKeys } from "@/hooks/use-pos-quick-keys";
import { usePOSRegister } from "@/hooks/use-pos-register";
import { useApplyOnChange } from "@/hooks/use-apply-on-change";
import { useHydrated } from "@/hooks/use-client-value";
import { takePosIntent, type PosIntent } from "@/lib/pos/pos-deep-link";
import { useMediaQuery } from "@/hooks/use-media-query";
import { cn } from "@/lib/utils";
import { toTillCustomer } from "@/lib/pos/till-customer";
import { currencySymbolOf, formatCurrency, quantizeToCurrency, roundMoney } from "@/lib/intl/money";
import { customerPricingOf, type CustomerPricing } from "@/lib/customers/group-pricing";
import { kickCashDrawer } from "@/lib/pos/cash-drawer";
import {
  getHeldOrders,
  HeldOrdersFullError,
  heldOrdersScope,
  loadHeldOrders,
  removeHeldOrder,
  saveHeldOrder,
  type HeldOrder,
} from "@/lib/pos/held-orders";
import { filterOfflineProducts } from "@/lib/pos/offline-catalog";
import { POS_PRODUCT_PAGE_SIZE } from "@/lib/pos/page-size";
import { productSize } from "@/lib/pos/product-size";
import { DEFAULT_PER_ROW, GRID_COLUMNS_KEY_PREFIX, gridColumnCount, parseProductView, perRowOf, PICKER_GRID_INSETS, pickerProductView, serializeProductView, type ProductView } from "@/lib/pos/product-view";
import { removeLineById, removeProductLines, restoreLines, type RemovedLine } from "@/lib/pos/cart-undo";
import { OfflineStorageUnavailableError, OutboxFullError } from "@/lib/pos/offline-db";
import { warmPOSImages } from "@/lib/pos/offline-images";
import { newClientRequestId, nextLocalReceiptNumber } from "@/lib/pos/offline-receipt";
import { readOfflinePassFor, rememberOfflinePass } from "@/lib/pos/offline-pass-store";
import { configurePOSSounds, playPOSSound } from "@/lib/pos/pos-sounds";
import type {
  CustomerMode,
  POSCartItem,
  POSCategory,
  POSCompletedSale,
  POSCustomer,
  POSLineDiscount,
  POSProduct,
  POSSaleQuotation,
  POSSettings,
  POSTenderDraft,
  POSVariant,
  ReceiptPrintPayload,
} from "@/lib/pos/pos-types";
import { nameWithProvider } from "@/lib/pos/pos-types";
import { printHtmlInBrowser, printHtmlOnRegisterPrinter, renderReceiptHtml, type ReceiptLabels } from "@/lib/pos/receipt-print";
import { receiptTableOf } from "@/lib/pos/sale-table";
import { receiptOrderNumberOf } from "@/lib/pos/sale-order-number";
import { htmlObjectUrl, whenWindowLoads } from "@/lib/printing/print-frame";
import { useTillTemplateReceipt } from "@/components/invoice-templates/print/use-till-template-receipt";
import { describeHeldOrderAdjustments, revalidateHeldCart } from "@/lib/pos/revalidate-held-order";
import {
  cartForTotals,
  isQuotedSaleDiscount,
  overQuotedQuantity,
  quotationDraftCart,
  quotationSaleLines,
  quotationWalkIn,
  repriceCart,
  saleDiscountForTotals,
  saleQuotationOf,
} from "@/lib/pos/quotation-cart";
import type { QuotationForSale } from "@/lib/sales/quotations/quotation-convert";
import { cartTotals, lineDiscountAmount, lineGrossAmount, lineNetAmount, receiptLinesFromCart, roundedTotal, saleDiscountHasRoom, saleLinesFromCart } from "@/lib/pos/sale-math";
import { cartLineOffers, comboCanMake, comboCartFields, comboPartsLine, newCartShortage, type CartShortage } from "@/lib/pos/combo-cart";
import { customerDisplayView } from "@/lib/pos/customer-display";
import { cartPromotions, promotedReceiptLines, promotionByLine } from "@/lib/pos/cart-promotions";
import { useOfferQuote } from "@/lib/pos/offer-quote";
import { readSaleCheckResponse, runSaleCheck, SALE_REQUEST_TIMEOUT_MS } from "@/lib/pos/sale-outcome-check";
import { isPOSShortcut } from "@/lib/pos/shortcuts";
import { TAB_REGISTER_HEADER } from "@/lib/restaurant/register-header";
import { TAB_BILL_STALE, TAB_HAS_UNSENT, TAB_OWNED_ELSEWHERE } from "@/lib/restaurant/tab-refusals";
import { TabBillLineRow } from "@/components/pos/restaurant/tab-order-parts";
import { TabChargesRows } from "@/components/pos/restaurant/tab-charges-rows"; // rst-t3
import { NO_SOLD_OUT, type SoldOutIndex } from "@/lib/restaurant/sold-out-index";
import { removableRowOf, type LineStage, type RemovableState } from "@/lib/pos/restaurant/tab-order";
import { useTabBill } from "@/components/pos/restaurant/use-tab-bill";
import type { AppliedPromotions } from "@/lib/marketing/promotions/apply-promotions";
import { gridNeedsRequery } from "@/lib/pos/grid-query";
import type { POSTillLayout } from "@/lib/pos/till-layout";
import { receiptFiguresFromTotals, storedSaleReceiptFigures } from "@/lib/pos/receipt-figures";
import { getPurchasableQuantity, productAllowsOversell } from "@/lib/products/stock-policy";
import { POS_PROMO_BANNERS_ENABLED, withTillOversellPolicy } from "@/lib/settings/sections/pos";
import type { SaleDetail, SaleRow } from "@/lib/sales/sale-read";
import { SalespersonPicker, type SalespersonChoice } from "@/components/sales/salesperson-picker";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import type { TaxTablesSnapshot } from "@/lib/tax/tax-data";
import { PackageLineUse, usePackageCartBridge } from "@/components/pos/packages/package-till";
// Posmic CG-37 (D-490): a cart line's unit (the item's own, or one of its packs).
import { CartLinePackPicker } from "@/components/pos/cart-line-pack-picker";
import { CartLineStylistPicker } from "@/components/pos/cart-line-stylist-picker";
import { cartWithLinePack } from "@/lib/pack-units/pack-cart";
import { packagesSpent, usePackageUses } from "@/components/pos/packages/package-store";

/**
 * The register (main-app's components/pos/pos-terminal.tsx, re-homed on
 * this app's Sale, M2's Register and T1's tender registry): the grid, the cart,
 * the customer, the discounts, the payment, the receipt, the drawer, the
 * sales found again, the returns — and every one of them with the line down.
 *
 * What changed in the port, so a reader of main-app's file is not surprised:
 * - the counter is a REGISTER (M2), chosen per device by the workspace; the
 *   branch follows from it. Holds, the outbox and the snapshot are keyed by it.
 * - the money is M1's tax engine through lib/pos/sale-math.ts, so the total
 *   on screen is the total the server stores (the inclusive sale stored net).
 * - the tenders come from the registry (`settings.tenderKinds`); `credit` is
 *   not one — it is the part left as `Sale.due` (D-E19).
 * - a price override is a line's own price (`pos.price_override`); the
 *   catalogue price stays beside it as `listPrice`.
 * - Stripe, loyalty, store credit and marketing consent are gone: the first
 *   never shipped here, the next two are L1's, the last was a storefront's.
 */

type POSStockStatusFilter = "all" | "in_stock" | "out_of_stock";
export type POSMobileTab = "products" | "cart";

/** The register this device stands at, as the workspace resolved it. */
export interface POSRegisterPlace {
  registerId: string;
  registerName: string;
  registerCode: string;
  branchId: string;
  branchName: string;
  receiptPrefix?: string;
  printerProfile?: string;
  drawerKick: boolean;
}

interface POSTerminalControlledState {
  searchQuery: string;
  setSearchQuery: (value: string) => void;
  stockStatus: POSStockStatusFilter;
  setStockStatus: (value: POSStockStatusFilter) => void;
  cart: POSCartItem[];
  setCart: React.Dispatch<React.SetStateAction<POSCartItem[]>>;
  products: POSProduct[];
  setProducts: React.Dispatch<React.SetStateAction<POSProduct[]>>;
  categories: POSCategory[];
  setCategories: React.Dispatch<React.SetStateAction<POSCategory[]>>;
  mobileTab: POSMobileTab;
  setMobileTab: (value: POSMobileTab) => void;
  addToCart: (product: POSProduct, variant?: POSVariant) => void;
  /** The restaurant kitchen's sold-out marks at this branch (the workspace reads them): a marked item's card says Sold out. Absent: none. */
  soldOut?: SoldOutIndex;
  /** The attached customer's group pricing, so `addToCart` prices new items for them (null: none). */
  onCustomerPricingChange?: (pricing: CustomerPricing | null) => void;
  /** Publishes this terminal's "park the sale" action to the workspace (the register switch parks first). */
  registerHoldSale?: (hold: ((label: string) => boolean) | null) => void;
  /** Publishes this terminal's "open the quotation scanned" to the workspace's scanner (null: it may not open one). */
  registerQuotationScan?: (open: ((number: string) => void) | null) => void;
  /** Publishes kiosk ticket scans to the workspace scanner without treating them as merchandise. */
  registerKioskScan?: (open: ((number: string) => void) | null) => void;
  /** True while a payment is being taken: the register badge locks on it. */
  onSaleBusyChange?: (busy: boolean) => void;
  /** Non-null when this register must not take another payment (the register vanished mid-shift). */
  saleBlockedReason?: string | null;
}

type POSTerminalProps = {
  settings: POSSettings;
  place: POSRegisterPlace;
  controlledState: POSTerminalControlledState;
  /** Offline queue + snapshot, owned by POSWorkspace. */
  offline: POSOfflineState;
  /** Where the cart sits and how products read on a wide screen (lib/pos/till-layout.ts). */
  layout: POSTillLayout;
  /** The workspace's place for the till's rail (categories, the way back, the header's tools), on the page beside the terminal. */
  railSlot?: HTMLElement | null;
  /** The workspace's place in the toolbar, after the register badge, for the drawer and the sales (wide screens). */
  toolbarSlot?: HTMLElement | null;
  /** W5-T1: a table's order worked on these parts ("Add items on the same till"); absent, the till sells at the counter. */
  tabOrder?: TerminalTabOrder | null;
};

/**
 * W5-T1 (COUNTER-2 §5): what the terminal needs of a table's order. In `add` the cart is this round's new items and the foot
 * sends them (F9); in `review` the cart is the order's lines (read-only: they change through the server), the figures are the
 * server's bill (`POST /api/restaurant/tabs/:id/bill`) and Checkout pays the tab through its draft for that total
 * (`POST /api/restaurant/tabs/:id/pay`), online only (D7).
 */
export interface TerminalTabOrder {
  tabId: string;
  /** The tab's version the review was read at: a tab changed since is refused (409), not sold from stale lines. */
  version: number;
  phase: "add" | "review";
  /** What Send to kitchen sends: this round's items and the order's not yet sent. */
  sendCount: number;
  sending: boolean;
  /** Why the order cannot be paid yet (said on Checkout); null when it can. */
  payBlock: string | null;
  /** Opened from the floor's Pay: the review opens the payment at once. */
  payOnOpen: boolean;
  /** Over the lines: what the order already holds (add), or nothing. */
  cartTop?: React.ReactNode;
  onSend: () => void;
  onReview: () => void;
  onAddItems: () => void;
  onPayStarted: () => void;
  /**
   * The order is not as the review holds it (a refused payment, a bill for a later version): read it again. False when it
   * could not be read: the review then says so and offers to try again.
   */
  onStale: () => Promise<boolean>;
  /** The payment was refused because another till owns the order (409 TAB_OWNED_ELSEWHERE): offer to take it over. */
  onOwnedElsewhere: (ownerRegisterId: string | null) => void;
  /** The order was paid and its receipt screen closed: back to the floor. */
  onPaid: () => void;
  /** RC-2: the review's rows (by row id) that can be taken off the order, and where each stands; absent, the review only reads. */
  removable?: Readonly<Record<string, RemovableState>>;
  /** rst-t1: the review's rows the kitchen has, by row id, with their stage (in the kitchen, ready, served). */
  stages?: Readonly<Record<string, LineStage>>;
  /** Takes `qty` of a review row off the order (all of it, or one); the screen asks for a reason first where the kitchen has the item. */
  onRemove?: (rowId: string, qty: number) => void;
}

/** A live till claim, intentionally absent from persisted held orders. */
type ActiveKioskCheckout = {
  orderId: string;
  ticket: string;
  estimatedTotal: number;
  claimToken: string;
  cartSessionId: string;
  claimExpiresAt: string;
  claimLost: boolean;
};

/** The category strip's Favourites pill: the quick keys, not a category. */
const FAVOURITES = "__favourites";

/**
 * The scroll area's viewport wraps its content in a `display: table` box that is as wide as the content, so a long name or caption
 * widens every row past its column (and clips the steppers); a block box is as wide as the column.
 */
const VIEWPORT_BLOCK = "[&>div]:block!";

/** Where this device keeps Aisle's choice of lines as a list, as cards or as a compact list. */
const AISLE_LINES_VIEW_KEY = "pos:aisle-lines-view";
type AisleLinesView = "list" | "cards" | "compact";

/** How long Undo stays on the screen after the sale is cleared (COUNTER-2 §4.3), and after a line, a product or a star changes. */
const CLEAR_UNDO_MS = 8_000;
const UNDO_MS = 6_000;

/**
 * How long a sale may wait on the server (`SALE_REQUEST_TIMEOUT_MS`) before
 * it is queued instead. A hung server used to freeze the till; giving up is
 * safe because the sale carries an idempotency key — if the server did commit
 * it, the replay returns that sale rather than a second one. A sale that
 * cannot be queued asks the server instead (lib/pos/sale-outcome-check.ts).
 */
function timeoutSignal(ms: number): AbortSignal | undefined {
  return typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(ms) : undefined;
}

function saleRequestSignal(): AbortSignal | undefined {
  return timeoutSignal(SALE_REQUEST_TIMEOUT_MS);
}

/** One check of a sale's outcome waits this long at most. */
const SALE_CHECK_REQUEST_TIMEOUT_MS = 8_000;

/** Until the snapshot arrives the till prices with no groups: tax-free, the server's rounding. */
const EMPTY_TAX: Pick<TaxTablesSnapshot, "groups" | "pricesIncludeTax" | "rounding"> = { groups: [], pricesIncludeTax: false, rounding: "half_up" as TaxTablesSnapshot["rounding"] };

// M3's sale view → the till's customer, with their badges (lib/pos/till-customer.ts).
export { toTillCustomer };

/** A customer the till made while offline: named by the request that will create it. */
const PENDING_CUSTOMER_PREFIX = "pending:";
/**
 * Such a customer as a sale's body names them (found by phone or email, else made, with the sale); null for one on file,
 * and for none. A table's bill is asked for the same person, so it is priced for whom the sale will be.
 */
function namedNewCustomer(customer: POSCustomer | null): { name: string; phone: string | null; email: string | null; clientRequestId: string } | null {
  if (!customer || !customer._id.startsWith(PENDING_CUSTOMER_PREFIX)) return null;
  return { name: customer.name, phone: customer.phone ?? null, email: customer.email ?? null, clientRequestId: customer._id.slice(PENDING_CUSTOMER_PREFIX.length) };
}
/** No lines: what the customer's screen is given while a review's bill is being read. */
const NO_LINES: POSCartItem[] = [];

/**
 * Roles review 10: online, the till also offers what this seat lacks (a void, a discount, a price, a
 * return, credit, cash in or out) and anything past its limits; the server then asks for a manager's PIN
 * (components/pos/manager-approval.tsx). Offline nobody can approve, so the seat's own rights stand.
 */
function withManagerApproval(settings: POSSettings, online: boolean): POSSettings {
  if (!online) return { ...settings, managerApproves: false };
  return {
    ...settings,
    managerApproves: true,
    canApplyDiscounts: true,
    canOverridePrice: true,
    canVoid: true,
    canReturn: true,
    canSellOnCredit: true,
    canMoveCash: true,
  };
}

/** A quotation's last day ("2026-11-15"), as the till's language writes a date. */
function formatQuotationDay(day: string, locale: string): string {
  const date = new Date(`${day}T00:00:00`);
  if (Number.isNaN(date.getTime())) return day;
  try {
    return new Intl.DateTimeFormat(locale || undefined, { dateStyle: "medium" }).format(date);
  } catch {
    return day;
  }
}

/** A salesperson's name from the picker's list kept for the branch (components/sales/salesperson-picker.tsx). */
function cachedSalespersonName(branchId: string, id: string): string {
  try {
    const list = JSON.parse(window.localStorage.getItem(`posify:salespeople:${branchId}`) ?? "[]") as Array<{ id: string; name: string }>;
    return list.find((person) => person.id === id)?.name ?? "";
  } catch {
    return "";
  }
}

function formatQty(qty: number, decimals: number): string {
  return decimals > 0 ? String(Number(qty.toFixed(decimals))) : String(Math.round(qty));
}

export function POSTerminal({ settings: pageSettings, place, controlledState, offline, layout, railSlot, toolbarSlot, tabOrder = null }: POSTerminalProps) {
  const t = useTranslations();
  const tp = useTranslations("pos");
  const tSafe = useFallbackTranslator(t);
  const { reportReachable, reportUnreachable } = offline;
  const registerId = place.registerId;

  // Who is working the till (D-E14). A colleague switched in with their PIN
  // sells as themselves: the server reads the switch from its cookie, and the
  // till queues their id with an offline sale and offers their own rights.
  const [operator, setOperator] = React.useState<POSOperator>(() => ({
    id: pageSettings.cashierId,
    name: pageSettings.cashierName ?? "",
    switched: pageSettings.cashierSwitched,
    permissions: [],
    canApplyDiscounts: pageSettings.canApplyDiscounts,
  }));
  const [showOperatorDialog, setShowOperatorDialog] = React.useState(false);
  // G6: the rights at this register's branch (its till role may differ from the main role), so the
  // till offers what the server allows here; the page's seat was read without a register.
  React.useEffect(() => {
    if (offline.isOffline || !registerId) return;
    const controller = new AbortController();
    fetch(`/api/pos/operator?registerId=${encodeURIComponent(registerId)}`, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { success?: boolean; data?: { operator: { id: string; name: string; switched: boolean }; permissions: string[]; canApplyDiscounts: boolean; tillLimits?: POSOperator["tillLimits"]; offlinePass?: string } } | null) => {
        if (!json?.success || !json.data) return;
        const data = json.data;
        rememberOfflinePass(registerId, data.offlinePass);
        setOperator({ id: data.operator.id, name: data.operator.name, switched: data.operator.switched, permissions: data.permissions, canApplyDiscounts: data.canApplyDiscounts, tillLimits: data.tillLimits });
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [registerId, offline.isOffline]);
  const settings = React.useMemo<POSSettings>(() => {
    if (operator.permissions.length === 0) {
      return withManagerApproval({ ...pageSettings, cashierId: operator.id || pageSettings.cashierId, cashierName: operator.name || pageSettings.cashierName, cashierSwitched: operator.switched }, !offline.isOffline);
    }
    const may = (key: string) => operator.permissions.includes(key);
    return withManagerApproval({
      ...pageSettings,
      cashierId: operator.id,
      cashierName: operator.name,
      cashierSwitched: operator.switched,
      tillLimits: operator.tillLimits ?? pageSettings.tillLimits,
      canApplyDiscounts: may("pos.discount"),
      canDiscountCombos: may("pos.combo_discount"),
      // Roles review 11: the role's own cap here; the page's seat may have had no discount right (cap 0),
      // and an older page no limits: then the business's cap comes from the snapshot.
      discountCapPercent: may("pos.discount")
        ? (operator.tillLimits?.discountPercent ?? offline.snapshot?.settings.pos.discountCapPercent ?? (pageSettings.discountCapPercent || 100))
        : 0,
      canOverridePrice: may("pos.price_override"),
      canVoid: may("pos.void"),
      canReturn: may("pos.return"),
      canSellOnCredit: may("pos.credit_sale"),
      canSellExpired: may("pos.sell_expired"),
      canMoveCash: may("pos.cash_in_out"),
      canOpenRegister: may("pos.open_register"),
      canCloseRegister: may("pos.close_register"),
      // Shift R4: older cached pages carry no blindClose, which reads as off.
      canSeeExpectedCash: !pageSettings.blindClose || may("pos.view_expected_cash"),
      canApproveVariance: may("pos.approve_variance"),
      // docs/QUOTATION_PLAN.md §4.6: while Settings → Quotations is on, with `quotations.convert` and `sales.create`.
      canOpenQuotations: pageSettings.quotationsOn === true && may("quotations.convert") && may("sales.create"),
    }, !offline.isOffline);
  }, [pageSettings, operator, offline.snapshot?.settings.pos.discountCapPercent, offline.isOffline]);
  // The idle lock (Settings → POS): ends a colleague's switch on the server and survives a reload.
  const { locked: idleLocked, unlock: unlockIdle } = usePosIdleLock({
    minutes: settings.idleLockMinutes,
    isOffline: offline.isOffline,
    switched: operator.switched,
  });

  const { products, setProducts, categories, setCategories, cart: cartRaw, setCart, searchQuery, setSearchQuery, stockStatus, setStockStatus, mobileTab, setMobileTab, addToCart: addToCartRaw, registerHoldSale, registerQuotationScan, registerKioskScan, onSaleBusyChange, onCustomerPricingChange, saleBlockedReason: registerBlockedReason, soldOut = NO_SOLD_OUT } =
    controlledState;
  // BT port wave 6: lines a package use covers go to the server at no charge, marked with the package they use.
  const packageUses = usePackageUses();
  const cart = React.useMemo(() => (Object.keys(packageUses).length === 0 ? cartRaw : cartRaw.map((item) => (packageUses[item.id] ? { ...item, price: 0, listPrice: 0, shelfPrice: undefined, lineDiscount: undefined, packageUse: { packageId: packageUses[item.id]!.packageId } } : item))), [cartRaw, packageUses]);

  // This register's drawer: sales are tagged with it so the closing count can
  // be checked against them; a business can require one to be open before selling.
  const register = usePOSRegister({ registerId, isOffline: offline.isOffline, reportReachable, reportUnreachable, onQueued: offline.refreshQueue });
  const [showRegisterDialog, setShowRegisterDialog] = React.useState(false);
  // Shift R5: the stale-drawer prompt opens the drawer dialog straight at the count.
  const [registerDialogStep, setRegisterDialogStep] = React.useState<"summary" | "close">("summary");

  // After each snapshot pull, the tile pictures are fetched once more so the
  // service worker keeps them for an offline grid (lib/pos/offline-images.ts).
  React.useEffect(() => {
    if (offline.isOffline || !offline.snapshotAt || offline.offlineProducts.length === 0) return;
    void warmPOSImages(offline.offlineProducts);
    // Once per snapshot: the products arrive with it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offline.snapshotAt]);

  const quickKeys = usePOSQuickKeys({ registerId, isOffline: offline.isOffline, offlineProducts: offline.offlineProducts, snapshotIds: offline.snapshot?.quickKeys });

  // A return against a sale found in the sales dialog, and the refund of an
  // exchange waiting to pay toward the next sale.
  const [returnSale, setReturnSale] = React.useState<SaleRow | null>(null);
  const refreshSalesRef = React.useRef<(() => void) | null>(null);
  const [exchangeCredit, setExchangeCredit] = React.useState<POSExchangeCredit | null>(null);
  const registerSessionId = register.session?._id ?? null;
  const refreshRegister = register.refresh;
  // A drawer closed offline: each time the queue moves, ask whether its close is in yet.
  const queuedCount = offline.queued.length;
  React.useEffect(() => {
    if (register.closePending && !offline.isOffline) void refreshRegister();
  }, [queuedCount, register.closePending, offline.isOffline, refreshRegister]);
  const taxTables = offline.snapshot?.tax ?? EMPTY_TAX;
  const snapshotReady = Boolean(offline.snapshot);
  const saleBlockedReason =
    registerBlockedReason ??
    (settings.requireOpenRegister && !register.session && !register.isLoading ? tp("register.openToSell") : null) ??
    (!snapshotReady ? tp("offline.noSnapshotYet") : null);

  // Which sale the cart is: it moves on when the sale is cleared, held, paid, resumed or replaced, so an Undo that was offered for an
  // earlier sale puts nothing into a later one.
  const [saleEpoch] = React.useState(() => {
    let sale = 0;
    return { bump: () => void (sale += 1), now: () => sale };
  });
  // Idempotency key for the in-progress sale; cleared on success/cart reset.
  const saleRequestIdRef = React.useRef<string | null>(null);
  // G11: the seat confirmed selling expired batches for the sale in progress; cleared with it.
  const allowExpiredRef = React.useRef(false);
  // Gift Cards R1: a sale whose POST gave no answer and could not be queued, until the server says what became of it.
  const pendingSaleCheckRef = React.useRef<{ key: string; registerId: string; sentAt: number; giftCardTender: boolean; onFound: (detail: SaleDetail) => void } | null>(null);
  const [saleCheck, setSaleCheck] = React.useState<POSSaleCheckState | null>(null);

  // Set through `setCustomer` below: attaching, changing or removing a customer re-prices the cart for them.
  const [customer, setCustomerState] = React.useState<POSCustomer | null>(null);
  // G12: who made the sale on the floor (Settings → POS "Salesperson on each sale").
  const [salesperson, setSalesperson] = React.useState<SalespersonChoice | null>(null);
  const [customerSearch, setCustomerSearch] = React.useState("");
  // The customer row (COUNTER-2 §4.2): F2 puts the cursor in its search (or on its ✕ once a customer is chosen).
  const customerFocusRef = React.useRef<HTMLElement | null>(null);
  const [selectedCategory, setSelectedCategory] = React.useState<string>("");
  const [orderNote, setOrderNote] = React.useState("");
  const [isLoading, setIsLoading] = React.useState(false);
  const [isProcessing, setIsProcessing] = React.useState(false);
  const [paymentError, setPaymentError] = React.useState<string | null>(null);
  const [completedSale, setCompletedSale] = React.useState<POSCompletedSale | null>(null);
  const [completedDetail, setCompletedDetail] = React.useState<SaleDetail | null>(null);
  const [showCustomerDialog, setShowCustomerDialog] = React.useState(false);
  const [customerMode, setCustomerMode] = React.useState<CustomerMode>("search");
  const [isWalkIn, setIsWalkIn] = React.useState(false);
  const [newCustomerName, setNewCustomerName] = React.useState("");
  const [newCustomerEmail, setNewCustomerEmail] = React.useState("");
  const [newCustomerPhone, setNewCustomerPhone] = React.useState("");
  // CRM §4.2: "agrees to offers" for the number and the email typed, unticked at the start.
  const [newCustomerSmsConsent, setNewCustomerSmsConsent] = React.useState(false);
  const [newCustomerEmailConsent, setNewCustomerEmailConsent] = React.useState(false);
  const [isCreatingCustomer, setIsCreatingCustomer] = React.useState(false);
  const [selectedProduct, setSelectedProduct] = React.useState<POSProduct | null>(null);
  // G3: the item the cashier is asking another branch for.
  const [requestProduct, setRequestProduct] = React.useState<POSProduct | null>(null);
  // Posmic BT T2 Pharmacy (D-758): the medicine whose alternative brands are shown.
  const [alternativesProduct, setAlternativesProduct] = React.useState<POSProduct | null>(null);
  // Posmic D-836: an electronics shop's device details, from the card menu.
  const [detailsProduct, setDetailsProduct] = React.useState<POSProduct | null>(null);
  const [showTakePaymentDialog, setShowTakePaymentDialog] = React.useState(false);
  const [showDiscountDialog, setShowDiscountDialog] = React.useState(false);
  const [taxExempt, setTaxExempt] = React.useState<{ reason: string; reference?: string } | null>(null);
  const [showTaxExemptDialog, setShowTaxExemptDialog] = React.useState(false);
  const [showHoldDialog, setShowHoldDialog] = React.useState(false);
  const [showHeldOrdersDialog, setShowHeldOrdersDialog] = React.useState(false);
  // Every way into the held sales (the toolbar's chip, Resume N held, the cart's menu, F4, a link) goes through this one door: the
  // held sales' own list is W5-T1's (pos-workspace, held-orders-dialog), which changes what it opens.
  const openHeld = React.useCallback(() => setShowHeldOrdersDialog(true), []);
  // W5-T1: the sale just taken paid a table's order: closing its receipt screen goes back to the floor.
  const paidTabRef = React.useRef(false);
  const [showKioskOrdersDialog, setShowKioskOrdersDialog] = React.useState(false);
  const [kioskScan, setKioskScan] = React.useState<string | null>(null);
  const [showSalesDialog, setShowSalesDialog] = React.useState(false);
  // The receipt number a sale page's "Return" opened the Sales box at.
  const [salesFind, setSalesFind] = React.useState<string | null>(null);
  // BT T3 Fashion (posmic D-767): Settings → Inventory "RFID": a pad's tags add their pieces; the sale deactivates them.
  const [rfidOpen, setRfidOpen] = React.useState(false);
  const saleEpcsRef = React.useRef<Set<string>>(new Set());
  // The ref for the sale's finish (a callback); the state for the screen.
  const [saleEpcs, setSaleEpcs] = React.useState<ReadonlySet<string>>(() => new Set());
  const [heldOrders, setHeldOrders] = React.useState<HeldOrder[]>([]);
  const [resumingHeldId, setResumingHeldId] = React.useState<string | null>(null);
  // Where a resumed sale lands: the lines scrolled to their top and focus on Checkout (COUNTER-2 §4.3).
  const linesTopRef = React.useRef<HTMLDivElement>(null);
  const checkoutRef = React.useRef<HTMLButtonElement>(null);
  const focusCheckoutAfterResume = React.useRef(false);
  const [kioskCheckout, setKioskCheckout] = React.useState<ActiveKioskCheckout | null>(null);
  const kioskCheckoutRef = React.useRef<ActiveKioskCheckout | null>(null);
  const [kioskPendingCount, setKioskPendingCount] = React.useState(0);
  const kioskPendingCountRef = React.useRef(0);
  const [showSaleCompleteModal, setShowSaleCompleteModal] = React.useState(false);
  const [lastPaymentMethod, setLastPaymentMethod] = React.useState<string | null>(null);
  const [discount, setDiscount] = React.useState<POSDiscount | null>(null);
  // docs/QUOTATION_PLAN.md §4.6: the quotation the sale is made from; its dialog, a number scanned, the one being opened.
  const tq = useTranslations("quotations.pos");
  const [saleQuotation, setSaleQuotation] = React.useState<POSSaleQuotation | null>(null);
  const [showQuotationDialog, setShowQuotationDialog] = React.useState(false);
  const [quotationScan, setQuotationScan] = React.useState<string | null>(null);
  const [openingQuotationId, setOpeningQuotationId] = React.useState<string | null>(null);
  const [pendingQuotationId, setPendingQuotationId] = React.useState<string | null>(null);
  // CRM §4.10: a coupon the server accepted; it is the sale's discount while on (never with a typed one).
  const [coupon, setCoupon] = React.useState<AppliedCoupon | null>(null);
  const [showCouponDialog, setShowCouponDialog] = React.useState(false);
  const [lineDiscountItemId, setLineDiscountItemId] = React.useState<string | null>(null);
  const [lineNoteItemId, setLineNoteItemId] = React.useState<string | null>(null);
  // rst-t1: the line whose options are being changed.
  const [optionsItemId, setOptionsItemId] = React.useState<string | null>(null);
  // BT port wave 1 (pharmacy, posmic BT T2): a look-alike medicine warns as it is added.
  const addToCart = React.useCallback(
    (product: POSProduct, variant?: POSVariant) => {
      const alike = product.medicine?.lookAlikes ?? [];
      if (alike.length > 0) toast.warning(tSafe("pharmacy.lookAlikes.tillWarning", "Looks like {names}: check the name and strength before handing it over.", { names: alike.join(", ") }));
      addToCartRaw(product, variant);
    },
    [addToCartRaw, tSafe],
  );
  // BT port wave 1 (grocery weights): the line being weighed with its container.
  const [weighItemId, setWeighItemId] = React.useState<string | null>(null);
  // CRM 2 P36: the line whose serials (IMEI) are being scanned.
  const [serialItemId, setSerialItemId] = React.useState<string | null>(null);
  const [priceItemId, setPriceItemId] = React.useState<string | null>(null);
  const [priceText, setPriceText] = React.useState("");
  const [qtyItemId, setQtyItemId] = React.useState<string | null>(null);
  const [qtyText, setQtyText] = React.useState("");
  const [lastReceipt, setLastReceipt] = React.useState<ReceiptPrintPayload | null>(null);
  const printReceiptRef = React.useRef<((receipt: ReceiptPrintPayload | null) => Promise<void>) | null>(null);

  const currency = settings.currency;
  const fp = React.useCallback((amount: number) => formatCurrency(Number(amount) || 0, currency), [currency]);
  const currencySymbol = React.useMemo(() => currencySymbolOf(currency), [currency]);

  const releaseKioskClaim = React.useCallback((claim: ActiveKioskCheckout) => {
    void fetch(`/api/pos/kiosk-orders/${encodeURIComponent(claim.orderId)}/release`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ registerId, cartSessionId: claim.cartSessionId, claimToken: claim.claimToken }),
    }).catch(() => undefined);
  }, [registerId]);

  // The queue is deliberately a light, visible-till poll: a kiosk customer
  // gets a prompt only when a cashier can act, and no staff order data is
  // cached in the browser while the POS is hidden.
  const refreshKioskQueueBadge = React.useCallback(async () => {
    if (offline.isOffline || !operator.permissions.includes("pos.kiosk_orders")) {
      kioskPendingCountRef.current = 0;
      setKioskPendingCount(0);
      return;
    }
    try {
      const params = new URLSearchParams({ registerId, status: "placed,expired" });
      const response = await fetch(`/api/pos/kiosk-orders?${params.toString()}`, { cache: "no-store" });
      const json = await response.json().catch(() => null) as { success?: boolean; data?: { orders?: unknown[] } } | null;
      if (!response.ok || !json?.success) return;
      const next = json.data?.orders?.length ?? 0;
      if (next > 0 && kioskPendingCountRef.current === 0 && document.visibilityState === "visible") playPOSSound("addToCart");
      kioskPendingCountRef.current = next;
      setKioskPendingCount(next);
    } catch {
      // A network error must never turn the normal POS offline or erase a
      // count that was already shown; opening the queue reads it fresh.
    }
  }, [offline.isOffline, operator.permissions, registerId]);

  React.useEffect(() => {
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") void refreshKioskQueueBadge();
    };
    void refreshKioskQueueBadge();
    const interval = window.setInterval(refreshWhenVisible, 10_000);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [refreshKioskQueueBadge]);

  const openKioskOrder = React.useCallback(async (order: StaffKioskOrderDetail, claim: KioskClaim) => {
    if (cart.length > 0) {
      releaseKioskClaim({ orderId: claim.orderId, ticket: order.ticket, estimatedTotal: order.estimatedTotal, claimToken: claim.token, cartSessionId: claim.cartSessionId, claimExpiresAt: claim.expiresAt, claimLost: false });
      toast.error(tSafe("pos.kioskOrders.finishCurrent", "Finish, hold or clear the current cart before opening a kiosk order."));
      return false;
    }
    if (offline.isOffline) {
      releaseKioskClaim({ orderId: claim.orderId, ticket: order.ticket, estimatedTotal: order.estimatedTotal, claimToken: claim.token, cartSessionId: claim.cartSessionId, claimExpiresAt: claim.expiresAt, claimLost: false });
      toast.error(tSafe("pos.kioskOrders.onlineOnly", "Kiosk orders can only be opened while this till is online."));
      return false;
    }
    try {
      const ids = Array.from(new Set(order.lines.map((line) => line.productId)));
      const response = await fetch(`/api/pos/products?${new URLSearchParams({ registerId, ids: ids.join(",") }).toString()}`);
      const json = await response.json().catch(() => null) as { success?: boolean; data?: { products?: POSProduct[] }; message?: string } | null;
      if (!response.ok || !json?.success) throw new Error(json?.message || "Catalogue lookup failed");
      const liveProducts = json.data?.products ?? [];
      // Price and listPrice begin as the immutable kiosk snapshot. The shared
      // held-cart revalidator can therefore distinguish an old quote from a
      // cashier override and show exactly what live stock/pricing changed.
      const snapshotCart: POSCartItem[] = order.lines.map((line, index) => {
        const product = liveProducts.find((entry) => entry._id === line.productId);
        const variant = product?.variants.find((entry) => entry._id === line.variantId);
        return {
          id: `kiosk:${order.id}:${index}`,
          productId: line.productId,
          ...(line.variantId ? { variantId: line.variantId } : {}),
          kind: product?.kind ?? "stock",
          name: line.name,
          ...(line.variantLabel ? { variantName: line.variantLabel } : {}),
          price: line.unitPrice,
          listPrice: line.unitPrice,
          shelfPrice: line.unitPrice,
          quantity: line.qty,
          unit: product?.unit ?? { name: "item", symbol: "", decimals: 0 },
          maxStock: variant?.stock ?? product?.stock ?? 0,
          taxGroupId: product?.taxGroupId ?? null,
          chargeTax: product?.chargeTax ?? false,
          ...(product ? comboCartFields(product) : {}),
        };
      });
      const revalidated = revalidateHeldCart(snapshotCart, liveProducts, { currency });
      if (revalidated.isEmpty) throw new Error(tSafe("pos.kioskOrders.nothingAvailable", "No item in this kiosk order is currently available."));
      if (revalidated.adjustments.length > 0) {
        const summary = describeHeldOrderAdjustments(revalidated.adjustments, (kind, count) => tSafe(`pos.held.${kind}`, `${count} changed`));
        if (!window.confirm(tSafe("pos.kioskOrders.acknowledgeChanges", "This kiosk order changed: {changes}. Continue with the current cart?", { changes: summary }))) {
          releaseKioskClaim({ orderId: claim.orderId, ticket: order.ticket, estimatedTotal: order.estimatedTotal, claimToken: claim.token, cartSessionId: claim.cartSessionId, claimExpiresAt: claim.expiresAt, claimLost: false });
          return false;
        }
      }
      saleRequestIdRef.current = null;
      saleEpoch.bump();
      setCart(revalidated.cart);
      setCustomerState(null);
      onCustomerPricingChange?.(null);
      setSalesperson(null);
      setIsWalkIn(true);
      setOrderNote("");
      setDiscount(null);
      setCoupon(null);
      setTaxExempt(null);
      setSaleQuotation(null);
      setKioskCheckout({ orderId: claim.orderId, ticket: order.ticket, estimatedTotal: order.estimatedTotal, claimToken: claim.token, cartSessionId: claim.cartSessionId, claimExpiresAt: claim.expiresAt, claimLost: false });
      setMobileTab("cart");
      if (revalidated.adjustments.length > 0) toast.warning(tSafe("pos.kioskOrders.changesAccepted", "Kiosk order changes were acknowledged. Review the current total before taking payment."));
      return true;
    } catch (caught) {
      releaseKioskClaim({ orderId: claim.orderId, ticket: order.ticket, estimatedTotal: order.estimatedTotal, claimToken: claim.token, cartSessionId: claim.cartSessionId, claimExpiresAt: claim.expiresAt, claimLost: false });
      toast.error(caught instanceof Error ? caught.message : tSafe("pos.kioskOrders.openFailed", "The kiosk order could not be opened."));
      return false;
    }
  }, [cart.length, currency, offline.isOffline, onCustomerPricingChange, registerId, releaseKioskClaim, setCart, setMobileTab, tSafe]);

  // The lease is renewed only while this cart is active. A stale/revoked
  // claim blocks payment rather than silently turning the cart into a normal
  // POS sale; the cashier returns it to the queue and claims it again.
  React.useEffect(() => {
    if (!kioskCheckout || kioskCheckout.claimLost) return;
    const renew = async () => {
      try {
        const response = await fetch(`/api/pos/kiosk-orders/${encodeURIComponent(kioskCheckout.orderId)}/renew`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ registerId, cartSessionId: kioskCheckout.cartSessionId, claimToken: kioskCheckout.claimToken }),
        });
        const json = await response.json().catch(() => null) as { success?: boolean; data?: { claim?: { expiresAt?: string } } } | null;
        if (!response.ok || !json?.success) throw new Error();
        const expiresAt = json.data?.claim?.expiresAt;
        if (expiresAt) setKioskCheckout((current) => current && current.orderId === kioskCheckout.orderId ? { ...current, claimExpiresAt: expiresAt } : current);
      } catch {
        setKioskCheckout((current) => current && current.orderId === kioskCheckout.orderId ? { ...current, claimLost: true } : current);
        toast.error(tSafe("pos.kioskOrders.claimLost", "This kiosk order is no longer claimed by this till. Refresh the queue before taking payment."));
      }
    };
    const interval = window.setInterval(() => void renew(), 30_000);
    return () => window.clearInterval(interval);
  }, [kioskCheckout, registerId, tSafe]);

  // Navigation, sign-out and an operator switch unmount the till surface.
  // Best-effort release shortens the queue wait; the server's conditional
  // token check keeps it harmless if another till already took over.
  React.useEffect(() => {
    kioskCheckoutRef.current = kioskCheckout;
  }, [kioskCheckout]);
  React.useEffect(
    () => () => {
      const claim = kioskCheckoutRef.current;
      if (claim) releaseKioskClaim(claim);
    },
    [releaseKioskClaim],
  );

  /**
   * Attach, change or remove the customer, and price the cart for them (lib/customers/group-pricing.ts):
   * their group's price list or discount, offline too. A gift card and a price the cashier typed stay as
   * they are; the workspace prices new items for them from now on.
   */
  const setCustomer = React.useCallback(
    (next: POSCustomer | null) => {
      setCustomerState(next);
      const pricing = customerPricingOf(next);
      onCustomerPricingChange?.(pricing);
      // A line keeping its quoted price (docs/QUOTATION_PLAN.md P1) stays as quoted.
      setCart((prev) => repriceCart(prev, pricing, currency));
    },
    [currency, onCustomerPricingChange, setCart],
  );
  // A terminal that goes away takes its customer with it: new items are no longer priced for them.
  React.useEffect(() => () => onCustomerPricingChange?.(null), [onCustomerPricingChange]);

  React.useEffect(() => {
    configurePOSSounds(settings.sounds);
  }, [settings.sounds]);

  // Holds belong to one register, not to the browser.
  const holdScope = React.useMemo(() => heldOrdersScope(registerId), [registerId]);
  // Only a line just added animates and is brought into view (COUNTER-2 §4.1): exactly one new line, never a cart filled at once.
  const [lineIds, setLineIds] = React.useState<readonly string[]>(() => cart.map((line) => line.id));
  const [freshLineId, setFreshLineId] = React.useState<string | null>(null);
  useApplyOnChange([cart], () => {
    const ids = cart.map((line) => line.id);
    const added = ids.filter((id) => !lineIds.includes(id));
    setLineIds(ids);
    setFreshLineId(added.length === 1 && ids.length > lineIds.length ? added[0]! : null);
  });
  const hydrated = useHydrated();
  useApplyOnChange([holdScope, hydrated], () => {
    if (hydrated) setHeldOrders(loadHeldOrders(holdScope));
  });

  // Cashier dashboard (R1, R4): a link opens the till at a dialog (?open=close|held|sales),
  // read once and acted on when the drawer is known; "close" only at that drawer's register.
  const posIntent = React.useRef<PosIntent | null | undefined>(undefined);
  React.useEffect(() => {
    if (posIntent.current === undefined) posIntent.current = takePosIntent();
    const intent = posIntent.current;
    if (!intent || register.isLoading) return;
    posIntent.current = null;
    if (intent.open === "held") openHeld();
    else if (intent.open === "sales") {
      setSalesFind(intent.find ?? null);
      setShowSalesDialog(true);
    }
    else if (intent.open === "kiosk" && operator.permissions.includes("pos.kiosk_orders")) setShowKioskOrdersDialog(true);
    // A quotation's "Open in POS" (docs/QUOTATION_PLAN.md §4.6): opened once the till can read it.
    else if (intent.open === "quotation") setPendingQuotationId(intent.id ?? null);
    else if (register.session && settings.canCloseRegister && (!intent.register || intent.register === registerId)) {
      setRegisterDialogStep("close");
      setShowRegisterDialog(true);
    }
  }, [openHeld, operator.permissions, register.isLoading, register.session, registerId, settings.canCloseRegister]);

  // ---------------------------------------------------------------- the money
  // G7: a tax-exempt customer's sale is tax-free while their exemption holds (the server's rule,
  // lib/tax/sale-tax.ts), by the till's own day; past its last day they pay tax again.
  const today = new Date().toLocaleDateString("en-CA");
  const customerExempt = customerExemptionHolds(customer, today);
  const customerExemptionEnded = customerExemptionExpired(customer, today);
  const saleExempt = Boolean(taxExempt) || customerExempt;
  // Combo P12: the seat's own key, never offered for a manager's approval (withManagerApproval leaves it).
  const canDiscountCombos = settings.canDiscountCombos === true;
  // CRM 2 P39: the automatic offers, worked out here from the snapshot's catalogue (offline too) by
  // the same applyPromotions the server runs on the sale. The clock moves each minute so a happy
  // hour starts and ends on its own; without a catalogue (switched off) nothing here runs.
  const promotionCatalog = offline.snapshot?.promotions ?? null;
  const hasPromotions = (promotionCatalog?.promotions.length ?? 0) > 0;
  const hasBuyXGetY = promotionCatalog?.promotions.some((promotion) => promotion.type === "buy_x_get_y") ?? false;
  const quoteCustomerId = customer && !customer._id.startsWith(PENDING_CUSTOMER_PREFIX) ? customer._id : null;
  const { quote: offerQuote, pending: offerQuotePending } = useOfferQuote({
    registerId,
    cart,
    customerId: quoteCustomerId,
    discount,
    priced: !offline.isOffline && !tabOrder && !coupon && !saleQuotation && !taxExempt
      && (hasPromotions || Boolean(quoteCustomerId)) && !cart.some((line) => line.packageUse || !line.productId),
    freeGoodsEnabled: hasBuyXGetY && !offline.isOffline,
  });
  const freeGoods = offerQuote?.freeGoods ?? [];
  const checkoutBlockedReason = saleBlockedReason ?? (offerQuotePending ? tSafe("pos.offers.checking", "Checking the offers…") : null);
  // Gym & Club fixes (B6): a membership or a package is sold to a person: the payment does not open without the customer.
  const planNeedsMember = !customer && cart.some((item) => item.planKind) ? tSafe("pos.plan.needsMember", "Pick the member first: a plan is sold to a person.") : null;
  const [promotionMinute, setPromotionMinute] = React.useState(() => Math.floor(Date.now() / 60_000));
  React.useEffect(() => {
    if (!hasPromotions) return;
    const timer = window.setInterval(() => setPromotionMinute(Math.floor(Date.now() / 60_000)), 15_000);
    return () => window.clearInterval(timer);
  }, [hasPromotions]);
  const promotions = React.useMemo(
    () => (hasPromotions ? cartPromotions({ cart, catalog: promotionCatalog, locationId: place.branchId, currency, customer, now: new Date(promotionMinute * 60_000) }) : null),
    [hasPromotions, cart, promotionCatalog, place.branchId, currency, customer, promotionMinute],
  );
  const promotionLines = React.useMemo(() => promotionByLine(cart, promotions), [cart, promotions]);
  // A coupon with offers on the cart: the server judged it after them (and maybe off their lines, D7), so its amount stands.
  const couponDiscount = React.useMemo(() => (coupon ? (promotions ? { type: "amount" as const, value: coupon.amount } : coupon.discount) : null), [coupon, promotions]);
  const totals = React.useMemo(
    // A quotation's amounts off are shared by the part of it sold, as the server shares them (P10).
    // A coupon puts no share on a combo (CRM §4.10); a typed sale discount reaches one with the key (P12).
    () =>
      cartTotals({
        cart: cartForTotals(cart, currency),
        discount: coupon ? couponDiscount ?? coupon.discount : saleDiscountForTotals(discount, cart, saleQuotation, currency),
        taxExempt: saleExempt,
        tax: taxTables,
        currency,
        comboDiscount: coupon ? false : canDiscountCombos,
        promotions: promotions?.lines,
      }),
    [cart, coupon, couponDiscount, discount, saleQuotation, saleExempt, taxTables, currency, canDiscountCombos, promotions],
  );
  // W5-T1 review: a table's order in review is the server's bill (POST /api/restaurant/tabs/:id/bill, the sale's own pricing
  // and its checks), never the till's sum over its own catalogue, which may not hold an item on the tab, taxes a combo as one
  // line and does not know the tab's customer. The review shows these figures and the payment charges this total and says so
  // (`billTotal`); until the bill is read (or when it cannot be) the review shows no total and takes no payment. The bill is
  // asked for whom the payment will name: a customer on file by id, a new one as the sale's body carries them.
  const reviewingTab = tabOrder?.phase === "review";
  const newCustomer = React.useMemo(() => namedNewCustomer(customer), [customer]);
  const tabBill = useTabBill(
    tabOrder && reviewingTab && !offline.isOffline && cart.length > 0
      ? { tabId: tabOrder.tabId, version: tabOrder.version, customerId: customer && !newCustomer ? customer._id : null, customer: newCustomer, taxExempt }
      : null,
    tSafe("restaurant.till.order.bill.failed", "The bill could not be worked out."),
  );
  const billed = tabBill.bill;
  // rst-t3: the tip on top of a table's bill (the payment charges both; the server keeps the tip beside the sale).
  const [tabTip, setTabTip] = React.useState(0);
  React.useEffect(() => setTabTip(0), [tabOrder?.tabId]);
  // The order moved on under the review (another till, a send): the server's version is ahead of the review's, so the order
  // is read again, and its new version asks for its bill. When that read fails (no answer in time, the line down) the
  // review would wait for a bill that cannot come: it says the order could not be read, and offers to read it again.
  const billStale = tabBill.status === "stale";
  const tabOrderRef = React.useRef(tabOrder);
  React.useEffect(() => {
    tabOrderRef.current = tabOrder;
  });
  const [orderReadFailed, setOrderReadFailed] = React.useState(false);
  const readOrderAgain = React.useCallback(async () => {
    const read = (await tabOrderRef.current?.onStale()) ?? true;
    setOrderReadFailed(!read);
  }, []);
  React.useEffect(() => {
    if (billStale) void readOrderAgain();
  }, [billStale, readOrderAgain]);
  const orderUnread = billStale && orderReadFailed;
  /** Why the review cannot be paid yet for want of its bill; null once the bill is read (and outside a review). */
  const billWait: string | null =
    !reviewingTab || billed || cart.length === 0 || offline.isOffline
      ? null
      : tabBill.status === "failed"
        ? (tabBill.error ?? tSafe("restaurant.till.order.bill.failed", "The bill could not be worked out."))
        : orderUnread
          ? tSafe("restaurant.till.order.readFailed", "The order could not be read again.")
          : tSafe("restaurant.till.order.bill.reading", "Working out the bill…");
  // A table's order has no customer row while its items are taken (the tab's customer is the tab's own). Its review keeps one
  // when a way of paying needs a customer: a deposit, the rest on account, or a balance of theirs (store credit, points).
  const tabCustomerRow =
    reviewingTab &&
    (settings.allowDeposits === true ||
      (settings.canSellOnCredit === true && settings.enabledTenders.includes("credit")) ||
      settings.tenderKinds.some((kind) => kind.requiresCustomer && settings.enabledTenders.includes(kind.kind)));
  const reloadBill = tabBill.reload;
  /** Try again: the bill when it could not be read; the order first when it is the order's own read that failed. */
  const billFailed = tabBill.status === "failed";
  const retryBill = () => {
    if (billFailed) return reloadBill();
    setOrderReadFailed(false);
    void readOrderAgain();
  };
  // A refused payment reads the bill again. When it then comes to another sum than the one charged, the cashier is told so,
  // and does not ask the customer for the old one again.
  const billAfterRefusal = React.useRef<{ charged: number; reading: boolean } | null>(null);
  const billStatus = tabBill.status;
  React.useEffect(() => {
    const refused = billAfterRefusal.current;
    if (!refused) return;
    if (!billed) {
      if (billStatus === "loading" || billStatus === "stale") refused.reading = true;
      return;
    }
    // The bill still on screen from before the refusal is not the answer: only one read since.
    if (!refused.reading) return;
    billAfterRefusal.current = null;
    if (billed.totals.total !== refused.charged) {
      toast.warning(tSafe("restaurant.till.order.bill.changed", "The bill is now {total}. Take the payment again.", { total: fp(billed.totals.total) }));
    }
  }, [billed, billStatus, fp, tSafe]);
  // rst-t3: the service charge is a line of the bill, shown on its own row (not in the subtotal); the tip is on top of the total.
  const figures = React.useMemo(
    () => (billed ? { ...billed.totals, subtotal: roundMoney(billed.totals.subtotal - (billed.serviceCharge?.amount ?? 0)), total: roundMoney(billed.totals.total + tabTip), comboSaving: billed.comboSaving } : totals),
    [billed, totals, tabTip],
  );
  // A combo shows at its own price: its saving is in neither the subtotal nor the line discounts the till shows.
  const subtotal = roundMoney(figures.subtotal - figures.comboSaving);
  const lineDiscountTotal = Math.max(0, roundMoney(figures.lineDiscountTotal - figures.comboSaving));
  const discountedSubtotal = figures.discountedSubtotal;
  const discountAmount = figures.discountAmount;
  const tax = figures.tax;
  const total = offerQuote?.total ?? figures.total;
  // The gift card lines (sold at their value: no discount, no tax): no balance pays for them (R5).
  const giftCardTotal = quantizeToCurrency(
    cart.filter((item) => item.kind === "gift_card").reduce((sum, item) => sum + item.price * item.quantity, 0),
    currency,
  );
  // A review's bill says how its sale is taxed and which offers came off it (the tab's own customer may be exempt, or in an offer).
  const shownExempt = billed ? billed.totals.exempt : saleExempt;
  // Exempt because of who the sale is for (the till's customer, or the tab's own, whom only the bill knows): not a choice here.
  const exemptByCustomer = customerExempt || (billed !== null && billed.totals.exempt && !taxExempt);
  const taxMode: "added" | "included" | "exempt" = shownExempt ? "exempt" : (billed ? billed.totals.inclusive : taxTables.pricesIncludeTax) ? "included" : "added";
  const shownOffers = React.useMemo<AppliedPromotions | null>(
    () => (billed ? { lines: cart.map(() => null), offers: billed.offers, saving: roundMoney(billed.offers.reduce((sum, offer) => sum + offer.amount, 0)) } : promotions),
    [billed, cart, promotions],
  );
  const offersSaving = shownOffers?.saving ?? 0;
  // The customer display: the sale as the screen facing the customer shows it (lib/pos/customer-display.ts). A review whose
  // bill is still being read shows the customer nothing rather than a sum that may not be the bill.
  const displayCart = billWait ? NO_LINES : cart;
  const displayView = React.useMemo(
    () =>
      customerDisplayView({
        cart: displayCart,
        totals: { ...figures, subtotal, lineDiscountTotal },
        taxMode,
        currency,
        customer,
        paying: showTakePaymentDialog,
        completed: showSaleCompleteModal ? completedSale : null,
        promotions: shownOffers,
      }),
    [displayCart, figures, subtotal, lineDiscountTotal, taxMode, currency, customer, showTakePaymentDialog, showSaleCompleteModal, completedSale, shownOffers],
  );
  const localeHref = useLocaleHref();
  const customerDisplay = useCustomerDisplay(registerId, displayView, localeHref);
  const canApplyDiscounts = settings.canApplyDiscounts;
  // G6: who may sell tax-free on request (Settings → Tax may ask for `pos.tax_exempt`).
  const canSellTaxFree = settings.canSellTaxFree ?? canApplyDiscounts;
  const totalItems = cart.length;
  const totalUnits = unitsInCart(cart);
  const showingFavourites = selectedCategory === FAVOURITES && !searchQuery;
  const gridProducts = showingFavourites ? quickKeys.products : products;
  // E-T-17: the Counter's code column only where a code tells more than the name does. Decided over the whole catalogue when the till
  // holds it, and kept once on: no column coming and going between categories. A restaurant's till (W5-T1) passes `true` to turn it off.
  const showCodes = useCodeColumn(offline.offlineProducts.length > 0 ? offline.offlineProducts : gridProducts, false);
  // Settings → Point of sale: whether every tracked product may be sold past zero.
  const oversellPolicy = offline.snapshot?.settings.pos.oversellPolicy ?? "product";
  // The star chip and the rail's star only when the till has favourites (the hold menu still offers Favourite either way).
  const showFavouritesPill = quickKeys.products.length > 0;

  // The layout applies from `lg` on; below it the till is one column with the grid.
  const isWide = useMediaQuery("(min-width: 1024px)");
  const counterView = layout === "counter" && isWide;
  const aisleView = layout === "aisle" && isWide;
  const cartOnLeft = layout === "lane";
  // Aisle has no grid: a category picked, or a search typed, drops its products over the sale.
  const [aislePickerOpen, setAislePickerOpen] = React.useState(false);
  // Aisle's lines as a list, as cards or as a compact list (the icons beside the stock filter), remembered on this device.
  const [aisleLinesView, setAisleLinesView] = React.useState<AisleLinesView>("list");
  useApplyOnChange([hydrated], () => {
    if (!hydrated) return;
    try {
      const stored = window.localStorage.getItem(AISLE_LINES_VIEW_KEY);
      if (stored === "cards" || stored === "compact") setAisleLinesView(stored);
    } catch {
      // Storage blocked: the list it is.
    }
  });
  const chooseAisleLinesView = (next: AisleLinesView) => {
    setAisleLinesView(next);
    try {
      window.localStorage.setItem(AISLE_LINES_VIEW_KEY, next);
    } catch {
      // Storage full or blocked: the choice lasts this session.
    }
  };
  // How the products show (4 to 8 cards in a row, or the list): this register's own, kept on this device. A stored 10 or 12
  // (the old choices) reads as 8 (lib/pos/product-view.ts).
  const productViewKey = `${GRID_COLUMNS_KEY_PREFIX}${registerId}`;
  const [productView, setProductView] = React.useState<ProductView>(DEFAULT_PER_ROW);
  useApplyOnChange([hydrated, productViewKey], () => {
    if (!hydrated) return;
    try {
      const stored = window.localStorage.getItem(productViewKey);
      // E-T-4: a phone with no choice made yet opens on the list (two cards a row left room for two products on the screen).
      setProductView(stored === null && window.matchMedia?.("(max-width: 639.98px)").matches ? "list" : parseProductView(stored));
    } catch {
      // Storage blocked: six it is.
    }
  });
  const chooseProductView = (next: ProductView) => {
    setProductView(next);
    try {
      window.localStorage.setItem(productViewKey, serializeProductView(next));
    } catch {
      // Storage full or blocked: the choice lasts this session.
    }
  };
  const listView = productView === "list";
  // Aisle's picker is narrower than the grid: 7 and 8 in a row read as 6 there.
  const pickerView = pickerProductView(productView);
  const gridColumns = perRowOf(productView);
  // The cards in a row of the Beam and Lane grid: the choice scaled to the width the rail leaves (the rail's own width is read at each
  // measure and watched, so the cards keep their size as it opens and folds), and never under the minimum card (gridColumnCount).
  const beamColumnsOf = React.useCallback(
    (width: number) => {
      const railExtra = railSlot ? Math.max(0, railSlot.getBoundingClientRect().width - POS_RAIL_FOLDED_WIDTH) : 0;
      return gridColumnCount(gridColumns, width, railExtra, isWide);
    },
    [gridColumns, isWide, railSlot],
  );
  const [gridRef, gridColumnsShown] = useMeasuredColumns(beamColumnsOf, railSlot);
  // Aisle's picker: by the width of the sale's box, which is always there (the picker's own grid exists only while it is open, and
  // the per-row menu in the strip must say the number on screen whether it is open or not).
  const pickerColumnsOf = React.useCallback((width: number) => gridColumnCount(perRowOf(pickerView), width, 0, true, PICKER_GRID_INSETS), [pickerView]);
  const [aisleSaleRef, pickerColumnsShown] = useMeasuredColumns(pickerColumnsOf);
  // Aisle opens on the empty sale with its hint (as it first did, not W6-T1's full grid): the products drop down only for a category
  // picked or a search typed. The customer is in the cart's column beside it, so F2 leaves an open picker where it is.
  const showAislePicker = aisleView && (aislePickerOpen || searchQuery.length > 0);
  const pickAisleCategory = React.useCallback((categoryId: string) => {
    setSelectedCategory(categoryId);
    setAislePickerOpen(true);
  }, []);
  // Putting the products away also clears the search that brought them, and the
  // strip goes back to All, so tapping the same category again drops it down again.
  const closeAislePicker = React.useCallback(() => {
    setAislePickerOpen(false);
    setSelectedCategory("");
    if (searchQuery) setSearchQuery("");
  }, [searchQuery, setSearchQuery]);
  // The star, from the card's toggle, the hold's drop bar and the card menu: it says what it did, with an Undo (use-favourite-toggle.ts).
  const toggleFavourite = useFavouriteToggle(quickKeys);
  const tileState = React.useCallback(
    (product: POSProduct): POSProductTileState => {
      const inCart = cart.find((item) => item.productId === product._id && !item.variantId);
      const totalInCart = inCart ? inCart.quantity : cart.reduce((sum, item) => (item.productId === product._id && item.variantId ? sum + item.quantity : sum), 0);
      const onSale = !!product.comparePrice && product.comparePrice > product.price;
      // The kitchen's sold-out mark on the whole item: the card says Sold out and, like an item out of stock, is not tapped.
      const markedSoldOut = soldOut.wholeItem(product._id);
      const unavailable = markedSoldOut ? ("sold_out" as const) : null;
      if (product.combo) {
        // How many its parts' shelves make here, by the till's own stock rule (docs/COMBO_PLAN.md §4.5).
        const canMake = comboCanMake(product.combo, { oversellPolicy });
        return { totalInCart, stockIsALimit: canMake !== null, isOutOfStock: canMake === 0 || markedSoldOut, onSale, stock: canMake ?? 0, combo: true, unavailable };
      }
      const stockIsALimit = !productAllowsOversell(withTillOversellPolicy({ oversellPolicy }, product));
      return { totalInCart, stockIsALimit, isOutOfStock: (stockIsALimit && product.stock <= 0) || markedSoldOut, onSale, stock: product.stock, unavailable };
    },
    [cart, oversellPolicy, soldOut],
  );
  // The rail's (and Counter's) category counts, from the offline snapshot (the whole
  // catalogue); a category counts its subcategories' products, as the grid's filter does.
  const countsCategories = isWide;
  const categoryCounts = React.useMemo(() => {
    if (!countsCategories || offline.offlineProducts.length === 0) return null;
    const parentOf = new Map(categories.map((category) => [category._id, category.parentId]));
    const counts = new Map<string, number>([["", offline.offlineProducts.length]]);
    for (const product of offline.offlineProducts) {
      const seen = new Set<string>();
      for (let id = product.categoryId; id && !seen.has(id); id = parentOf.get(id) ?? null) {
        seen.add(id);
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
    return counts;
  }, [countsCategories, offline.offlineProducts, categories]);
  // What the Counter list and the Aisle drop-down announce over their rows.
  const productsHeaderLabel = searchQuery
    ? `“${searchQuery}”`
    : showingFavourites
      ? tp("quickKeys.tab")
      : (categories.find((category) => category._id === selectedCategory)?.name ?? tp("allProducts"));
  const productsHeaderCount = !searchQuery && stockStatus === "all" && !showingFavourites ? (categoryCounts?.get(selectedCategory) ?? gridProducts.length) : gridProducts.length;

  const previewTotal = React.useCallback(
    (candidate: POSDiscount | null) =>
      cartTotals({ cart: cartForTotals(cart, currency), discount: saleDiscountForTotals(candidate, cart, saleQuotation, currency), taxExempt: saleExempt, tax: taxTables, currency, comboDiscount: canDiscountCombos, promotions: promotions?.lines }).total,
    [cart, saleQuotation, saleExempt, taxTables, currency, canDiscountCombos, promotions],
  );

  // ----------------------------------------------------------- data fetching
  const hasCategoriesRef = React.useRef(categories.length > 0);
  React.useEffect(() => {
    hasCategoriesRef.current = categories.length > 0;
  }, [categories.length]);

  const productQuery = React.useMemo(() => {
    const params = new URLSearchParams({ registerId });
    if (searchQuery) params.set("search", searchQuery);
    if (selectedCategory && selectedCategory !== FAVOURITES) params.set("category", selectedCategory);
    if (stockStatus !== "all") params.set("stockStatus", stockStatus);
    return params.toString();
  }, [registerId, searchQuery, selectedCategory, stockStatus]);

  // The snapshot the grid's rows were filtered from while the server could not
  // be asked; null once the server answers (lib/pos/grid-query.ts).
  const answeredFromSnapshotRef = React.useRef<POSProduct[] | null>(null);
  // The same fact for render: the snapshot lists products in its own order (by id), not by name, so no letter strip stands over it.
  const [listFromSnapshot, setListFromSnapshot] = React.useState(false);

  // Lazy loading: the grid shows a page and asks for the next when scrolled to
  // its end (POSLoadMore), up to Settings → POS "Products shown at the POS"
  // (0: all). `nextOffset` is where the next page starts, null when none.
  const shownCap = settings.gridProducts && settings.gridProducts > 0 ? settings.gridProducts : Infinity;
  const [nextOffset, setNextOffset] = React.useState<number | null>(null);
  const [loadingMore, setLoadingMore] = React.useState(false);
  const pageAbortRef = React.useRef<AbortController | null>(null);

  /** The first `count` rows of the snapshot that answer the query, and whether it holds more. */
  const fromSnapshot = React.useCallback(
    (query: string, count: number) => {
      const params = new URLSearchParams(query);
      const limit = Math.min(count, shownCap);
      const rows = filterOfflineProducts(offline.offlineProducts, {
        search: params.get("search") || "",
        categoryId: params.get("category") || "",
        stockStatus: (params.get("stockStatus") as POSStockStatusFilter) || "all",
        limit,
      });
      return { rows, next: rows.length === limit && limit < shownCap ? rows.length : null };
    },
    [offline.offlineProducts, shownCap],
  );

  const fetchProducts = React.useCallback(
    async (query: string, signal: AbortSignal) => {
      try {
        const res = await fetch(`/api/pos/products?${query}`, { signal });
        const json = await res.json();
        if (signal.aborted) return false;
        if (res.status !== 401 && res.status !== 403) reportReachable();
        if (!json.success) return false;
        answeredFromSnapshotRef.current = null;
        setListFromSnapshot(false);
        setProducts(json.data.products);
        setNextOffset(json.data.nextOffset ?? null);
        if (!hasCategoriesRef.current || json.data.categories?.length) setCategories(json.data.categories ?? []);
        return true;
      } catch (error) {
        if ((error as Error)?.name === "AbortError") return false;
        // The server is unreachable: answer the same question from the snapshot
        // instead of emptying the grid under the cashier's hands.
        reportUnreachable();
        answeredFromSnapshotRef.current = offline.offlineProducts;
        setListFromSnapshot(true);
        const { rows, next } = fromSnapshot(query, POS_PRODUCT_PAGE_SIZE);
        setProducts(rows);
        setNextOffset(next);
        if (offline.offlineCategories.length) setCategories(offline.offlineCategories);
        return true;
      } finally {
        if (!signal.aborted) setIsLoading(false);
      }
    },
    [setProducts, setCategories, offline.offlineProducts, offline.offlineCategories, reportReachable, reportUnreachable, fromSnapshot],
  );

  // What the grid currently reflects; the first render fetched nothing, so the
  // first query always runs.
  const appliedQueryRef = React.useRef("");
  React.useEffect(() => {
    const stale = gridNeedsRequery({
      query: productQuery,
      appliedQuery: appliedQueryRef.current,
      answeredFrom: answeredFromSnapshotRef.current,
      snapshot: offline.offlineProducts,
    });
    if (!stale) return;
    const appliedSearch = new URLSearchParams(appliedQueryRef.current).get("search") ?? "";
    const searchChanged = appliedSearch !== searchQuery;
    // A page still on its way belongs to the old question.
    pageAbortRef.current?.abort();
    setLoadingMore(false);
    setIsLoading(true);
    const controller = new AbortController();
    const timer = setTimeout(
      () => {
        void fetchProducts(productQuery, controller.signal).then((applied) => {
          if (applied) appliedQueryRef.current = productQuery;
        });
      },
      searchChanged && appliedQueryRef.current ? 300 : 0,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [fetchProducts, productQuery, searchQuery, offline.offlineProducts]);

  const loadMoreProducts = React.useCallback(() => {
    const query = appliedQueryRef.current;
    if (nextOffset === null || loadingMore || !query || query !== productQuery) return;
    if (answeredFromSnapshotRef.current) {
      const { rows, next } = fromSnapshot(query, nextOffset + POS_PRODUCT_PAGE_SIZE);
      setProducts(rows);
      setNextOffset(next);
      return;
    }
    const controller = new AbortController();
    pageAbortRef.current = controller;
    setLoadingMore(true);
    void (async () => {
      try {
        const res = await fetch(`/api/pos/products?${query}&offset=${nextOffset}`, { signal: controller.signal });
        const json = await res.json();
        if (controller.signal.aborted) return;
        if (!json.success) {
          setNextOffset(null);
          return;
        }
        const page: POSProduct[] = json.data.products;
        setProducts((shown) => {
          const have = new Set(shown.map((product) => product._id));
          return [...shown, ...page.filter((product) => !have.has(product._id))];
        });
        setNextOffset(json.data.nextOffset ?? null);
      } catch (error) {
        // Unreachable mid-scroll: stop here rather than asking on every scroll.
        if ((error as Error)?.name !== "AbortError") setNextOffset(null);
      } finally {
        if (!controller.signal.aborted) setLoadingMore(false);
      }
    })();
  }, [nextOffset, loadingMore, productQuery, fromSnapshot, setProducts]);

  // The unseen end of the grid's, Counter's and Aisle's list; Favourites is one short list.
  const loadMoreMark = showingFavourites ? null : (
    <POSLoadMore hasMore={nextOffset !== null && !isLoading} loading={loadingMore} onLoadMore={loadMoreProducts} pageKey={nextOffset ?? -1} />
  );

  // The letter scroller (COUNTER-2 §4.10): with no search, not on Favourites, 24 products or more in view, and the catalogue fully
  // loaded (no page left to fetch), so a jump never lands short of the letter.
  const productPaneRef = React.useRef<HTMLDivElement>(null);
  const letterMarks = React.useMemo(
    () => (!searchQuery && !showingFavourites && !listFromSnapshot && nextOffset === null && !isLoading && gridProducts.length >= LETTER_INDEX_MIN ? letterStrip(gridProducts.map((product) => product.name), showFavouritesPill) : []),
    [searchQuery, showingFavourites, listFromSnapshot, nextOffset, isLoading, gridProducts, showFavouritesPill],
  );
  const jumpToProduct = React.useCallback(
    (index: number) => {
      const id = gridProducts[index]?._id;
      if (id) productPaneRef.current?.querySelector(`[data-product-id="${id}"]`)?.scrollIntoView?.({ block: "start" });
    },
    [gridProducts],
  );
  const letters =
    letterMarks.length > 0 && !aisleView ? <LetterIndex marks={letterMarks} onJump={jumpToProduct} onFavourites={() => setSelectedCategory(FAVOURITES)} /> : null;

  // ---------------------------------------------------------- cart operations
  // The whole cart's demand on an item a combo takes part of (docs/COMBO_PLAN.md §4.5): a line's own
  // limit cannot see the combo's share, or the loose item's. Past the shelf: refused, or a warning
  // where the till may sell below zero.
  const shortageText = React.useCallback(
    (short: CartShortage) =>
      tp(short.blocking ? "combo.short" : "combo.shortBelowZero", { name: short.name, onHand: short.onHand, need: short.need, unit: short.unit }),
    [tp],
  );
  const withinShelves = React.useCallback(
    (prev: POSCartItem[], next: POSCartItem[]): POSCartItem[] => {
      const short = newCartShortage(prev, next, { oversellPolicy });
      if (!short) return next;
      if (short.blocking) {
        toast.error(shortageText(short));
        playPOSSound("error");
        return prev;
      }
      toast.warning(shortageText(short));
      return next;
    },
    [oversellPolicy, shortageText],
  );

  const updateQuantity = React.useCallback(
    (itemId: string, delta: number) => {
      setCart((prev) =>
        withinShelves(
          prev,
          prev.map((item) => {
            if (item.id !== itemId) return item;
            const newQty = Number((item.quantity + delta).toFixed(item.unit.decimals));
            if (newQty <= 0) return item;
            // P8: a quoted line sells no more than was quoted; more is a line of its own.
            if (overQuotedQuantity(item, newQty)) {
              toast.error(tq("moreThanQuoted", { qty: formatQty(item.quotation!.qty, item.unit.decimals), unit: item.unit.symbol }));
              return item;
            }
            if (newQty > item.maxStock) {
              toast.error(tp("outOfStock"));
              return item;
            }
            return { ...item, quantity: newQty };
          }),
        ),
      );
    },
    [setCart, tp, tq, withinShelves],
  );

  const updateQuantityRef = React.useRef(updateQuantity);
  React.useEffect(() => {
    updateQuantityRef.current = updateQuantity;
  });

  const setQuantity = React.useCallback(
    (itemId: string, qty: number) => {
      setCart((prev) =>
        withinShelves(
          prev,
          prev.map((item) => {
            if (item.id !== itemId) return item;
            const next = Number(qty.toFixed(item.unit.decimals));
            if (!(next > 0)) return item;
            if (overQuotedQuantity(item, next)) {
              toast.error(tq("moreThanQuoted", { qty: formatQty(item.quotation!.qty, item.unit.decimals), unit: item.unit.symbol }));
              return { ...item, quantity: Math.min(item.quotation!.qty, item.maxStock) };
            }
            if (next > item.maxStock) {
              toast.error(tp("outOfStock"));
              return { ...item, quantity: item.maxStock };
            }
            return { ...item, quantity: next };
          }),
        ),
      );
    },
    [setCart, tp, tq, withinShelves],
  );

  // The sale as the cashier built it, for the callbacks that must stay the same function while it changes (a product card is
  // drawn again only when its own figures change, so what it calls cannot depend on the cart).
  const cartRef = React.useRef(cart);
  React.useEffect(() => {
    cartRef.current = cart;
  });
  /** Lines taken off the sale, each at the place it had, and a toast whose Undo puts them back exactly (COUNTER-2 §4.7). */
  const takeOffWithUndo = React.useCallback(
    (plan: { next: POSCartItem[]; removed: RemovedLine<POSCartItem>[] }, message: string) => {
      if (plan.removed.length === 0) return;
      const epoch = saleEpoch.now();
      // Only these lines leave, whatever else changed meanwhile (the functional form): a second removal in the same moment does not
      // write the first one's lines back.
      const gone = new Set(plan.removed.map(({ item }) => item.id));
      setCart((prev) => prev.filter((line) => !gone.has(line.id)));
      toast.info(message, {
        duration: UNDO_MS,
        action: {
          label: tSafe("pos.till2.undo", "Undo"),
          onClick: () => {
            if (saleEpoch.now() !== epoch) return void toast.info(tSafe("pos.till2.undoGone", "That sale has moved on, so nothing was put back."));
            setCart((prev) => restoreLines(prev, plan.removed));
          },
        },
      });
    },
    [setCart, tSafe],
  );
  const removeFromCart = React.useCallback(
    (itemId: string) => {
      const plan = removeLineById(cart, itemId);
      takeOffWithUndo(plan, tSafe("pos.till2.lineRemoved", "{name} removed", { name: plan.removed[0]?.item.name ?? "" }));
    },
    [cart, takeOffWithUndo, tSafe],
  );

  const applyLineDiscount = React.useCallback(
    (itemId: string, lineDiscount: POSLineDiscount | null) => {
      setCart((prev) =>
        prev.map((item) => {
          if (item.id !== itemId) return item;
          if (!lineDiscount) {
            const { lineDiscount: _omit, ...rest } = item;
            void _omit;
            return rest;
          }
          return { ...item, lineDiscount };
        }),
      );
    },
    [setCart],
  );

  const applyWeight = React.useCallback(
    (itemId: string, weight: { gross: number; tare: number } | null) => {
      setCart((prev) =>
        prev.map((item) => {
          if (item.id !== itemId) return item;
          if (!weight) {
            const { weight: _omit, ...rest } = item;
            void _omit;
            return rest;
          }
          const places = Math.max(0, Math.min(6, item.unit.decimals));
          return { ...item, quantity: Number((weight.gross - weight.tare).toFixed(places)), weight: { gross: weight.gross, tare: weight.tare, tareSource: "manual" as const } };
        }),
      );
    },
    [setCart],
  );

  // rst-t1: a line's options changed: its price moves by the change in the options, and it joins a line with the same ones.
  const applyLineOptions = React.useCallback(
    (itemId: string, chosen: NonNullable<POSCartItem["modifiers"]>) => {
      setCart((prev) => {
        const line = prev.find((item) => item.id === itemId);
        if (!line) return prev;
        const base = quantizeToCurrency(line.listPrice - (line.modifiers ?? []).reduce((sum, modifier) => sum + modifier.priceDelta, 0), currency);
        const listPrice = modifiedUnitPrice(base, chosen.map((modifier) => modifier.priceDelta), currency);
        const id = modifierLineId(itemId.split("~")[0]!, chosen);
        const { modifiers: _old, ...rest } = line;
        void _old;
        const next: POSCartItem = { ...rest, id, listPrice, price: listPrice, ...(chosen.length ? { modifiers: chosen } : {}) };
        const twin = id !== itemId ? prev.find((item) => item.id === id) : undefined;
        if (twin) return prev.filter((item) => item.id !== itemId).map((item) => (item.id === id ? { ...item, quantity: item.quantity + line.quantity } : item));
        return prev.map((item) => (item.id === itemId ? next : item));
      });
    },
    [currency, setCart],
  );

  const applyLineNote = React.useCallback(
    (itemId: string, note: string | null) => {
      setCart((prev) =>
        prev.map((item) => {
          if (item.id !== itemId) return item;
          if (!note) {
            const { lineNote: _omit, ...rest } = item;
            void _omit;
            return rest;
          }
          return { ...item, lineNote: note };
        }),
      );
    },
    [setCart],
  );

  const applyPriceOverride = React.useCallback(
    (itemId: string, price: number | null) => {
      setCart((prev) => prev.map((item) => (item.id === itemId ? { ...item, price: price === null ? item.listPrice : quantizeToCurrency(price, currency) } : item)));
    },
    [currency, setCart],
  );

  const refuseDiscount = React.useCallback(() => toast.error(tp("toast.discountNotAllowed")), [tp]);
  const openLineDiscountDialog = React.useCallback(
    (itemId: string) => {
      if (!canApplyDiscounts) return refuseDiscount();
      // D3/P12: more off a combo's own price only with `pos.combo_discount`.
      if (cart.find((item) => item.id === itemId)?.combo && !canDiscountCombos) return toast.error(tp("combo.discountNotAllowed"));
      setLineDiscountItemId(itemId);
    },
    [canApplyDiscounts, canDiscountCombos, cart, refuseDiscount, tp],
  );
  const openOrderDiscountDialog = React.useCallback(() => {
    if (!canApplyDiscounts) return refuseDiscount();
    if (coupon) return toast.error(tp("coupon.refusal.WITH_SALE_DISCOUNT"));
    // P12: without `pos.combo_discount` a sale discount leaves combos out, so a sale of combos alone takes none.
    if (!saleDiscountHasRoom(cart, canDiscountCombos)) return toast.error(tp("combo.saleDiscountNotAllowed"));
    setShowDiscountDialog(true);
  }, [canApplyDiscounts, canDiscountCombos, cart, coupon, refuseDiscount, tp]);

  // ---------------------------------------------------------------- the coupon (CRM §4.10)
  // Online only and while coupons are switched on; checked by the server against these very lines.
  // A sale from a quotation sells at its prices and discounts: no coupon on top (createSale refuses one).
  // W5-T1: a table's order is sold at its prices as taken: no coupon here.
  const couponsOffered = tillOffersCoupon(settings.coupons, offline.isOffline) && saleQuotation === null && !tabOrder;
  const couponBody = React.useMemo<CouponCheckBody | null>(
    () =>
      cart.length > 0 && place.branchId
        ? {
            locationId: place.branchId,
            customerId: customer && !customer._id.startsWith(PENDING_CUSTOMER_PREFIX) ? customer._id : null,
            // The sale's own lines (a combo by its product, priced by the server), as the sale sends them.
            lines: saleLinesFromCart(cart).map(({ productId, variantId, qty, price, lineDiscount }) => ({ productId, variantId, qty, price, lineDiscount })),
          }
        : null,
    [cart, customer, place.branchId],
  );
  useCouponRecheck({
    coupon,
    body: couponBody,
    onChecked: setCoupon,
    onRefused: (message) => {
      setCoupon(null);
      toast.error(tp("coupon.removed", { reason: message }));
    },
  });
  // An empty sale, or a till gone offline, takes the coupon off: a queued sale cannot carry one.
  React.useEffect(() => {
    if (!coupon) return;
    if (offline.isOffline) {
      setCoupon(null);
      toast.warning(tp("coupon.refusal.OFFLINE"));
    } else if (cart.length === 0) setCoupon(null);
  }, [cart.length, coupon, offline.isOffline, tp]);
  const openCouponDialog = React.useCallback(() => {
    if (discount) return toast.error(tp("coupon.refusal.WITH_SALE_DISCOUNT"));
    setShowCouponDialog(true);
  }, [discount, tp]);
  const openPriceDialog = React.useCallback(
    (item: POSCartItem) => {
      // P7: a combo sells at its own price.
      if (item.combo) return toast.error(tp("combo.ownPrice"));
      // P1: a line keeping its quoted price takes no other.
      if (item.quotation?.locked) return toast.error(tq("priceLocked"));
      if (!settings.canOverridePrice) return toast.error(tp("toast.priceOverrideNotAllowed"));
      setPriceItemId(item.id);
      setPriceText(String(item.price));
    },
    [settings.canOverridePrice, tp, tq],
  );
  // P8: the quotation's own sale discount stays on its sale (the server applies it); another may replace it.
  const applySaleDiscount = React.useCallback(
    (next: POSDiscount | null) => {
      if (!next && isQuotedSaleDiscount(discount, saleQuotation)) return toast.error(tq("discountStays"));
      setDiscount(next);
    },
    [discount, saleQuotation, tq],
  );

  const lineDiscountItem = React.useMemo(() => (lineDiscountItemId ? cart.find((item) => item.id === lineDiscountItemId) : null), [lineDiscountItemId, cart]);
  const lineNoteItem = React.useMemo(() => (lineNoteItemId ? cart.find((item) => item.id === lineNoteItemId) : null), [lineNoteItemId, cart]);
  const serialItem = React.useMemo(() => (serialItemId ? (cart.find((item) => item.id === serialItemId) ?? null) : null), [serialItemId, cart]);
  /** CRM 2 P36: a line's serials saved; its quantity is how many units they name. */
  const applyLineSerials = React.useCallback(
    (itemId: string, serials: string[]) => setCart((prev) => prev.map((item) => (item.id === itemId ? { ...item, serials, quantity: Math.min(serials.length, item.maxStock) } : item))),
    [setCart],
  );
  /** CRM 2 P36: a sale is paid only when every line of an item with serial numbers names one per unit; else its dialog opens. */
  const serialsMissing = React.useCallback(() => {
    const line = lineMissingSerials(cart);
    if (!line) return false;
    toast.error(tp("serial.missing", { name: line.name }));
    setSerialItemId(line.id);
    return true;
  }, [cart, tp]);
  const priceItem = React.useMemo(() => (priceItemId ? cart.find((item) => item.id === priceItemId) : null), [priceItemId, cart]);
  const qtyItem = React.useMemo(() => (qtyItemId ? cart.find((item) => item.id === qtyItemId) : null), [qtyItemId, cart]);

  const clearCart = React.useCallback(() => {
    // A cashier who abandons a kiosk cart must not leave its lease live until
    // timeout. The release is conditional, so a takeover can never be erased.
    if (kioskCheckout) releaseKioskClaim(kioskCheckout);
    saleRequestIdRef.current = null;
    allowExpiredRef.current = false;
    pendingSaleCheckRef.current = null;
    setSaleCheck(null);
    saleEpoch.bump();
    setCart([]);
    // BT T3 Fashion (posmic D-767): the tags read for this sale go with it.
    saleEpcsRef.current = new Set();
    setSaleEpcs(new Set());
    setCustomer(null);
    setSalesperson(null);
    setIsWalkIn(false);
    setOrderNote("");
    setCompletedSale(null);
    setCompletedDetail(null);
    setDiscount(null);
    setCoupon(null);
    setTaxExempt(null);
    setLineDiscountItemId(null);
    setLineNoteItemId(null);
    setSaleQuotation(null);
    setKioskCheckout(null);
  }, [kioskCheckout, releaseKioskClaim, setCart, setCustomer]);

  /**
   * Clear sale (COUNTER-2 §4.3): empties the sale at once and says so with an Undo for 8 seconds, with no confirm (D-21). Undo
   * brings back the lines, the customer, the salesperson, the note, the discount, the coupon and the tax exemption. A kiosk
   * order or a quotation on the cart is cleared the old way (its claim is given up: there is nothing to bring back).
   */
  const clearSale = React.useCallback(() => {
    if (kioskCheckout || saleQuotation || cart.length === 0) {
      clearCart();
      return;
    }
    const before = { cart, customer, isWalkIn, salesperson, orderNote, discount, coupon, taxExempt };
    clearCart();
    const epoch = saleEpoch.now();
    toast.info(tSafe("pos.till2.saleCleared", "Sale cleared"), {
      duration: CLEAR_UNDO_MS,
      action: {
        label: tSafe("pos.till2.undo", "Undo"),
        onClick: () => {
          // Held, paid, resumed or replaced since: that sale is over.
          if (saleEpoch.now() !== epoch) return void toast.info(tSafe("pos.till2.undoGone", "That sale has moved on, so nothing was put back."));
          // A new sale rung up since would be written over: the cashier finishes or clears it first.
          if (cartRef.current.length > 0) return void toast.error(tp("held.finishFirst"));
          setCart(before.cart);
          // The customer as it was, not re-priced: the lines come back at the prices they had.
          setCustomerState(before.customer);
          onCustomerPricingChange?.(customerPricingOf(before.customer));
          setIsWalkIn(before.isWalkIn);
          setSalesperson(before.salesperson);
          setOrderNote(before.orderNote);
          setDiscount(before.discount);
          setCoupon(before.coupon);
          setTaxExempt(before.taxExempt);
        },
      },
    });
  }, [cart, clearCart, coupon, customer, discount, isWalkIn, kioskCheckout, onCustomerPricingChange, orderNote, saleQuotation, salesperson, setCart, taxExempt, tSafe, tp]);

  /** Hold or menu: every line of a product off the sale (not one unit: the stepper's minus does that), with an Undo. */
  const removeProductFromSale = React.useCallback(
    (product: POSProduct) => {
      // A table's review: the lines are the order's, not the cart's. The card takes the product's last line off through the row's own
      // removal (at once for an item not sent, a reason and an approval for one the kitchen has), never a toast over a cart that cannot change.
      const review = tabOrderRef.current;
      if (review?.phase === "review") {
        const row = removableRowOf(cartRef.current, review.removable, product._id);
        if (row) review.onRemove?.(row.rowId, row.quantity);
        return;
      }
      const plan = removeProductLines(cartRef.current, product._id);
      const units = plan.removed.reduce((sum, { item }) => sum + item.quantity, 0);
      takeOffWithUndo(plan, tSafe("pos.till2.productRemoved", "{name} ×{count} removed", { name: product.name, count: Math.round(units * 1000) / 1000 }));
    },
    [takeOffWithUndo, tSafe],
  );
  /** The stepper on a product card: one fewer of the product's last line, and at the last unit the line comes off. */
  const stepProductDown = React.useCallback(
    (product: POSProduct) => {
      const review = tabOrderRef.current;
      if (review?.phase === "review") {
        const row = removableRowOf(cartRef.current, review.removable, product._id);
        if (row) review.onRemove?.(row.rowId, 1);
        return;
      }
      const lines = cartRef.current.filter((line) => line.productId === product._id);
      const line = lines[lines.length - 1];
      if (!line) return;
      if (line.quantity > 1) return updateQuantityRef.current(line.id, -1);
      // The last unit: the line comes off, with its Undo.
      takeOffWithUndo(removeLineById(cartRef.current, line.id), tSafe("pos.till2.lineRemoved", "{name} removed", { name: line.name }));
    },
    [takeOffWithUndo, tSafe],
  );

  // ---------------------------------------------------------------- customers
  // F2: the customer row's search takes the cursor (it opens its results as it is focused); on a small screen the cart tab shows first.
  // In Aisle the customer sits in the cart's column (its panel, or the row), beside an open picker, which stays.
  const openCustomerDialog = React.useCallback(() => {
    if (!isWide) setMobileTab("cart");
    customerFocusRef.current?.focus();
  }, [isWide, setMobileTab]);
  // The row's search opened (focused, typed in): the results, from a clean form.
  const openCustomerSearch = React.useCallback(() => {
    setCustomerMode("search");
    setShowCustomerDialog(true);
  }, []);
  // "+ New" and "+ Create "abc"": the create form, the typed text as the name.
  const openCustomerCreate = React.useCallback((name: string) => {
    setCustomerMode("create");
    setNewCustomerName(name);
    setShowCustomerDialog(true);
  }, []);
  const closeCustomerDialog = React.useCallback(() => {
    setShowCustomerDialog(false);
    setCustomerSearch("");
    setNewCustomerName("");
    setNewCustomerEmail("");
    setNewCustomerPhone("");
    setNewCustomerSmsConsent(false);
    setNewCustomerEmailConsent(false);
    setIsCreatingCustomer(false);
    // Aisle's customer panel stays open: it goes back to Existing Customer.
    setCustomerMode("search");
  }, []);
  const selectCustomer = React.useCallback(
    (row: POSCustomer) => {
      setCustomer(row);
      setIsWalkIn(false);
      closeCustomerDialog();
    },
    [closeCustomerDialog, setCustomer],
  );
  const setWalkInCustomer = React.useCallback(() => {
    setCustomer(null);
    setIsWalkIn(true);
    closeCustomerDialog();
  }, [closeCustomerDialog, setCustomer]);

  /**
   * A customer named at the counter. Online, M3's counter route finds or makes
   * them. Offline, the creation is QUEUED (`customer_create`) and the sale
   * carries the name and number too, so the replay finds the same person by
   * phone whichever order the two land in.
   */
  const createNewCustomer = React.useCallback(async () => {
    const name = newCustomerName.trim();
    const email = newCustomerEmail.trim();
    const phone = newCustomerPhone.trim();
    if (!name || (!email && !phone)) return toast.error(tp("customer.nameContactRequired"));
    setIsCreatingCustomer(true);
    const clientRequestId = newClientRequestId();
    // The ticks travel in the body, so an offline replay writes them by the same
    // rules, at the time they were given here (`consentAt`).
    const smsConsent = Boolean(phone) && newCustomerSmsConsent;
    const emailConsent = Boolean(email) && newCustomerEmailConsent;
    const body = {
      name,
      email: email || undefined,
      phone: phone || undefined,
      clientRequestId,
      ...(smsConsent ? { smsConsent: true } : {}),
      ...(emailConsent ? { emailConsent: true } : {}),
      ...(smsConsent || emailConsent ? { consentAt: new Date().toISOString() } : {}),
    };
    try {
      let res: Response | null = null;
      if (!offline.isOffline) {
        try {
          res = await fetch("/api/customers/counter", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        } catch {
          res = null;
        }
      }
      if (res) {
        const json = await res.json().catch(() => null);
        if (res.status !== 401 && res.status !== 403) reportReachable();
        if (json?.success && json.data.customer.isActive === false) {
          // The number is an archived customer's: a sale to them is refused, and the
          // number cannot make anyone new. Restoring them is the back office's.
          toast.error(tp("customer.archivedFound", { name: json.data.customer.name }));
        } else if (json?.success) {
          selectCustomer(toTillCustomer(json.data.customer));
          toast.success(json.data.created ? tp("customer.created") : tp("customer.found", { name: json.data.customer.name }));
        } else {
          toast.error(json?.message || tp("customer.createError"));
        }
        return;
      }
      reportUnreachable();
      try {
        await offline.queue({ clientRequestId, scope: registerId, kind: "customer_create", payload: body, status: "pending", queuedAt: new Date().toISOString(), attempts: 0, name, cashierId: settings.cashierId });
      } catch (error) {
        toast.error(error instanceof OfflineStorageUnavailableError ? tp("offline.noStorage") : tp("customer.createError"));
        return;
      }
      selectCustomer({ _id: `${PENDING_CUSTOMER_PREFIX}${clientRequestId}`, name, ...(phone ? { phone } : {}), ...(email ? { email } : {}) });
      toast.success(tp("customer.queuedOffline"));
    } finally {
      setIsCreatingCustomer(false);
    }
  }, [newCustomerName, newCustomerEmail, newCustomerPhone, newCustomerSmsConsent, newCustomerEmailConsent, offline, registerId, reportReachable, reportUnreachable, selectCustomer, settings.cashierId, tp]);

  const handleProductClick = React.useCallback(
    (product: POSProduct) => {
      if (product.variants && product.variants.length > 0) setSelectedProduct(product);
      else addToCart(product);
    },
    [addToCart],
  );

  // ----------------------------------------------------------------- receipts
  const tenderLabel = React.useCallback((method: string) => (t.has(`pos.tenders.${method}`) ? t(`pos.tenders.${method}`) : method), [t]);
  const receiptLabels = React.useMemo<ReceiptLabels>(
    () => ({
      receipt: tp("receipt.receipt"),
      date: tp("receipt.date"),
      cashier: tp("receipt.cashier"),
      salesperson: tSafe("pos.receipt.salesperson", "Served by"),
      batch: tSafe("pos.receipt.batch", "Batch"),
      expires: tSafe("pos.receipt.expires", "Exp"),
      manufactured: tSafe("pos.receipt.manufactured", "Mfg"),
      serial: tp("serial.receiptSerial"),
      warranty: tp("serial.receiptWarranty"),
      customer: tp("receipt.customer"),
      taxNumber: tp("receipt.taxNumber"),
      customerTaxId: tp("receipt.customerTaxId"),
      qty: tp("receipt.qty"),
      item: tp("receipt.item"),
      price: tp("receipt.price"),
      amount: tp("receipt.amount"),
      subtotal: tp("receipt.subtotal"),
      discount: tp("receipt.discount"),
      tax: tp("receipt.tax"),
      taxIncluded: tp("receipt.taxIncluded"),
      taxExempt: tp("receipt.taxExempt"),
      rounding: tp("receipt.rounding"),
      total: tp("receipt.total"),
      paid: tp("receipt.paid"),
      change: tp("receipt.change"),
      due: tp("receipt.due"),
      thanks: tp("receipt.thanks"),
      provisional: tp("receipt.provisional"),
      scanHint: tp("receipt.scanHint"),
      saved: tSafe("pos.promotion.saved", "You saved today"),
      // v1.1 (W5-T2): the table a restaurant sale was made on.
      table: tSafe("pos.receipt.table", "Table"),
      // rst-t4: a counter sale's order number (the customers' order board).
      orderNumber: tSafe("pos.receipt.orderNumber", "Your order number"),
    }),
    [tp, tSafe],
  );

  /** The receipt payload for a sale the server has, the way every receipt is built. */
  const receiptFor = React.useCallback(
    (sale: SaleDetail): ReceiptPrintPayload => {
      const change = sale.tenders.reduce((sum, tender) => sum + (tender.change ?? 0), 0);
      return {
        number: sale.number,
        soldAt: sale.soldAt,
        branchName: sale.locationName,
        registerName: sale.registerName,
        cashierName: sale.cashierName,
        salespersonName: sale.salespersonName || undefined,
        customerName: sale.customerName || undefined,
        ...(sale.customerTaxId ? { customerTaxId: sale.customerTaxId } : {}),
        // Shelf prices, every markdown once, the paper adding up (lib/pos/receipt-figures.ts); a service's stylist under its line.
        ...storedSaleReceiptFigures({ ...sale, lines: sale.lines.map((line) => ({ ...line, name: nameWithProvider(line.name, line.provider, tSafe("pos.stylist.label", "Stylist")) })) }),
        payments: sale.tenders.map((tender) => ({ label: tenderLabel(tender.method), amount: tender.amount })),
        change,
        due: sale.due,
        dueKind: sale.dueKind ?? null,
        extraLines: receiptExtraLines(sale, fp),
        localReceiptNumber: sale.localReceiptNumber,
        // v1.1 (W5-T2): a restaurant sale's table, on the first print and on a reprint.
        ...receiptTableOf(sale),
        // rst-t4: the order number, when Settings → Restaurant prints it.
        ...receiptOrderNumberOf(sale),
      };
    },
    [fp, tenderLabel, tSafe],
  );

  const renderReceipt = React.useCallback(
    // BT T3 Fashion (posmic D-767): `gift` prints the gift receipt (no prices).
    async (receipt: ReceiptPrintPayload, gift: { title: string; detail: string; note: string } | null = null) => {
      const template = offline.snapshot?.receipt ?? {
        paperWidth: 80 as const,
        logoUrl: null,
        businessName: settings.businessName,
        address: "",
        phone: "",
        email: "",
        branchName: place.branchName,
        branchCode: "",
        header: "",
        footer: "",
        showTaxBreakdown: true,
        showTaxNumbers: false,
        taxNumberLabel: "",
        taxNumber: "",
        showLoyaltyBalance: true,
      };
      // A sale reprinted at another branch's till names its own branch, without this one's code and address.
      const ownBranch = !receipt.branchName || receipt.branchName === template.branchName;
      const forSale = ownBranch ? template : { ...template, branchName: receipt.branchName ?? "", branchCode: "", address: "" };
      return renderReceiptHtml(receipt, { template: forSale, labels: receiptLabels, fp, locale: settings.locale, lookupUrl: null, gift });
    },
    [fp, offline.snapshot?.receipt, place.branchName, receiptLabels, settings.businessName, settings.locale],
  );

  // The receipt default (Invoice templates) rides in the snapshot; without one, or when it can't print, the standard receipt prints.
  const templateReceipt = useTillTemplateReceipt({
    snapshot: offline.snapshot,
    currency: settings.currency,
    printerProfile: place.printerProfile,
    tenderLabel,
    tenderKinds: settings.tenderKinds,
  });

  const printReceipt = React.useCallback(
    async (receipt: ReceiptPrintPayload | null) => {
      if (!receipt) return toast.error(tp("toast.noReceipt"));
      if (await templateReceipt.print(receipt)) return;
      const html = await renderReceipt(receipt);
      const width = offline.snapshot?.receipt.paperWidth ?? 80;
      if (place.printerProfile) {
        const printed = await printHtmlOnRegisterPrinter(html, place.printerProfile, width);
        if (printed) return;
      }
      if (!printHtmlInBrowser(html, `${receiptLabels.receipt} ${receipt.number}`)) toast.error(tp("toast.printPreviewFailed"));
    },
    [offline.snapshot?.receipt.paperWidth, place.printerProfile, receiptLabels.receipt, renderReceipt, templateReceipt, tp],
  );
  // BT T3 Fashion (posmic D-767): the gift receipt: what was bought and the sale's barcode, no prices; always the standard
  // paper (a shop's own template prints its prices).
  const printGiftReceipt = React.useCallback(
    async (receipt: ReceiptPrintPayload | null) => {
      if (!receipt) return toast.error(tp("toast.noReceipt"));
      const html = await renderReceipt(receipt, {
        title: tSafe("pos.giftReceipt.title", "GIFT RECEIPT"),
        detail: tSafe("pos.giftReceipt.detail", "No prices shown"),
        note: tSafe("pos.giftReceipt.note", "To exchange for another size or item, bring this receipt."),
      });
      const width = offline.snapshot?.receipt.paperWidth ?? 80;
      if (place.printerProfile && (await printHtmlOnRegisterPrinter(html, place.printerProfile, width))) return;
      if (!printHtmlInBrowser(html, `${receiptLabels.receipt} ${receipt.number}`)) toast.error(tp("toast.printPreviewFailed"));
    },
    [offline.snapshot?.receipt.paperWidth, place.printerProfile, receiptLabels.receipt, renderReceipt, tSafe, tp],
  );
  React.useEffect(() => {
    printReceiptRef.current = printReceipt;
    return () => {
      printReceiptRef.current = null;
    };
  }, [printReceipt]);

  const viewReceipt = React.useCallback(
    async (receipt: ReceiptPrintPayload | null) => {
      if (!receipt) return toast.error(tp("toast.noReceipt"));
      // Opened before the receipt is built, while the click still counts. No "noopener":
      // with it the browser opens the window but hands back null, so it stayed blank.
      const popup = window.open("", "_blank", "width=420,height=720");
      if (!popup) return toast.error(tp("toast.popupBlocked"));
      popup.opener = null;
      const html = (await templateReceipt.html(receipt)) ?? (await renderReceipt(receipt));
      if (popup.closed) return;
      // The receipt as a page of its own (a Blob URL), not written into the blank window.
      const url = htmlObjectUrl(html);
      popup.location.replace(url);
      whenWindowLoads(popup, url, () => undefined);
    },
    [renderReceipt, templateReceipt, tp],
  );

  // ----------------------------------------------------------------- checkout
  /**
   * Gift Cards R1 (G1): asks the server what became of the pending sale
   * (GET /api/pos/sales/by-request/[key], lib/pos/sale-outcome-check.ts). True
   * when it went through and the till finished it; otherwise the dialog says
   * "not taken" or "cannot tell", and the cart and its key stay as they are.
   */
  const runPendingSaleCheck = React.useCallback(async (): Promise<boolean> => {
    const pending = pendingSaleCheckRef.current;
    if (!pending) return false;
    setSaleCheck({ phase: "checking", giftCardTender: pending.giftCardTender });
    const outcome = await runSaleCheck<SaleDetail>({
      sentAt: pending.sentAt,
      check: async () => {
        let res: Response | null = null;
        try {
          res = await fetch(`/api/pos/sales/by-request/${encodeURIComponent(pending.key)}?${new URLSearchParams({ registerId: pending.registerId }).toString()}`, {
            signal: timeoutSignal(SALE_CHECK_REQUEST_TIMEOUT_MS),
          });
        } catch {
          res = null;
        }
        const json = res ? await res.json().catch(() => null) : null;
        return readSaleCheckResponse<SaleDetail>(res ? res.status : null, json);
      },
    });
    // The cart was cleared, or another check took over, while this one waited.
    if (pendingSaleCheckRef.current !== pending) return false;
    if (outcome.kind === "found") {
      pendingSaleCheckRef.current = null;
      setSaleCheck(null);
      pending.onFound(outcome.sale);
      return true;
    }
    playPOSSound("error");
    if (outcome.kind === "not_taken") pendingSaleCheckRef.current = null;
    setSaleCheck({ phase: outcome.kind, giftCardTender: pending.giftCardTender });
    return false;
  }, []);

  /**
   * Take the sale: the tenders the payment dialog collected, all of the total,
   * or part of it with the rest owed (a deposit at the till, or a credit sale
   * on the customer's account). The server decides the money
   * (lib/sales/create-sale.ts); the check here only stops a sale the server
   * would refuse from being sent, or queued, at all.
   */
  const processPayment = React.useCallback(
    async (tenders: POSTenderDraft[], options: { deposit: boolean; onCredit: boolean }): Promise<boolean> => {
      if (cart.length === 0) return false;
      // W5-T1 (D7): a table's order is paid online only, from its review, with every item sent; the counter's own sales are untouched.
      if (tabOrder) {
        const refusal = offline.isOffline
          ? tSafe("restaurant.till.order.payOffline", "A table's order is paid while the till is online. Reconnect, or sell at the counter.")
          : tabOrder.phase !== "review"
            ? tSafe("restaurant.till.order.reviewFirst", "Review the order to pay it.")
            : // The payment says which bill it charges: without one on screen there is none to take.
              (tabOrder.payBlock ?? billWait ?? (billed ? null : tSafe("restaurant.till.order.bill.failed", "The bill could not be worked out.")));
        if (refusal) {
          playPOSSound("error");
          toast.error(refusal);
          return false;
        }
      }
      if (kioskCheckout) {
        if (offline.isOffline) {
          playPOSSound("error");
          toast.error(tSafe("pos.kioskOrders.onlineOnly", "Kiosk orders can only be settled while this till is online."));
          return false;
        }
        if (kioskCheckout.claimLost) {
          playPOSSound("error");
          toast.error(tSafe("pos.kioskOrders.claimLost", "This kiosk order is no longer claimed by this till. Refresh the queue before taking payment."));
          return false;
        }
        if (options.deposit || options.onCredit) {
          playPOSSound("error");
          toast.error(tSafe("pos.kioskOrders.fullPayment", "Kiosk orders must be paid in full at the counter."));
          return false;
        }
      }
      // docs/QUOTATION_PLAN.md P14: a quotation is sold online only (its prices and status are the server's).
      if (saleQuotation && offline.isOffline) {
        playPOSSound("error");
        toast.error(tq("offline"));
        return false;
      }
      const partial = options.deposit || options.onCredit;
      if (tenders.length === 0 && !options.onCredit) return false;
      if (planNeedsMember) {
        playPOSSound("error");
        toast.error(planNeedsMember);
        return false;
      }
      if (partial && !customer) {
        playPOSSound("error");
        toast.error(tp("pay.customerRequired"));
        return false;
      }
      if (options.onCredit && !settings.canSellOnCredit) {
        playPOSSound("error");
        toast.error(tp("pay.creditNotAllowed"));
        return false;
      }
      if (settings.salespersonMode === "required" && !salesperson) {
        playPOSSound("error");
        toast.error(tSafe("sales.salesperson.required", "Choose the salesperson for this sale"));
        return false;
      }
      if (options.deposit && !settings.allowDeposits) {
        playPOSSound("error");
        toast.error(tp("pay.depositsOff"));
        return false;
      }
      // P12: the server refuses a sale discount with nothing but combos to land on, for a seat without the key.
      if (discount && !saleDiscountHasRoom(cart, canDiscountCombos)) {
        playPOSSound("error");
        toast.error(tp("combo.saleDiscountNotAllowed"));
        return false;
      }
      for (const tender of tenders) {
        const kind = settings.tenderKinds.find((row) => row.kind === tender.kind);
        if (!kind || !settings.enabledTenders.includes(tender.kind)) {
          playPOSSound("error");
          toast.error(tp("pay.kindUnavailable", { kind: tenderLabel(tender.kind) }));
          return false;
        }
        if (offline.isOffline && !kind.offline) {
          playPOSSound("error");
          toast.error(tp("pay.kindNotOffline", { kind: tenderLabel(tender.kind) }));
          return false;
        }
      }
      const rounded = roundedTotal({ exactTotal: total, tenders, kinds: settings.tenderKinds, rounding: settings.cashRounding, currency, allowPartial: partial });
      const paid = quantizeToCurrency(tenders.reduce((sum, tender) => sum + tender.amount, 0), currency);
      const due = Math.max(0, quantizeToCurrency(rounded.total - paid, currency));
      if (!partial && due > 0) {
        playPOSSound("error");
        toast.error(tp("pay.notEnough", { amount: fp(due) }));
        return false;
      }
      if (kioskCheckout && due > 0) {
        playPOSSound("error");
        toast.error(tSafe("pos.kioskOrders.fullPayment", "Kiosk orders must be paid in full at the counter."));
        return false;
      }
      const cashKinds = new Set(settings.tenderKinds.filter((kind) => kind.cash).map((kind) => kind.kind));
      const change = quantizeToCurrency(
        tenders.filter((tender) => cashKinds.has(tender.kind)).reduce((sum, tender) => sum + Math.max(0, (tender.tendered ?? tender.amount) - tender.amount), 0),
        currency,
      );

      setPaymentError(null);
      setIsProcessing(true);
      if (!saleRequestIdRef.current) saleRequestIdRef.current = newClientRequestId();

      // Built once, so the queued copy and the posted copy can never diverge:
      // an offline sale is replayed verbatim.
      const salePayload = {
        clientRequestId: saleRequestIdRef.current,
        registerId,
        ...register.sessionRef,
        customerId: customer && !newCustomer ? customer._id : null,
        ...(newCustomer ? { customer: newCustomer } : {}),
        salespersonId: settings.salespersonMode !== "off" ? (salesperson?.id ?? null) : null,
        ...(allowExpiredRef.current ? { allowExpired: true } : {}),
        lines: saleQuotation ? quotationSaleLines(cart) : saleLinesFromCart(cart),
        ...(saleQuotation ? { quotationId: saleQuotation.id } : {}),
        discount: !coupon && discount ? { type: discount.type, value: discount.value, reason: discount.reason ?? null, note: discount.note ?? null } : null,
        ...(coupon ? { coupon: { code: coupon.code } } : {}),
        taxExempt: taxExempt ?? null,
        tenders: tenders.map((tender) => ({ kind: tender.kind, amount: tender.amount, tendered: tender.tendered, reference: tender.reference, meta: tender.meta })),
        onCredit: options.onCredit || undefined,
        deposit: options.deposit || undefined,
        ...(kioskCheckout ? { kioskOrderId: kioskCheckout.orderId, kioskClaimToken: kioskCheckout.claimToken, kioskCartSessionId: kioskCheckout.cartSessionId } : {}),
        note: orderNote || null,
      };

      const payments = tenders.map((tender) => ({ label: tenderLabel(tender.kind), amount: tender.amount }));
      // A sale a package pays whole (nothing to take) is "Package", never "On account".
      const packageOnly = tenders.length === 0 && cart.length > 0 && cart.every((item) => item.packageUse || item.price === 0) && cart.some((item) => item.packageUse);
      const primaryLabel = tenders.length > 1 ? tp("pay.split") : tenders[0] ? tenderLabel(tenders[0].kind) : packageOnly ? tSafe("pos.complete.package", "Package") : tp("pay.onAccountLabel");
      const dueKind = due > 0 ? (options.onCredit ? ("credit" as const) : ("deposit" as const)) : null;
      const cashTendered = tenders.some((tender) => cashKinds.has(tender.kind));

      const finishSale = (params: { id: string; number: string; detail: SaleDetail | null; receipt: ReceiptPrintPayload; synced: boolean }) => {
        saleRequestIdRef.current = null;
        paidTabRef.current = tabOrder !== null;
        allowExpiredRef.current = false;
        // BT port wave 2: the till's modules hear of the sale (auto parts links the vehicle and asks for the core deposit).
        packagesSpent();
        tillSaleFinished({
          saleId: params.synced ? params.id : null,
          number: params.number,
          synced: params.synced,
          registerId,
          branchId: place.branchId,
          lines: cart.map((item) => ({ productId: item.productId, kind: item.kind, name: item.name, qty: item.quantity })),
        });
        // BT T3 Fashion (posmic D-767): the pieces read by RFID are sold: their tags stop alerting at the gate.
        if (saleEpcsRef.current.size > 0) {
          const epcs = [...saleEpcsRef.current];
          saleEpcsRef.current = new Set();
          setSaleEpcs(new Set());
          if (params.synced) void native(api.POST("/api/v1/rfid/tags/sold", { body: { epcs, saleId: params.id } })).catch(() => toast.error(tSafe("rfid.till.deactivateFailed", "The tags could not be deactivated: deactivate them in Inventory → RFID")));
        }
        playPOSSound("payment");
        // Cash changed hands: the drawer opens for it (Settings → POS and the register).
        if (settings.openCashDrawer && place.drawerKick && cashTendered) void kickCashDrawer(undefined, place.printerProfile);
        setLastReceipt(params.receipt);
        setCompletedDetail(params.detail);
        if (settings.printedReceipts) window.setTimeout(() => void printReceiptRef.current?.(params.receipt), 0);
        setCompletedSale({
          _id: params.id,
          number: params.number,
          total: params.receipt.total,
          itemCount: totalItems,
          change: params.receipt.change,
          due: params.receipt.due ?? 0,
          dueKind: params.receipt.dueKind ?? null,
          synced: params.synced,
          customerEmail: customer?.email,
          customerPhone: customer?.phone,
          receipt: params.receipt,
          cashTendered,
        });
        saleEpoch.bump();
        setCart([]);
        setCustomer(null);
        setSalesperson(null);
        setIsWalkIn(false);
        setOrderNote("");
        setDiscount(null);
        setCoupon(null);
        setTaxExempt(null);
        setLineDiscountItemId(null);
        setLineNoteItemId(null);
        setSaleQuotation(null);
        setKioskCheckout(null);
        if (exchangeCredit && tenders.some((tender) => tender.reference === exchangeCredit.reference)) setExchangeCredit(null);
        setLastPaymentMethod(primaryLabel);
        setShowSaleCompleteModal(true);
        if (registerSessionId || register.session) void refreshRegister();
        setTimeout(() => playPOSSound("orderComplete"), 400);
      };

      /** The server took the sale: by the POST's answer, or by the check after a lost one. */
      const finishAnswered = (detail: SaleDetail) => {
        finishSale({ id: detail.id, number: detail.number, detail, receipt: receiptFor(detail), synced: true });
        toast.success(
          detail.due > 0
            ? tp(detail.dueKind === "credit" ? "pay.creditTaken" : "pay.depositTaken", { number: detail.number, due: fp(detail.due) })
            : `${tp("orderComplete")} ${detail.number}`,
        );
      };

      // Gift Cards R1 (G1): no answer, and the sale cannot wait in the queue. The server may
      // have taken it (and charged the gift card), so the till asks rather than guess.
      const sentAt = Date.now();
      const confirmWithServer = (): Promise<boolean> => {
        pendingSaleCheckRef.current = {
          key: saleRequestIdRef.current as string,
          registerId,
          sentAt,
          giftCardTender: tenders.some((tender) => tender.kind === "gift_card"),
          onFound: finishAnswered,
        };
        return runPendingSaleCheck();
      };

      try {
        // Only the fetch decides "offline". Everything after it — reading the
        // reply, printing, clearing the cart — sits outside that catch, so a
        // throw there can never re-queue a sale the server already committed.
        // Tried even when the till believes it is offline: the fetch is the evidence.
        let res: Response | null = null;
        try {
          // Roles review 10: a discount, a price, credit past the seat's rights or limits: a manager approves this sale.
          // W5-T1: a table's order is the tab's sale (its draft): the tab's own lines at their prices as taken, the version
          // the review read, the bill's total it charges (the server refuses a sale that comes to another sum), the till
          // named (the tab-owner rule). Everything else is the counter's sale, as it was.
          const target: { url: string; body: Record<string, unknown>; headers: Record<string, string> } = tabOrder
            ? {
                url: `/api/restaurant/tabs/${tabOrder.tabId}/pay`,
                body: { ...salePayload, lines: [], version: tabOrder.version, billTotal: billed?.totals.total, ...(tabTip > 0 ? { tip: tabTip } : {}) },
                headers: { [TAB_REGISTER_HEADER]: registerId },
              }
            : { url: "/api/pos/sales", body: salePayload, headers: {} };
          const sendSale = (body: Record<string, unknown>) =>
            fetchWithManagerApproval(
              (approval) =>
                fetch(target.url, { method: "POST", headers: { "Content-Type": "application/json", ...target.headers }, body: JSON.stringify(approval ? { ...body, approval } : body), signal: saleRequestSignal() }),
              { registerId },
            );
          res = await sendSale(target.body);
          // BT port wave 3 (posmic D-791): a held customer's credit (409 `details.creditHold`): a reason lifts it for this
          // sale, the same request again (same `clientRequestId`); a seat without the right is asked for a colleague's PIN.
          for (let tries = 0; res.status === 409 && tries < 3; tries += 1) {
            const hold = creditHoldOf(await res.clone().json().catch(() => null));
            const reason = hold ? await askCreditOverride(hold) : null;
            if (!reason) break;
            res = await sendSale({ ...target.body, creditOverride: { reason } });
          }
        } catch {
          res = null;
        }

        if (res) {
          // Parsed defensively: only a fetch that never reached the server
          // means "offline". A proxy's HTML 502 is a failure at the till, not a
          // queued sale — but the server behind it may have taken the sale, so
          // the till asks (Gift Cards R1).
          const json = await res.json().catch(() => null);
          if (res.status !== 401 && res.status !== 403) reportReachable();
          if (!json) {
            if (res.status >= 500) return await confirmWithServer();
            setPaymentError(tp("orderFailed"));
            playPOSSound("error");
            toast.error(tp("orderFailed"));
            return false;
          }
          if (!json.success) {
            playPOSSound("error");
            // G11: only expired batches are left for an item. Someone allowed to may sell them anyway: confirm, then pay again.
            if (json.code === "EXPIRED_STOCK") {
              // The cart's line (createSale answers with it); a combo's part says which combo and which part.
              const names = ((json.details?.expired ?? []) as Array<{ index: number; combo?: { name: string; part: string } }>)
                .map((row) => (row.combo ? `${row.combo.name}: ${row.combo.part}` : cart[row.index]?.name))
                .filter(Boolean)
                .join(", ");
              if (settings.canSellExpired && window.confirm(tSafe("pos.expired.confirm", "Only expired stock is left for {items}. Sell it anyway?", { items: names }))) {
                allowExpiredRef.current = true;
                toast.info(tSafe("pos.expired.allowed", "Allowed. Take the payment again to complete the sale."));
              } else {
                toast.error(tSafe("pos.expired.refused", "Only expired stock is left for {items}. Write it off, or ask someone allowed to sell it.", { items: names }));
              }
              return false;
            }
            if (tabOrder) {
              // W5-T1 review: a refused payment of a table's order is never tried again as it was. The payment is put away
              // and the order and its bill are read again, so the next try charges what the server now asks; another
              // till's order is offered to be taken over, and items never sent, or a bill that changed under the payment
              // (409 TAB_BILL_STALE: an offer ended, the sale is for another customer), are said in the till's own words.
              setShowTakePaymentDialog(false);
              if (json.code === TAB_OWNED_ELSEWHERE) {
                tabOrder.onOwnedElsewhere(typeof json.details?.ownerRegisterId === "string" ? json.details.ownerRegisterId : null);
              } else {
                toast.error(
                  json.code === TAB_HAS_UNSENT
                    ? tSafe("restaurant.till.order.unsentRefused", "Some items on this order have not gone to the kitchen yet. Send them to the kitchen, then take the payment.")
                    : json.code === TAB_BILL_STALE
                      ? tSafe("restaurant.till.order.bill.stale", "The bill changed before the payment went through. Nothing was charged.")
                      : json.message || tp("orderFailed"),
                );
                billAfterRefusal.current = { charged: total, reading: false };
                void readOrderAgain();
                reloadBill();
              }
              if (register.session) void refreshRegister();
              return false;
            }
            setPaymentError(json.message || tp("orderFailed"));
            toast.error(json.message || tp("orderFailed"));
            // A drawer closed from another screen: show the till the truth.
            if (register.session) void refreshRegister();
            return false;
          }
          finishAnswered(json.data as SaleDetail);
          return true;
        }

        // The request never reached the server, or gave up waiting for it. The
        // customer is at the counter and the money is being handed over now, so
        // the sale is taken and queued rather than refused — `clientRequestId`
        // makes the later replay idempotent, and the provisional number is what
        // goes on their receipt.
        // An online-only tender (a gift card, points, store credit) or a gift card line (minted
        // by the server with the sale, L1) is never queued: the server may still have taken
        // it, so the till asks it (Gift Cards R1) instead of refusing a sale that went through.
        // A sale from a quotation neither (P14: the server refuses one replayed offline).
        if (
          kioskCheckout ||
          // W5-T1 (D7): a table's order is never queued: the server may have taken it, so it is asked.
          tabOrder ||
          tenders.some((tender) => !settings.tenderKinds.find((kind) => kind.kind === tender.kind)?.offline) ||
          cart.some((item) => item.kind === "gift_card") ||
          saleQuotation !== null ||
          // CRM §4.10: a coupon's use is taken only online; the server would refuse its replay.
          coupon
        ) {
          return await confirmWithServer();
        }
        const localReceiptNumber = nextLocalReceiptNumber(registerId);
        const queuedAt = new Date().toISOString();
        const receipt: ReceiptPrintPayload = {
          number: localReceiptNumber,
          soldAt: queuedAt,
          branchName: place.branchName,
          registerName: place.registerName,
          cashierName: settings.cashierName,
          salespersonName: salesperson?.name,
          customerName: customer?.name,
          ...(customer?.taxId ? { customerTaxId: customer.taxId } : {}),
          ...receiptFiguresFromTotals({
            // CRM 2 P37: the warranty runs from today; the server works it out again on the replay.
            // A service's stylist under its line, by the snapshot's names.
            lines: promotedReceiptLines(receiptLinesFromCart(cart, currency, queuedAt.slice(0, 10), { stylists: offline.snapshot?.stylists, label: tSafe("pos.stylist.label", "Stylist") }), promotions),
            totals,
            total: rounded.total,
            rounding: rounded.adjustment,
            taxExemptReason: taxExempt?.reason,
          }),
          payments,
          change,
          due,
          dueKind,
          extraLines: receiptExtraLines(null, fp),
          localReceiptNumber,
        };
        try {
          await offline.queue({
            clientRequestId: saleRequestIdRef.current as string,
            scope: registerId,
            kind: "sale",
            // The server's newest pass for this register (lib/pos/offline-pass.ts): without it the sale is checked as an online one.
            payload: { ...salePayload, localReceiptNumber, soldAt: queuedAt, cashierId: settings.cashierId, offlinePass: readOfflinePassFor(registerId) ?? offline.snapshot?.offlinePass ?? null },
            localReceiptNumber,
            items: cart.map((item) => ({ name: item.variantName ? `${item.name} ${item.variantName}` : item.name, quantity: item.quantity, price: item.price })),
            total: rounded.total,
            status: "pending",
            queuedAt,
            attempts: 0,
            cashierId: settings.cashierId,
          });
        } catch (queueError) {
          // No usable storage (private mode, blocked site data) or a full
          // queue. Refusing is the honest outcome: taking money for a sale that
          // exists nowhere would be worse. The server may still have taken it,
          // though: it is asked before the cashier is told (Gift Cards R1).
          toast.error(queueError instanceof OutboxFullError ? tp("offline.outboxFull") : queueError instanceof OfflineStorageUnavailableError ? tp("offline.noStorage") : tp("orderFailed"));
          return await confirmWithServer();
        }
        finishSale({ id: localReceiptNumber, number: localReceiptNumber, detail: null, receipt, synced: false });
        toast.success(tp("offline.savedOffline", { number: localReceiptNumber }), { description: tp("offline.savedOfflineNote") });
        return true;
      } finally {
        setIsProcessing(false);
      }
    },
    [
      cart,
      coupon,
      canDiscountCombos,
      promotions,
      customer,
      planNeedsMember,
      salesperson,
      tSafe,
      currency,
      discount,
      discountAmount,
      discountedSubtotal,
      exchangeCredit,
      fp,
      lineDiscountTotal,
      kioskCheckout,
      offline,
      orderNote,
      place,
      receiptFor,
      refreshRegister,
      register.session,
      register.sessionRef,
      registerId,
      registerSessionId,
      reportReachable,
      runPendingSaleCheck,
      setCart,
      setCustomer,
      settings,
      tax,
      taxExempt,
      taxMode,
      tenderLabel,
      total,
      totalItems,
      totals.includedTax,
      tp,
      saleQuotation,
      tabOrder,
      billWait,
      billed,
      tabTip,
      newCustomer,
      readOrderAgain,
      reloadBill,
      tq,
      tSafe,
    ],
  );


  /**
   * A held sale carries the prices and stock counts it had when it was parked.
   * Every line is re-read against the live catalogue first and the cashier is
   * told what moved.
   */
  const resumeHeldOrder = React.useCallback(
    async (heldOrder: HeldOrder) => {
      if (cart.length > 0) return toast.error(tp("held.finishFirst"));
      if (resumingHeldId) return;
      if (heldOrder.kiosk) {
        if (offline.isOffline) return toast.error(tSafe("pos.kioskOrders.onlineOnly", "Kiosk orders can only be opened while this till is online."));
        setResumingHeldId(heldOrder.id);
        try {
          const detailResponse = await fetch(`/api/pos/kiosk-orders/${encodeURIComponent(heldOrder.kiosk.orderId)}?${new URLSearchParams({ registerId }).toString()}`);
          const detailJson = await detailResponse.json().catch(() => null) as { success?: boolean; data?: { order?: StaffKioskOrderDetail }; message?: string } | null;
          const order = detailJson?.data?.order;
          if (!detailResponse.ok || !detailJson?.success || !order) throw new Error(detailJson?.message || tSafe("pos.kioskOrders.openFailed", "The kiosk order could not be opened."));
          const session = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().replaceAll("-", "") : `kiosk_${Date.now()}_${Math.random().toString(36).slice(2)}`;
          const claimResponse = await fetch(`/api/pos/kiosk-orders/${encodeURIComponent(order.id)}/claim`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ registerId, cartSessionId: session }) });
          const claimJson = await claimResponse.json().catch(() => null) as { success?: boolean; data?: { claim?: KioskClaim }; message?: string } | null;
          const claim = claimJson?.data?.claim;
          if (!claimResponse.ok || !claimJson?.success || !claim) throw new Error(claimJson?.message || tSafe("pos.kioskOrders.claimFailed", "The kiosk order could not be claimed."));
          if (await openKioskOrder(order, { ...claim, cartSessionId: session })) {
            setHeldOrders(removeHeldOrder(heldOrder.id, holdScope));
            setShowHeldOrdersDialog(false);
          }
        } catch (caught) {
          toast.error(caught instanceof Error ? caught.message : tSafe("pos.kioskOrders.openFailed", "The kiosk order could not be opened."));
        } finally {
          setResumingHeldId(null);
        }
        return;
      }
      // docs/QUOTATION_PLAN.md §4.6: a sale from a quotation is read again from the server, online only.
      const heldQuotation = heldOrder.quotation ?? null;
      if (heldQuotation && offline.isOffline) return toast.error(tq("offline"));
      setResumingHeldId(heldOrder.id);
      try {
        let quotationNow: QuotationForSale | null = null;
        if (heldQuotation) {
          try {
            quotationNow = await fetchQuotationForSale(heldQuotation.id);
            if (quotationNow.quotation.locationId !== place.branchId) quotationNow = null;
          } catch (error) {
            // Converted, cancelled or switched off since: the sale goes on as a plain one.
            if (!(error instanceof QuotationRefusedError)) throw error;
          }
        }
        const ids = Array.from(new Set(heldOrder.cart.map((item) => item.productId)));
        let fresh: POSProduct[];
        if (offline.isOffline) {
          fresh = offline.offlineProducts.filter((product) => ids.includes(String(product._id)));
        } else {
          const res = await fetch(`/api/pos/products?${new URLSearchParams({ registerId, ids: ids.join(",") }).toString()}`);
          const json = await res.json();
          if (!res.ok || !json.success) throw new Error(json.message || "Lookup failed");
          fresh = json.data.products ?? [];
        }
        // Priced for the held sale's customer as their group's prices stand now.
        const { cart: freshCart, adjustments, isEmpty } = revalidateHeldCart(heldOrder.cart, fresh, {
          pricing: customerPricingOf(heldOrder.customer),
          currency,
          pos: { oversellPolicy },
          quotation: quotationNow,
        });
        if (isEmpty) return toast.error(tp("held.nothingAvailable"));
        // The cart as it is now, not as it was when Resume was pressed: a line scanned meanwhile is a sale in progress, and the
        // held sale stays held (it leaves storage only once its lines are on the cart, below).
        if (cartRef.current.length > 0) return toast.error(tp("held.finishFirst"));
        saleRequestIdRef.current = null;
        saleEpoch.bump();
        setCart(freshCart);
        setCustomer(heldOrder.customer);
        setSalesperson(heldOrder.salesperson ?? null);
        setIsWalkIn(heldOrder.isWalkIn);
        setOrderNote(heldOrder.orderNote);
        const nextQuotation = quotationNow ? saleQuotationOf(quotationNow) : null;
        setSaleQuotation(nextQuotation);
        // The quotation's own discount follows it: as it stands now, or gone with it.
        setDiscount(heldQuotation && isQuotedSaleDiscount(heldOrder.discount, heldQuotation) ? (nextQuotation?.discount ?? null) : heldOrder.discount);
        setCoupon(null);
        setHeldOrders(removeHeldOrder(heldOrder.id, holdScope));
        setShowHeldOrdersDialog(false);
        // It lands the same way in every layout: the cart tab below 1024, the lines from their top, the customer on the row, focus on Checkout.
        setMobileTab("cart");
        focusCheckoutAfterResume.current = true;
        // "Held sale H-0012 resumed" (a sale held with no label: "Held sale resumed"), and what moved in the catalogue after it.
        const resumedWords = heldOrder.label ? tSafe("pos.till2.heldResumed", "Held sale {label} resumed", { label: heldOrder.label }) : tSafe("pos.till2.heldResumedPlain", "Held sale resumed");
        if (heldQuotation && !quotationNow) {
          toast.warning(tq("resumedWithoutQuotation", { number: heldQuotation.number }));
        } else if (adjustments.length > 0) {
          toast.warning(`${resumedWords} · ${describeHeldOrderAdjustments(adjustments, (kind, count) => tp(`held.${kind}`, { count }))}`);
        } else {
          toast.success(resumedWords);
        }
      } catch {
        toast.error(tp("held.recheckFailed"));
      } finally {
        setResumingHeldId(null);
      }
    },
    [cart.length, currency, holdScope, offline.isOffline, offline.offlineProducts, openKioskOrder, oversellPolicy, place.branchId, registerId, resumingHeldId, setCart, setCustomer, setMobileTab, tSafe, tp, tq],
  );

  // Once the resumed lines are in the cart: scrolled to the top, and Checkout is where the cursor is.
  React.useEffect(() => {
    if (!focusCheckoutAfterResume.current || cart.length === 0) return;
    focusCheckoutAfterResume.current = false;
    linesTopRef.current?.scrollIntoView?.({ block: "start" });
    checkoutRef.current?.focus();
  }, [cart.length]);

  /** Park the sale on this register and clear the counter; false when storage refused. */
  const holdCurrentSale = React.useCallback(
    (label: string): boolean => {
      try {
        saveHeldOrder({ label, cart, customer, isWalkIn, orderNote, discount, salesperson, quotation: saleQuotation, ...(kioskCheckout ? { kiosk: { orderId: kioskCheckout.orderId, ticket: kioskCheckout.ticket, estimatedTotal: kioskCheckout.estimatedTotal } } : {}) }, holdScope);
      } catch (error) {
        toast.error(error instanceof HeldOrdersFullError ? tp("held.holdFull", { max: error.max }) : tp("held.holdFailed"));
        return false;
      }
      setHeldOrders(getHeldOrders(holdScope));
      toast.success(label ? tp("held.orderHeldLabel", { label }) : tp("held.orderHeld"));
      // The next sale must not reuse this sale's idempotency key.
      saleRequestIdRef.current = null;
      pendingSaleCheckRef.current = null;
      setSaleCheck(null);
      saleEpoch.bump();
      setCart([]);
      setCustomer(null);
      setSalesperson(null);
      setIsWalkIn(false);
      setOrderNote("");
      setDiscount(null);
      // A held sale keeps no coupon: it is applied again, and checked again, when the sale comes back.
      setCoupon(null);
      setTaxExempt(null);
      setLineDiscountItemId(null);
      setLineNoteItemId(null);
      setSaleQuotation(null);
      if (kioskCheckout) releaseKioskClaim(kioskCheckout);
      setKioskCheckout(null);
      setSelectedCategory("");
      return true;
    },
    [cart, customer, discount, holdScope, isWalkIn, kioskCheckout, orderNote, releaseKioskClaim, saleQuotation, salesperson, setCart, setCustomer, tp],
  );
  React.useEffect(() => {
    registerHoldSale?.(holdCurrentSale);
    return () => registerHoldSale?.(null);
  }, [holdCurrentSale, registerHoldSale]);

  // ---------------------------------------------------------------- quotations
  /**
   * docs/QUOTATION_PLAN.md §4.6 (P14): a quotation opened on the till, online only. Its lines come at
   * the quoted prices while they are taken (P1), no more than quoted (P8), with its customer, its
   * salesperson and its discounts; a sale already on the counter is parked first, if the cashier says so.
   */
  const openQuotation = React.useCallback(
    async (id: string) => {
      if (!settings.canOpenQuotations) return toast.error(tq("notAllowed"));
      if (offline.isOffline) return toast.error(tq("offline"));
      if (openingQuotationId) return;
      if (cart.length > 0) {
        if (!window.confirm(tq("holdFirst"))) return;
        if (!holdCurrentSale("")) return;
      }
      setOpeningQuotationId(id);
      try {
        const forSale = await fetchQuotationForSale(id);
        const number = forSale.quotation.number;
        if (forSale.quotation.locationId !== place.branchId) return toast.error(tq("otherBranch", { number }));
        const ids = Array.from(new Set(forSale.lines.map((line) => line.productId)));
        const res = await fetch(`/api/pos/products?${new URLSearchParams({ registerId, ids: ids.join(",") }).toString()}`);
        const json = await res.json();
        if (!res.ok || !json.success) throw new Error(json.message || tq("openFailed"));
        // Its customer, or the walk-in it names (found by phone or email, else made, with the sale).
        const walkIn = quotationWalkIn(forSale);
        const nextCustomer: POSCustomer | null = forSale.customerRecord
          ? toTillCustomer(forSale.customerRecord)
          : walkIn
            ? { _id: `${PENDING_CUSTOMER_PREFIX}${newClientRequestId()}`, name: walkIn.name, ...(walkIn.phone ? { phone: walkIn.phone } : {}), ...(walkIn.email ? { email: walkIn.email } : {}) }
            : null;
        const { cart: quotedCart, adjustments, isEmpty } = revalidateHeldCart(quotationDraftCart(forSale), (json.data?.products ?? []) as POSProduct[], {
          pricing: customerPricingOf(nextCustomer),
          currency,
          pos: { oversellPolicy },
          quotation: forSale,
        });
        if (isEmpty) return toast.error(tq("nothingAvailable", { number }));
        const quotation = saleQuotationOf(forSale);
        saleRequestIdRef.current = null;
        allowExpiredRef.current = false;
        pendingSaleCheckRef.current = null;
        setSaleCheck(null);
        setCustomer(nextCustomer);
        saleEpoch.bump();
        setCart(quotedCart);
        setIsWalkIn(!nextCustomer);
        setSalesperson(
          forSale.salespersonId && settings.salespersonMode !== "off" ? { id: forSale.salespersonId, name: cachedSalespersonName(place.branchId, forSale.salespersonId) } : null,
        );
        setDiscount(quotation.discount);
        setCoupon(null);
        setTaxExempt(forSale.taxExempt);
        setOrderNote("");
        setSaleQuotation(quotation);
        setShowQuotationDialog(false);
        setQuotationScan(null);
        setMobileTab("cart");
        // The quoted prices are the quotation's own: only what stock took off is news.
        const changes = adjustments.filter((entry) => entry.kind !== "price");
        if (changes.length > 0) {
          toast.warning(tq("openedWithChanges", { number, changes: describeHeldOrderAdjustments(changes, (kind, count) => tp(`held.${kind}`, { count })) }));
        } else {
          toast.success(tq("opened", { number }));
        }
      } catch (error) {
        playPOSSound("error");
        toast.error(error instanceof QuotationRefusedError ? error.message : tq("openFailed"));
      } finally {
        setOpeningQuotationId(null);
      }
    },
    [
      cart.length,
      currency,
      holdCurrentSale,
      offline.isOffline,
      openingQuotationId,
      oversellPolicy,
      place.branchId,
      registerId,
      setCart,
      setCustomer,
      setMobileTab,
      settings.canOpenQuotations,
      settings.salespersonMode,
      tp,
      tq,
    ],
  );
  const openQuotationDialog = React.useCallback(() => {
    if (offline.isOffline) return toast.error(tq("offline"));
    setQuotationScan(null);
    setShowQuotationDialog(true);
  }, [offline.isOffline, tq]);
  // A quotation's number scanned at the till opens the dialog on it (the workspace owns the scanner).
  React.useEffect(() => {
    if (!registerQuotationScan) return;
    registerQuotationScan(
      settings.canOpenQuotations
        ? (number: string) => {
            setQuotationScan(number);
            setShowQuotationDialog(true);
          }
        : null,
    );
    return () => registerQuotationScan(null);
  }, [registerQuotationScan, settings.canOpenQuotations]);
  React.useEffect(() => {
    if (!registerKioskScan) return;
    registerKioskScan(
      operator.permissions.includes("pos.kiosk_orders")
        ? (number: string) => {
            setKioskScan(number);
            setShowKioskOrdersDialog(true);
          }
        : null,
    );
    return () => registerKioskScan(null);
  }, [operator.permissions, registerKioskScan]);
  // "Open in POS" from a quotation's page: opened once, after the link is read.
  const openQuotationRef = React.useRef(openQuotation);
  React.useEffect(() => {
    openQuotationRef.current = openQuotation;
  }, [openQuotation]);
  React.useEffect(() => {
    if (!pendingQuotationId) return;
    void openQuotationRef.current(pendingQuotationId);
  }, [pendingQuotationId]);
  // Every quoted line taken off: the sale is no longer made from the quotation, nor its discount on it.
  useApplyOnChange([cart, saleQuotation], () => {
    if (!saleQuotation || cart.some((item) => item.quotation)) return;
    setSaleQuotation(null);
    if (isQuotedSaleDiscount(discount, saleQuotation)) setDiscount(null);
  });

  const isSaleBusy = isProcessing || showTakePaymentDialog || showSaleCompleteModal || saleCheck !== null;
  React.useEffect(() => {
    onSaleBusyChange?.(isSaleBusy);
  }, [isSaleBusy, onSaleBusyChange]);


  // ---------------------------------------------------------------- hotkeys
  // F2 customer, F3 discount, F4 hold/resume, F9 checkout (lib/pos/shortcuts).
  // "/" search, F8 scan, Alt+C calculator and "?" help belong to POSSearchBar.
  // Enter is deliberately unbound: a hardware scanner ends every scan with it.
  React.useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      // The customer row's results popover is open as soon as the row is focused (F2): it does not hold the till's keys; its create form
      // (a form being typed in) does.
      const hasOpenOverlay =
        (showCustomerDialog && customerMode === "create") ||
        Boolean(selectedProduct) ||
        showTakePaymentDialog ||
        showDiscountDialog ||
        showHoldDialog ||
        showSaleCompleteModal ||
        showSalesDialog ||
        showRegisterDialog ||
        showOperatorDialog ||
        showTaxExemptDialog ||
        idleLocked ||
        Boolean(returnSale) ||
        (customerMode === "create" ? document.querySelector('[role="dialog"], [role="alertdialog"]') : document.querySelector('[role="dialog"]:not([data-customer-popover]), [role="alertdialog"]')) !== null;
      // W5-T1 (COUNTER-2 §5): a table's order has no discount or hold here, and a customer row only in a review that can use one;
      // F9 sends its round, or pays it in review.
      if (isPOSShortcut(event, "customer")) {
        event.preventDefault();
        if (!hasOpenOverlay && (!tabOrder || tabCustomerRow)) openCustomerDialog();
      } else if (isPOSShortcut(event, "discount")) {
        event.preventDefault();
        if (!hasOpenOverlay && cart.length > 0 && !tabOrder) openOrderDiscountDialog();
      } else if (isPOSShortcut(event, "hold")) {
        event.preventDefault();
        if (hasOpenOverlay || tabOrder) return;
        if (cart.length > 0) setShowHoldDialog(true);
        else if (heldOrders.length > 0) openHeld();
        else toast.info(tp("held.empty"));
      } else if (isPOSShortcut(event, "checkout")) {
        event.preventDefault();
        if (hasOpenOverlay) return;
        if (tabOrder?.phase === "add") tabOrder.onSend();
        else if (tabOrder?.payBlock) toast.error(tabOrder.payBlock);
        else if (billWait) toast.info(billWait);
        else if (checkoutBlockedReason) toast.error(checkoutBlockedReason);
        else if (planNeedsMember) toast.error(planNeedsMember);
        else if (cart.length > 0 && !isProcessing && !serialsMissing()) {
          setCompletedSale(null);
          setShowTakePaymentDialog(true);
        }
      } else if (isPOSShortcut(event, "removeLast") || isPOSShortcut(event, "moreLast") || isPOSShortcut(event, "lessLast")) {
        // Keys that type or erase act on the sale's last line only where nothing is being typed: outside a field, or in the scan
        // field while it is empty (between scans). Any other field (the customer search, the product search, a note) is typing,
        // empty or not: a phone number starts with "+".
        const target = event.target as HTMLElement | null;
        const emptyScanField = !!target && target.hasAttribute("data-pos-scan-input") && (target as HTMLInputElement).value === "";
        const typing =
          !!target &&
          !emptyScanField &&
          (target.tagName === "TEXTAREA" ||
            target.tagName === "INPUT" ||
            target.tagName === "SELECT" ||
            target.getAttribute("role") === "combobox" ||
            target.isContentEditable);
        const last = cart[cart.length - 1];
        if (hasOpenOverlay || typing || !last) return;
        event.preventDefault();
        if (isPOSShortcut(event, "removeLast")) removeFromCart(last.id);
        else if (isPOSShortcut(event, "moreLast")) updateQuantity(last.id, 1);
        // As the line's own minus: a whole unit never goes below one.
        else if (last.quantity > 1 || last.unit.decimals > 0) updateQuantity(last.id, -1);
      } else if (isPOSShortcut(event, "quantity")) {
        event.preventDefault();
        const last = cart[cart.length - 1];
        if (hasOpenOverlay || !last) return;
        setQtyItemId(last.id);
        setQtyText(String(last.quantity));
      } else if (isPOSShortcut(event, "drawer")) {
        event.preventDefault();
        if (!hasOpenOverlay) setShowRegisterDialog(true);
      } else if (isPOSShortcut(event, "sales")) {
        event.preventDefault();
        if (!hasOpenOverlay) setShowSalesDialog(true);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [
    cart,
    tabOrder,
    tabCustomerRow,
    billWait,
    customerMode,
    heldOrders.length,
    idleLocked,
    isProcessing,
    openCustomerDialog,
    openHeld,
    openOrderDiscountDialog,
    removeFromCart,
    updateQuantity,
    returnSale,
    checkoutBlockedReason,
    planNeedsMember,
    selectedProduct,
    serialsMissing,
    showCustomerDialog,
    showDiscountDialog,
    showHoldDialog,
    showOperatorDialog,
    showRegisterDialog,
    showSaleCompleteModal,
    showSalesDialog,
    showTakePaymentDialog,
    showTaxExemptDialog,
  ]);

  const completeExtra = React.useMemo(() => {
    const slots = listReceiptSlots().filter((slot) => slot.complete);
    if (slots.length === 0) return null;
    return <div className="space-y-1">{slots.map((slot) => <React.Fragment key={slot.name}>{slot.complete!(completedDetail, fp)}</React.Fragment>)}</div>;
  }, [completedDetail, fp]);

  // BT port wave 4: the till's catalogue by id (the spec compare adds a product as a card tap does), and what the installment
  // step in the payment dialog needs to know of the cart and the customer.
  const catalogueById = React.useMemo(() => new Map([...offline.offlineProducts, ...products].map((product) => [product._id, product] as const)), [offline.offlineProducts, products]);
  usePackageCartBridge(customer && !customer._id.startsWith(PENDING_CUSTOMER_PREFIX) ? customer._id : null, cartRaw, offline.isOffline);
  useInstallmentCartBridge(
    customer ? { id: customer._id, name: customer.name } : null,
    cart.map((item) => ({
      id: item.id,
      productId: item.productId,
      name: item.name,
      quantity: item.quantity,
      categoryId: catalogueById.get(item.productId)?.categoryId ?? null,
      ...(catalogueById.get(item.productId)?.installmentEligible === undefined ? {} : { installmentEligible: catalogueById.get(item.productId)?.installmentEligible }),
    })),
    offline.isOffline,
  );

  // What the modules that extend the till (L1, G2) see of it.
  const tillExtensionContext = React.useMemo(
    () => ({
      settings,
      customer,
      isOffline: offline.isOffline,
      fp,
      currency,
      registerId,
      branchId: place.branchId,
      registerSessionId,
      onCustomerChange: setCustomer,
      refreshRegister: () => void refreshRegister(),
      // BT port wave 2: the vehicle search adds a part as a card tap does; a hardware charge's line goes in as built.
      addProductById: (productId: string) => {
        const product = catalogueById.get(productId);
        if (product) handleProductClick(product);
        return Boolean(product);
      },
      productById: (productId: string) => catalogueById.get(productId),
      addLine: (line: POSCartItem) => setCart((prev) => [...prev, line]),
    }),
    [catalogueById, currency, customer, fp, handleProductClick, offline.isOffline, place.branchId, refreshRegister, registerId, registerSessionId, setCart, setCustomer, settings],
  );

  // ============================================================= dialogs
  // Who the sale is for. The customer row (components/pos/till/customer-row.tsx) searches and chooses; "+ New" opens this form as a
  // popover on the row, with no backdrop, so the cart and the products stay in sight (CU3). The write is createNewCustomer.
  // `inPanel`: inside Aisle's customer panel (aisle-customer-panel.tsx), under its Create New tab: no header of its own (Cancel
  // takes it back to the search, as closeCustomerDialog does).
  const customerCreateFormOf = (inPanel: boolean) => (
    <>
      {inPanel ? (
        <p className="shrink-0 px-4 pt-2 text-small text-ink-2">{tp("customer.contactHint")}</p>
      ) : (
      <div className="flex shrink-0 items-center justify-between border-b p-4">
        <div className="flex items-center gap-3">
          <IconTile icon={<UserPlus />} />
          <div>
            <h3 className="text-title-3">{tp("customer.createNew")}</h3>
            <p className="text-small text-ink-2">{tp("customer.contactHint")}</p>
          </div>
        </div>
        <Button variant="ghost" size="icon" className="rounded-full" onClick={closeCustomerDialog} aria-label={t("common.close")}>
          <X className="size-4" />
        </Button>
      </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="space-y-4 p-4">
          <div className="space-y-2">
            <Label required className="flex items-center gap-1.5 text-sm font-medium">
              {tp("customer.customerName")}
            </Label>
            <Input placeholder={tp("customer.namePlaceholder")} value={newCustomerName} onChange={(event) => setNewCustomerName(event.target.value)} className="h-11 rounded-xl" autoFocus />
          </div>
          <div className="space-y-2">
            <Label className="text-sm font-medium">{tp("customer.phone")}</Label>
            <div className="relative">
              <Phone className="absolute start-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input type="tel" placeholder={tp("customer.phonePlaceholder")} value={newCustomerPhone} onChange={(event) => setNewCustomerPhone(event.target.value)} className="h-11 rounded-xl ps-10" />
            </div>
          </div>
          <div className="space-y-2">
            <Label className="text-sm font-medium">{tp("customer.emailAddress")}</Label>
            <div className="relative">
              <Mail className="absolute start-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input type="email" placeholder={tp("customer.emailPlaceholder")} value={newCustomerEmail} onChange={(event) => setNewCustomerEmail(event.target.value)} className="h-11 rounded-xl ps-10" />
            </div>
          </div>
          {newCustomerPhone.trim() || newCustomerEmail.trim() ? (
            <div className="space-y-2 rounded-xl border p-3" data-testid="pos-customer-consent">
              {newCustomerPhone.trim() ? (
                <div className="flex items-center gap-2">
                  <Checkbox id="pos-customer-sms-consent" checked={newCustomerSmsConsent} onCheckedChange={setNewCustomerSmsConsent} />
                  <Label htmlFor="pos-customer-sms-consent" className="text-sm font-normal">
                    {tp("customer.consentSms")}
                  </Label>
                </div>
              ) : null}
              {newCustomerEmail.trim() ? (
                <div className="flex items-center gap-2">
                  <Checkbox id="pos-customer-email-consent" checked={newCustomerEmailConsent} onCheckedChange={setNewCustomerEmailConsent} />
                  <Label htmlFor="pos-customer-email-consent" className="text-sm font-normal">
                    {tp("customer.consentEmail")}
                  </Label>
                </div>
              ) : null}
              <p className="text-caption text-ink-2">{tp("customer.consentHint")}</p>
            </div>
          ) : null}
        </div>
      </div>
      <div className="flex shrink-0 items-center justify-end gap-2 border-t p-4">
        <Button variant="outline" onClick={closeCustomerDialog} className="rounded-xl">
          {t("common.cancel")}
        </Button>
        <Button variant="strong" onClick={() => void createNewCustomer()} disabled={isCreatingCustomer || !newCustomerName.trim() || (!newCustomerEmail.trim() && !newCustomerPhone.trim())} className="rounded-xl">
          {isCreatingCustomer ? <Loader2 className="me-2 size-4 animate-spin" /> : <UserPlus className="me-2 size-4" />}
          {tp("customer.save")}
        </Button>
      </div>
    </>
  );
  const customerCreateForm = customerCreateFormOf(false);

  // BT port wave 1 (fashion, posmic BT T1 D-760): a fashion shop picks a style's size and colour from one grid (else the list).
  const sizeGrid = selectedProduct && settings.fashionSizing ? sizeMatrixOf(selectedProduct.options, selectedProduct.variants) : null;

  const variantModal = selectedProduct && (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4 animate-in fade-in duration-200"
      onClick={(event) => {
        if (event.target === event.currentTarget) setSelectedProduct(null);
      }}
    >
      <div role="dialog" aria-modal="true" aria-label={selectedProduct.name} className="flex max-h-[80vh] w-full max-w-lg flex-col rounded-2xl border bg-background shadow-2xl animate-in zoom-in-95 slide-in-from-bottom-2 duration-300">
        <div className="flex items-center justify-between border-b p-5">
          <div className="flex items-center gap-3">
            {selectedProduct.images?.[0] ? (
              <div className="h-12 w-12 overflow-hidden rounded-xl bg-muted ring-1 ring-border/50">
                <AppImage src={selectedProduct.images[0]} alt={selectedProduct.name} width={48} height={48} className="h-full w-full object-cover" />
              </div>
            ) : null}
            <div>
              <h3 className="font-semibold">{selectedProduct.name}</h3>
              <p className="text-sm text-muted-foreground">{tp("selectVariant")}</p>
            </div>
          </div>
          <Button variant="ghost" size="icon" className="rounded-full" onClick={() => setSelectedProduct(null)} aria-label={t("common.close")}>
            <X className="h-4 w-4" />
          </Button>
        </div>
        {/* Scrolls on the flex item itself: a percentage-height viewport cannot resolve under a max-h cap. */}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">
          {sizeGrid ? (
            <SizeColourGrid
              extra={!offline.isOffline ? <TillSizeChartButton productId={selectedProduct._id} /> : null}
              matrix={sizeGrid}
              decimals={selectedProduct.unit.decimals}
              sellable={(variant) => getPurchasableQuantity(withTillOversellPolicy({ oversellPolicy }, selectedProduct), variant.stock) > 0}
              formatPrice={fp}
              onPick={(variant) => {
                addToCart(selectedProduct, variant);
                setSelectedProduct(null);
              }}
            />
          ) : (
          <div className="grid grid-cols-1 gap-2">
            {selectedProduct.variants.map((variant) => {
              const variantSellable = getPurchasableQuantity(withTillOversellPolicy({ oversellPolicy }, selectedProduct), variant.stock) > 0;
              return (
                <button
                  key={variant._id}
                  type="button"
                  onClick={() => {
                    addToCart(selectedProduct, variant);
                    setSelectedProduct(null);
                  }}
                  disabled={!variantSellable}
                  className={cn(
                    "flex w-full items-center gap-3 rounded-xl border p-3.5 text-left transition-all",
                    variantSellable ? "cursor-pointer hover:border-primary/50 hover:bg-primary/5 hover:shadow-sm active:scale-[0.99]" : "cursor-not-allowed opacity-40",
                  )}
                >
                  {variant.image ? (
                    <div className="h-11 w-11 shrink-0 overflow-hidden rounded-lg ring-1 ring-border/50">
                      <AppImage src={variant.image} alt={variant.name} width={44} height={44} className="h-full w-full object-cover" />
                    </div>
                  ) : null}
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium">{variant.name}</div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                      <Hash className="h-3 w-3" />
                      {variant.sku}
                      <span className="text-border">|</span>
                      {variant.stock > 0 ? (
                        <span className="text-green-600 dark:text-green-400">
                          {formatQty(variant.stock, selectedProduct.unit.decimals)} {tp("inStock")}
                        </span>
                      ) : variantSellable ? (
                        <span className="text-green-600 dark:text-green-400">{tp("inStock")}</span>
                      ) : (
                        <span className="text-destructive">{tp("outOfStock")}</span>
                      )}
                    </div>
                    {variant.stock <= 0 ? <POSStockElsewhereLine elsewhere={variant.elsewhere} decimals={selectedProduct.unit.decimals} max={3} className="mt-0.5 flex" /> : null}
                  </div>
                  <div className="text-sm font-bold tabular-nums">{fp(variant.price)}</div>
                </button>
              );
            })}
          </div>
          )}
        </div>
        {!offline.isOffline && canRequestFromElsewhere(selectedProduct) ? (
          <div className="flex justify-end border-t p-4">
            <Button
              variant="outline"
              className="rounded-xl"
              onClick={() => {
                setRequestProduct(selectedProduct);
                setSelectedProduct(null);
              }}
            >
              {tSafe("pos.stockElsewhere.askAnother", "Ask another branch")}
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );

  /** A line's own price (`pos.price_override`) or a typed quantity, in one small dialog. */
  const lineEditDialog = (priceItem || qtyItem) && (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4 animate-in fade-in duration-200"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          setPriceItemId(null);
          setQtyItemId(null);
        }
      }}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-label={priceItem ? tp("price.title") : tp("qty.title")}
        className="w-full max-w-sm space-y-4 rounded-2xl border bg-background p-5 shadow-2xl animate-in zoom-in-95 duration-200"
        onSubmit={(event) => {
          event.preventDefault();
          if (priceItem) {
            const value = Number(priceText);
            if (!Number.isFinite(value) || value < 0) return toast.error(tp("price.invalid"));
            applyPriceOverride(priceItem.id, value);
            setPriceItemId(null);
          } else if (qtyItem) {
            const value = Number(qtyText);
            if (!Number.isFinite(value) || value <= 0) return toast.error(tp("qty.invalid"));
            setQuantity(qtyItem.id, value);
            setQtyItemId(null);
          }
        }}
      >
        <div>
          <h3 className="font-semibold">{priceItem ? tp("price.title") : tp("qty.title")}</h3>
          <p className="truncate text-sm text-muted-foreground">{(priceItem ?? qtyItem)?.name}</p>
        </div>
        {priceItem ? (
          <div className="space-y-2">
            <Label>{tp("price.label", { list: fp(priceItem.listPrice) })}</Label>
            <Input type="number" inputMode="decimal" step="any" min={0} value={priceText} onChange={(event) => setPriceText(event.target.value)} className="h-11 rounded-xl text-lg tabular-nums" autoFocus />
            {priceItem.price !== priceItem.listPrice ? (
              <Button type="button" variant="link" size="sm" className="px-0" onClick={() => {
                  applyPriceOverride(priceItem.id, null);
                  setPriceItemId(null);
                }}>
                {tp("price.reset")}
              </Button>
            ) : null}
          </div>
        ) : qtyItem ? (
          <div className="space-y-2">
            <Label>{tp("qty.label", { unit: qtyItem.unit.name })}</Label>
            <Input type="number" inputMode="decimal" step={qtyItem.unit.decimals > 0 ? 1 / 10 ** qtyItem.unit.decimals : 1} min={0} value={qtyText} onChange={(event) => setQtyText(event.target.value)} className="h-11 rounded-xl text-lg tabular-nums" autoFocus />
          </div>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            className="rounded-xl"
            onClick={() => {
              setPriceItemId(null);
              setQtyItemId(null);
            }}
          >
            {t("common.cancel")}
          </Button>
          <Button variant="strong" type="submit" className="rounded-xl">
            {t("common.apply")}
          </Button>
        </div>
      </form>
    </div>
  );

  // What the products panel shows when it has no rows, in either layout.
  const productsEmpty = showingFavourites ? (
    <div className="flex min-h-64 flex-col items-center justify-center gap-2 px-8 py-12 text-center text-muted-foreground">
      <Star className="h-8 w-8 opacity-40" />
      <p className="font-medium text-foreground/70">{tp("quickKeys.empty")}</p>
      <p className="max-w-sm text-sm">{quickKeys.canEdit ? tp("quickKeys.emptyManager") : tp("quickKeys.emptyCashier")}</p>
    </div>
  ) : isLoading ? (
    <POSProductGridSkeleton />
  ) : (
    <div className="flex min-h-64 flex-col items-center justify-center gap-3 px-8 py-12 text-center text-muted-foreground">
      <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-muted/50">
        <Package className="h-8 w-8 opacity-40" />
      </div>
      {!searchQuery && !selectedCategory ? (
        <>
          <p className="font-semibold text-foreground/80">{tp("noStockAt", { name: place.branchName })}</p>
          <p className="max-w-md text-sm leading-relaxed">{tp("noStockAtHint")}</p>
        </>
      ) : (
        <>
          <p className="font-medium text-foreground/70">{tp("noProducts")}</p>
          <p className="text-sm">{tp("noProductsHint")}</p>
        </>
      )}
    </div>
  );

  // One cart line's parts, shared by the cart's own column and Aisle's wide rows.
  const cartLineFigures = (item: POSCartItem) => {
    const offer = promotionLines.get(item.id);
    const lineAmount = offer ? Math.max(0, quantizeToCurrency(lineGrossAmount(item, currency) - offer.amount, currency)) : lineNetAmount(item, currency);
    const overridden = item.price !== item.listPrice;
    // The shelf price, struck through, on a line the customer's group prices.
    // rst-t1: a line's options are in its list price, never in its shelf price (the base a group price starts from).
    const shelf = item.shelfPrice !== undefined && item.modifiers?.length ? modifiedUnitPrice(item.shelfPrice, item.modifiers.map((modifier) => modifier.priceDelta), currency) : item.shelfPrice;
    const groupPriced = !overridden && shelf !== undefined && shelf !== item.listPrice;
    return { lineAmount, overridden, groupPriced };
  };

  // The category's icon, for the tile a product with no picture shows (a card asks by its product's category).
  const categoryIcon = React.useMemo(() => new Map(categories.map((category) => [category._id, category.icon ?? null] as const)), [categories]);

  /**
   * One cart line as the shared row (components/pos/till/cart-line-row.tsx, COUNTER-2 §4.1): the picture, the name, the amount,
   * one quiet caption (variant, options, "2 × ৳450", the discount, the note) and the quantity pill. Its price, discount, note
   * and remove are in the line's menu, each behind the permission it always had. `wide` is Aisle's centre.
   */
  const cartLineRow = (item: POSCartItem, wide = false) => {
    const { lineAmount, overridden, groupPriced } = cartLineFigures(item);
    const quoted = offerQuote?.lines?.[cart.indexOf(item)];
    const priced = quoted && (quoted.unitPrice !== item.price || quoted.priceListName) ? quoted : null;
    // P7: a combo sells at its own price; D3/P12: more off it only with `pos.combo_discount`.
    const offers = cartLineOffers(item, { canOverridePrice: settings.canOverridePrice, canDiscountCombos });
    const promotion = promotionLines.get(item.id);
    const caption: CartCaptionPart[] = [];
    if (item.variantName) caption.push({ key: "variant", text: item.variantName });
    // rst-t1: a restaurant line's options ("Hot, Extra egg").
    if (item.modifiers?.length) caption.push({ key: "modifiers", text: item.modifiers.map((modifier) => modifier.name).join(", ") });
    if (item.combo) {
      caption.push({ key: "combo", text: tp("combo.badge") });
      // What one holds (docs/COMBO_PLAN.md §4.5).
      caption.push({ key: "parts", text: comboPartsLine(item.combo.items) });
    }
    if (item.quotation) caption.push({ key: "quotation", text: item.quotation.locked ? tq("lineQuoted") : tq("lineFromQuotation") });
    const pack = productSize(item);
    if (pack) caption.push({ key: "size", text: pack });
    if (item.quantity !== 1 || priced) caption.push({ key: "each", text: `${formatQty(item.quantity, item.unit.decimals)} × ${fp(priced?.unitPrice ?? item.price)}` });
    if (priced?.priceListName) caption.push({ key: "priceList", text: priced.priceListName });
    if (overridden) caption.push({ key: "price", text: tSafe("pos.till2.priceChanged", "Price changed") });
    else if (groupPriced) caption.push({ key: "group", text: tSafe("pos.till2.groupPrice", "Group price") });
    if (item.lineDiscount) caption.push({ key: "discount", tone: "success", text: item.lineDiscount.type === "percent" ? `−${item.lineDiscount.value}%` : `−${fp(item.lineDiscount.value)}` });
    if (promotion) caption.push({ key: "promotion", tone: "success", text: tSafe("pos.promotion.lineOff", "{label} −{amount}", { label: promotion.label, amount: fp(promotion.amount) }) });
    if (item.lineNote) caption.push({ key: "note", text: `“${item.lineNote}”` });
    const menu: CardMenuItem[] = [];
    if (offers.priceOverride && !item.quotation?.locked) menu.push({ id: "price", label: tp("price.title"), icon: <PencilLine aria-hidden />, onSelect: () => openPriceDialog(item) });
    if (offers.lineDiscount) menu.push({ id: "discount", label: tp("lineDiscount.title"), icon: <Tag aria-hidden />, onSelect: () => openLineDiscountDialog(item.id) });
    // BT port wave 1 (grocery weights): weigh the line with its container.
    if (settings.weighingTare && !item.combo && item.kind !== "gift_card") menu.push({ id: "weigh", label: tp("weights.title"), icon: <Scale aria-hidden />, onSelect: () => setWeighItemId(item.id) });
    if (catalogueById.get(item.productId)?.modifierGroups?.length && !item.combo) menu.push({ id: "options", label: tp("modifiers.change"), icon: <SlidersHorizontal aria-hidden />, onSelect: () => setOptionsItemId(item.id) });
    menu.push({ id: "note", label: tp("lineNote.title"), icon: <MessageSquare aria-hidden />, onSelect: () => setLineNoteItemId(item.id) });
    menu.push({ id: "remove", label: t("common.remove"), icon: <Trash2 aria-hidden />, tone: "danger", onSelect: () => removeFromCart(item.id) });
    return (
      <CartLineRow
        key={item.id}
        id={item.id}
        name={item.name}
        sku={item.sku}
        amount={fp(priced?.amount ?? lineAmount)}
        image={item.image}
        caption={caption}
        extras={
          <>
            <POSLineSerials item={item} onEdit={() => setSerialItemId(item.id)} />
            {/* BT port wave 1 (pharmacy): the medicine's marks; wave 6: a package that covers the line. */}
            <MedicineBadges medicine={catalogueById.get(item.productId)?.medicine} className="mt-1" />
            {!item.combo && item.kind !== "gift_card" ? (
              <PackageLineUse line={{ id: item.id, productId: item.productId, variantId: item.variantId ?? null, name: item.name, quantity: item.quantity }} price={fp((cartRaw.find((raw) => raw.id === item.id)?.price ?? item.price) * item.quantity)} />
            ) : null}
            {/* Who did a service (a salon's stylist), while the snapshot names bookable staff. */}
            <CartLineStylistPicker
              item={item}
              stylists={offline.snapshot?.stylists}
              disabled={Boolean(saleQuotation)}
              onChange={(employeeId) => setCart((prev) => prev.map((line) => (line.id === item.id ? { ...line, employeeId } : line)))}
            />
            {/* Posmic CG-37 (D-490): the unit it is sold in, for an item sold in packs. */}
            {item.packing && !item.combo ? (
              <CartLinePackPicker
                item={item}
                disabled={Boolean(saleQuotation)}
                onChange={(packId) =>
                  setCart((prev) => cartWithLinePack(prev, item.id, item.packing!.choices.find((choice) => choice.id === packId) ?? null, customerPricingOf(customer), currency))
                }
              />
            ) : null}
          </>
        }
        qtyText={formatQty(item.quantity, item.unit.decimals)}
        atOne={item.quantity <= 1}
        onMinus={() => (item.quantity <= 1 ? removeFromCart(item.id) : updateQuantity(item.id, -1))}
        onPlus={() => updateQuantity(item.id, 1)}
        onQty={() => {
          setQtyItemId(item.id);
          setQtyText(String(item.quantity));
        }}
        onRemove={() => removeFromCart(item.id)}
        stepperLabels={{ less: tp("qty.less"), more: tp("qty.more"), remove: tSafe("pos.till2.removeNamed", "Remove {name}", { name: item.name }), quantity: tp("qty.title") }}
        menu={menu}
        menuLabel={item.name}
        wide={wide}
        fresh={freshLineId === item.id}
      />
    );
  };

  // The drawer and the sales found again: in the toolbar, beside the register badge, on a wide
  // screen (the workspace's slot); over the cart on a small one, where the toolbar hides with it.
  const registerActions = (where: "cart" | "toolbar") => {
    const chip =
      where === "toolbar"
        ? "inline-flex h-11 shrink-0 items-center gap-1.5 rounded-xl border px-3 text-xs font-medium xl:h-10"
        : cn("h-11 rounded-full px-3.5 text-sm", toolbarSlot && "lg:hidden");
    // The toolbar's 40 px chips keep their small icons; the cart menu's 44 px rows take 16 px ones.
    const icon = where === "toolbar" ? "h-3.5 w-3.5" : "h-4 w-4";
    return (
      <>
        <Button
          variant="outline"
          size="sm"
          onClick={() => setShowRegisterDialog(true)}
          aria-label={register.session ? tp("register.openChip") : tp("register.closedChip")}
          className={cn(chip, register.session ? "border-emerald-500/40 text-emerald-700 dark:text-emerald-400" : "border-border/60 text-muted-foreground")}
          title={register.session ? register.session.number || tp("register.openedOffline") : tp("register.closedChip")}
        >
          <Vault className={icon} />
          <span>{register.session ? tp("register.openChip") : tp("register.closedChip")}</span>
        </Button>
        {settings.rfid === true ? (
          <Button variant="outline" size="sm" onClick={() => setRfidOpen(true)} disabled={offline.isOffline} className={cn(chip, "border-border/60 text-muted-foreground")} title={tSafe("rfid.till.title", "Read RFID tags")} data-till-rfid="">
            <Nfc className={icon} />
            {saleEpcs.size > 0 ? `${tSafe("rfid.till.open", "RFID")} · ${saleEpcs.size}` : tSafe("rfid.till.open", "RFID")}
          </Button>
        ) : null}
        <Button variant="outline" size="sm" onClick={() => setShowSalesDialog(true)} className={cn(chip, "border-border/60 text-muted-foreground")} title={tp("sales.title")}>
          <Receipt className={icon} />
          {tp("sales.title")}
        </Button>
        {/* W5-T1 review: a kiosk order and a quotation are sales of the counter's own: neither is opened into a table's order. */}
        {operator.permissions.includes("pos.kiosk_orders") && pageSettings.kioskOn !== false && !tabOrder ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => setShowKioskOrdersDialog(true)}
            disabled={offline.isOffline}
            className={cn(chip, "border-border/60 text-muted-foreground", offline.isOffline && "opacity-60")}
            title={offline.isOffline ? tSafe("pos.kioskOrders.onlineOnly", "Kiosk orders can only be opened while this till is online.") : tSafe("pos.kioskOrders.title", "Kiosk orders")}
            data-testid="pos-open-kiosk-orders"
          >
            <Ticket className={icon} />
            <span>{tSafe("pos.kioskOrders.title", "Kiosk orders")}</span>
            {kioskPendingCount > 0 ? <span data-testid="pos-kiosk-order-count" className="ms-1 inline-flex min-w-4 items-center justify-center rounded-full bg-primary px-1 text-caption leading-4 text-primary-foreground">{kioskPendingCount}</span> : null}
          </Button>
        ) : null}
        {/* docs/QUOTATION_PLAN.md §4.6: a quotation made into this sale; offline it says why not. */}
        {settings.canOpenQuotations && !tabOrder ? (
          <Button
            variant="outline"
            size="sm"
            onClick={openQuotationDialog}
            aria-disabled={offline.isOffline || undefined}
            className={cn(chip, "border-border/60 text-muted-foreground", offline.isOffline && "opacity-60")}
            title={offline.isOffline ? tq("offline") : tq("openHint")}
            data-testid="pos-open-quotation"
          >
            <FileText className={icon} />
            <span>{tq("open")}</span>
          </Button>
        ) : null}
        {/* A second screen beside the till: only the toolbar, which a wide screen shows. */}
        {where === "toolbar" ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              if (!customerDisplay.open()) toast.error(tp("customerDisplay.popupBlocked"));
            }}
            className={cn(chip, "border-border/60 px-2.5 text-muted-foreground")}
            aria-label={tp("customerDisplay.open")}
            title={tp("customerDisplay.openHint")}
          >
            <Monitor className={icon} />
          </Button>
        ) : null}
      </>
    );
  };

  // A product as a card and as a row (COUNTER-2 §4.4, §4.5): every callback is a function the terminal keeps the same, so a card is
  // drawn again only when its own figures change (TILL speed). The Favourites star shows only with favourites; the hold and the menu
  // offer Favourite either way.
  // In a table's review the cards' Remove and One fewer take the product's last line off the order (removeProductFromSale): offered only
  // while a line of it can come off and nothing else is writing to the order, and said as the order's own ("Remove from order").
  const reviewRemoveLabel = tSafe("restaurant.till.order.remove.fromOrder", "Remove from order");
  const productProps = (product: POSProduct) => ({
    product,
    ...tileState(product),
    ...(tabOrder?.phase === "review"
      ? { pending: removableRowOf(cart, tabOrder.removable, product._id) === null || tabOrder.sending || offline.isOffline, removeLabel: reviewRemoveLabel }
      : {}),
    favourite: quickKeys.isFavourite(String(product._id)),
    canEditFavourites: quickKeys.canEdit,
    favouritesOffline: offline.isOffline,
    favouriteSaving: quickKeys.saving,
    onPick: handleProductClick,
    onStepDown: stepProductDown,
    onRemoveFromSale: removeProductFromSale,
    onRequest: offline.isOffline ? undefined : setRequestProduct,
    onAlternatives: offline.isOffline || !settings.medicines ? undefined : setAlternativesProduct,
    onDetails: offline.isOffline || !settings.devices ? undefined : setDetailsProduct,
    onToggleFavourite: toggleFavourite,
    formatQty,
    fp,
    icon: product.categoryId ? (categoryIcon.get(product.categoryId) ?? null) : null,
    // BT port wave 1 (pharmacy): the medicine's marks on the card; posmic D-757: its generic and strength line after them.
    ...(product.medicine
      ? {
          marks: (
            <>
              <MedicineBadges medicine={product.medicine} className="flex-nowrap" />
              {product.medicine.label ? (
                <span className="min-w-0 truncate text-caption text-ink-2" title={product.medicine.label} data-medicine-line="">
                  {product.medicine.label}
                </span>
              ) : null}
            </>
          ),
        }
      : {}),
  });
  const productCard = (product: POSProduct) => <ProductCard key={product._id} {...productProps(product)} />;
  /** `counter`: the Counter's list, with the code column and names that keep two lines. */
  const productRow = (product: POSProduct, counter = false) => <ProductRow key={product._id} {...productProps(product)} showCode={counter && showCodes} nameLines={counter ? 2 : 1} />;
  const favouritesChip = showFavouritesPill ? { value: FAVOURITES, label: tp("quickKeys.tab") } : undefined;

  // The stock filter at the end of the categories (or of Counter's list header) on a wide
  // screen; a small one keeps it in the toolbar's Filters sheet.
  const stockFilter = isWide ? (
    <POSStockSelect
      value={stockStatus}
      onChange={setStockStatus}
      className="h-12 w-auto min-w-40 shrink-0 rounded-full border border-border bg-card text-base shadow-e1 transition-colors hover:bg-muted @max-[700px]:size-12 @max-[700px]:min-w-0 @max-[700px]:justify-center @max-[700px]:px-0"
    />
  ) : null;
  // The grid's strip ends with its cards in a row, left of the stock filter (wide screens: a narrow one fits what it can).
  const gridStripTrailing = isWide ? (
    <div className="flex items-center gap-2">
      <PerRowSelect value={productView} shown={gridColumnsShown} onChange={chooseProductView} />
      {stockFilter}
    </div>
  ) : null;
  // Aisle's strip ends with its three ways to show the lines (bare icons, the one in use darker), then the stock filter.
  const aisleLinesViews: readonly { id: AisleLinesView; icon: typeof List; label: string }[] = [
    { id: "list", icon: List, label: tp("aisle.linesAsList") },
    { id: "cards", icon: LayoutGrid, label: tp("aisle.linesAsCards") },
    { id: "compact", icon: Rows3, label: tp("aisle.linesCompact") },
  ];
  const aisleStripTrailing = (
    <div className="flex items-center gap-2">
      <PerRowSelect value={pickerView} shown={pickerColumnsShown} onChange={chooseProductView} maxPerRow={6} />
      <div role="radiogroup" aria-label={tp("aisle.linesView")} className={cn(TABS_LIST_CLASS, "h-12 shrink-0")}>
        {aisleLinesViews.map(({ id, icon: Icon, label }) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={aisleLinesView === id}
            data-state={aisleLinesView === id ? "active" : "inactive"}
            onClick={() => chooseAisleLinesView(id)}
            aria-label={label}
            title={label}
            className={cn(TABS_TRIGGER_CLASS, "w-12 flex-none px-0")}
          >
            <Icon filled={aisleLinesView === id} />
          </button>
        ))}
      </div>
      {stockFilter}
    </div>
  );

  // The rail, in every layout on a wide screen: a category picked there drops Aisle's products
  // down, and filters the grid (Beam, Lane) or the list (Counter) as the strip does.
  const tillRail = isWide ? (
    <POSTillRail
      categories={categories}
      categoryCounts={categoryCounts}
      selectedCategory={selectedCategory}
      onSelect={aisleView ? pickAisleCategory : setSelectedCategory}
      fixed={counterView}
      favourites={showFavouritesPill ? { value: FAVOURITES, label: tp("quickKeys.tab"), count: quickKeys.products.length } : undefined}
    />
  ) : null;

  // docs/QUOTATION_PLAN.md §4.6: which quotation the sale is made from, at which prices, and what moved since (P4).
  const quotationBanner = saleQuotation ? (
    <div className="rounded-xl border border-sky-500/30 bg-sky-50 px-3 py-2 text-xs dark:bg-sky-950/30" data-testid="pos-quotation-banner">
      <p className="flex min-w-0 items-center gap-1.5 font-semibold text-sky-800 dark:text-sky-300">
        <FileText className="h-3.5 w-3.5 shrink-0" />
        <span className="shrink-0">
          {saleQuotation.revision > 1 ? tq("bannerRevision", { number: saleQuotation.number, revision: saleQuotation.revision }) : tq("banner", { number: saleQuotation.number })}
        </span>
        <span className="truncate font-normal text-muted-foreground">· {saleQuotation.customerName}</span>
      </p>
      <p className="mt-0.5 text-muted-foreground">{saleQuotation.pricing === "quoted" ? tq("pricesQuoted") : tq("pricesToday")}</p>
      {saleQuotation.warnings.map((warning) => (
        <p key={warning} className="mt-0.5 text-amber-700 dark:text-amber-400">
          {/* i18n-prefix: quotations.convert.warnings. */}
          {t(`quotations.convert.warnings.${warning}`, {
            date: formatQuotationDay(saleQuotation.validUntil, settings.locale),
            quoted: fp(saleQuotation.quotedTotal),
            today: fp(saleQuotation.todayTotal),
          })}
        </p>
      ))}
    </div>
  ) : null;

  // The customer row: one 48 px combobox; Walk-in is where it rests (COUNTER-2 §4.2). At the top of the cart's column, or in Aisle at
  // the top of the centre sale, which is where that layout keeps the sale.
  const customerRow = (
    <>
      <CustomerRow
        customer={customer}
        query={customerSearch}
        onQueryChange={setCustomerSearch}
        open={showCustomerDialog}
        onOpenChange={(next) => (next ? openCustomerSearch() : closeCustomerDialog())}
        mode={customerMode === "create" ? "create" : "search"}
        onSelect={selectCustomer}
        onWalkIn={setWalkInCustomer}
        onCreate={openCustomerCreate}
        onClear={() => setCustomer(null)}
        createForm={customerCreateForm}
        fp={fp}
        isOffline={offline.isOffline}
        offlineCustomers={offline.snapshot?.customers}
        reportReachable={reportReachable}
        reportUnreachable={reportUnreachable}
        taxExempt={customerExempt}
        exemptionEndedNote={customerExemptionEnded ? tSafe("pos.tax.exemptionEnded", "Tax exemption ended {date}", { date: customer?.taxExemptUntil ?? "" }) : null}
        focusRef={customerFocusRef}
      />
      <TillCustomerExtensions {...tillExtensionContext} />
    </>
  );
  // G12: who made the sale on the floor. Settings → POS may require one, and the server then refuses a sale without (a table's
  // order too: `resolveSalesperson` runs on every sale).
  const salespersonRow =
    settings.salespersonMode !== "off" ? (
      <SalespersonPicker locationId={place.branchId} value={salesperson} onChange={setSalesperson} required={settings.salespersonMode === "required"} />
    ) : null;
  const customerBlock = (
    <div className="shrink-0 space-y-2 p-3" data-customer-block="">
      {customerRow}
      {salespersonRow}
    </div>
  );
  // Aisle, as it first was: the customer in the cart's column (not over the centre sale), its panel standing open there until the
  // sale has a customer or is a walk-in's; then the customer row (its ✕, or Walk-in's search) in its place.
  const aisleCustomerBlock = (
    <div className="flex min-h-0 shrink flex-col gap-2 px-3 pt-3 sm:px-5" data-customer-block="aisle">
      {!customer && !isWalkIn && !saleQuotation ? (
        <AisleCustomerPanel
          query={customerSearch}
          onQueryChange={setCustomerSearch}
          mode={customerMode === "create" ? "create" : "search"}
          onModeChange={(next) => (next === "create" ? openCustomerCreate("") : closeCustomerDialog())}
          onSelect={selectCustomer}
          onWalkIn={setWalkInCustomer}
          onCreate={openCustomerCreate}
          createForm={customerCreateFormOf(true)}
          fp={fp}
          isOffline={offline.isOffline}
          offlineCustomers={offline.snapshot?.customers}
          reportReachable={reportReachable}
          reportUnreachable={reportUnreachable}
          focusRef={customerFocusRef}
        />
      ) : (
        <div className="shrink-0">{customerRow}</div>
      )}
      {salespersonRow ? <div className="shrink-0">{salespersonRow}</div> : null}
    </div>
  );
  // W5-T1 review: what a table's order still asks of its sale, over its review: the salesperson (the payment is refused
  // without a required one), and the customer when a way of paying needs one (`tabCustomerRow`). The round has neither: the
  // tab's own customer is the tab's.
  const tabSaleBlock =
    reviewingTab && (tabCustomerRow || salespersonRow) ? (
      <div className="shrink-0 space-y-2 p-3" data-tab-sale-block="">
        {tabCustomerRow ? customerRow : null}
        {salespersonRow}
      </div>
    ) : null;

  const resumeHeldWords = tSafe("pos.till2.resumeHeld", "Resume {count, plural, one {# held sale} other {# held sales}}", { count: heldOrders.length });
  // The empty sale, in the cart's column or across Aisle's middle.
  const cartEmpty = (
    <div className="flex h-full flex-col items-center justify-center px-8 py-12 text-muted-foreground">
      <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-muted/30">
        <Receipt className="h-8 w-8 opacity-20" />
      </div>
      {/* No side in the words: the products sit left, right or above by layout and by the language's direction. */}
      <p className="text-body font-semibold text-ink-2">{aisleView ? tp("emptyCart") : tSafe("pos.till2.emptyCart", "Tap a product to start a sale")}</p>
      {aisleView ? <p className="mt-1 max-w-xs text-center text-small text-ink-3">{tp("aisle.emptyHint")}</p> : null}
      {heldOrders.length > 0 && !tabOrder ? (
        // One list of held sales: the held dialog, through the one door (openHeld).
        <Button type="button" variant="secondary" size="lg" onClick={openHeld} className="mt-4" data-held-resume="">
          <Bookmark aria-hidden />
          {resumeHeldWords}
        </Button>
      ) : null}
    </div>
  );

  // W5-T1: an order opened from the floor's Pay opens its payment at once (once), when it can be paid; otherwise its review says why.
  const payOnOpen = tabOrder?.payOnOpen === true && tabOrder.phase === "review" && cart.length > 0;
  // What keeps the payment from opening by itself: a block the review says, the till offline, a bill that could not be read
  // (or the order it waits for), or a required salesperson still to choose (the payment would only be refused for it).
  const payBlocked = Boolean(tabOrder?.payBlock) || offline.isOffline || tabBill.status === "failed" || orderUnread || (settings.salespersonMode === "required" && !salesperson);
  const billReady = billed !== null;
  const onPayStarted = tabOrder?.onPayStarted;
  React.useEffect(() => {
    if (!payOnOpen) return;
    if (payBlocked) return void onPayStarted?.();
    // The payment opens on the bill, once it is read: never on a sum of the till's own.
    if (!billReady) return;
    onPayStarted?.();
    setCompletedSale(null);
    setShowTakePaymentDialog(true);
  }, [payOnOpen, payBlocked, billReady, onPayStarted]);

  /** W5-T1: a paid table's order, its receipt screen closed: back to the floor. True when it was one. */
  const leavePaidTab = () => {
    if (!paidTabRef.current) return false;
    paidTabRef.current = false;
    tabOrder?.onPaid();
    return true;
  };

  // ================================================================ render
  return (
    <TooltipProvider delayDuration={300}>
      <div className="relative flex h-full min-h-0 flex-col overflow-hidden bg-card lg:flex-row">
        {variantModal}
        {lineEditDialog}
        <POSTaxExemptDialog
          open={showTaxExemptDialog}
          onOpenChange={setShowTaxExemptDialog}
          current={taxExempt}
          onApply={setTaxExempt}
          reasons={settings.exemptReasons}
          reasonsOnly={settings.exemptReasonsOnly === true}
        />
        <POSCouponDialog open={showCouponDialog && couponsOffered} onOpenChange={setShowCouponDialog} body={couponBody} onApplied={setCoupon} />
        <POSDiscountDialog
          open={showDiscountDialog}
          onOpenChange={setShowDiscountDialog}
          subtotal={discountedSubtotal}
          previewTotal={previewTotal}
          current={discount}
          onApply={applySaleDiscount}
          fp={fp}
          capPercent={settings.discountCapPercent}
          managerApproves={settings.managerApproves === true}
          currencySymbol={currencySymbol}
        />
        <POSLineDiscountDialog
          open={lineDiscountItemId !== null}
          onOpenChange={(open) => {
            if (!open) setLineDiscountItemId(null);
          }}
          itemId={lineDiscountItemId}
          itemName={lineDiscountItem ? `${lineDiscountItem.name}${lineDiscountItem.variantName ? ` · ${lineDiscountItem.variantName}` : ""}` : ""}
          lineSubtotal={lineDiscountItem ? lineGrossAmount(lineDiscountItem, currency) : 0}
          current={lineDiscountItem?.lineDiscount ?? null}
          onApply={applyLineDiscount}
          fp={fp}
          currencySymbol={currencySymbol}
          capPercent={settings.discountCapPercent}
          managerApproves={settings.managerApproves === true}
        />
        <POSWeighDialog item={weighItemId ? (cart.find((entry) => entry.id === weighItemId) ?? null) : null} onOpenChange={(open) => (open ? undefined : setWeighItemId(null))} onApply={applyWeight} />
        {(() => {
          const line = optionsItemId ? cart.find((entry) => entry.id === optionsItemId) : undefined;
          const product = line ? catalogueById.get(line.productId) : undefined;
          if (!line || !product?.modifierGroups?.length) return null;
          return (
            <ModifierPickerDialog
              open
              itemName={line.variantName ? `${line.name} · ${line.variantName}` : line.name}
              groups={product.modifierGroups}
              basePrice={quantizeToCurrency(line.listPrice - (line.modifiers ?? []).reduce((sum, modifier) => sum + modifier.priceDelta, 0), currency)}
              currency={currency}
              formatPrice={fp}
              initial={(line.modifiers ?? []).map((modifier) => modifier.optionId)}
              confirmLabel={tp("modifiers.update")}
              onCancel={() => setOptionsItemId(null)}
              onConfirm={(chosen) => {
                setOptionsItemId(null);
                applyLineOptions(line.id, chosen);
              }}
            />
          );
        })()}
        <POSLineNoteDialog
          open={lineNoteItemId !== null}
          onOpenChange={(open) => {
            if (!open) setLineNoteItemId(null);
          }}
          itemId={lineNoteItemId}
          itemName={lineNoteItem ? `${lineNoteItem.name}${lineNoteItem.variantName ? ` · ${lineNoteItem.variantName}` : ""}` : ""}
          current={lineNoteItem?.lineNote ?? null}
          onSave={applyLineNote}
        />
        <POSSerialDialog
          open={serialItem !== null}
          onOpenChange={(open) => {
            if (!open) setSerialItemId(null);
          }}
          item={serialItem}
          cart={cart}
          registerId={registerId}
          offlineProducts={offline.offlineProducts}
          offline={offline.isOffline}
          onSave={applyLineSerials}
        />
        <TillExtensionHosts {...tillExtensionContext} />
        <POSSaleCompleteModal
          open={showSaleCompleteModal && !!completedSale}
          onOpenChange={(open) => {
            if (!open) {
              setShowSaleCompleteModal(false);
              setCompletedSale(null);
              setLastPaymentMethod(null);
              leavePaidTab();
            }
          }}
          number={completedSale?.number ?? ""}
          total={completedSale?.total ?? 0}
          itemCount={completedSale?.itemCount}
          paymentMethod={lastPaymentMethod}
          branchName={lastReceipt?.branchName}
          saleId={completedSale?.synced ? completedSale._id : null}
          defaultEmail={completedSale?.customerEmail}
          defaultPhone={completedSale?.customerPhone}
          receiptChannels={settings.receiptChannels}
          due={completedSale?.due}
          dueLabel={completedSale?.due ? (completedSale.dueKind === "credit" ? tp("pay.onAccountLabel") : tp("pay.balanceDue")) : null}
          extra={completeExtra}
          fp={fp}
          onViewReceipt={() => void viewReceipt(lastReceipt)}
          onPrintReceipt={() => void printReceipt(lastReceipt)}
          onPrintGiftReceipt={settings.giftReceipts === true ? () => void printGiftReceipt(lastReceipt) : undefined}
          onNewSale={() => {
            setShowSaleCompleteModal(false);
            setCompletedSale(null);
            setLastPaymentMethod(null);
            if (!leavePaidTab()) clearCart();
          }}
        />
        <POSHoldOrderDialog open={showHoldDialog} onOpenChange={setShowHoldDialog} onHold={holdCurrentSale} itemCount={totalItems} />
        <POSOperatorDialog
          open={showOperatorDialog || idleLocked}
          onOpenChange={(open) => {
            setShowOperatorDialog(open);
          }}
          isOffline={offline.isOffline}
          registerId={registerId}
          mode={idleLocked ? "unlock" : "switch"}
          preferOperatorId={operator.id}
          onSwitched={(next) => {
            setOperator(next);
            unlockIdle();
            setShowOperatorDialog(false);
          }}
        />
        <POSRegisterDialog
          open={showRegisterDialog}
          onOpenChange={(next) => {
            setShowRegisterDialog(next);
            if (!next) setRegisterDialogStep("summary");
          }}
          initialStep={registerDialogStep}
          floatLimits={{ defaultFloat: settings.defaultFloat ?? 0, maxFloat: settings.maxFloat ?? 0 }}
          onHandover={() => setShowOperatorDialog(true)}
          register={register}
          fp={fp}
          isOffline={offline.isOffline}
          queuedSales={offline.queuedSales.length}
          businessName={settings.businessName}
          branchName={place.branchName}
          registerName={place.registerName}
          kicksDrawer={settings.openCashDrawer && place.drawerKick}
          registerPrinter={place.printerProfile}
          enabledTenders={settings.enabledTenders}
          can={{
            open: settings.canOpenRegister,
            close: settings.canCloseRegister,
            moveCash: settings.canMoveCash,
            seeExpected: settings.canSeeExpectedCash !== false,
            approveVariance: settings.canApproveVariance === true,
            cashOutLimit: settings.tillLimits?.cashOutAmount ?? null,
          }}
          registerId={registerId}
          paperWidth={offline.snapshot?.receipt.paperWidth ?? 80}
          denominations={settings.cashDenominations ?? []}
          currency={currency}
        />
        {/* Roles review 10: "Ask a manager" for any till request that needs one. */}
        <ManagerApprovalHost />
        <CreditOverrideHost />
        <POSShiftGate
          register={register}
          registerId={registerId}
          registerName={place.registerName}
          isOffline={offline.isOffline}
          canOpen={settings.canOpenRegister}
          requireOpenRegister={settings.requireOpenRegister}
          suppressed={showRegisterDialog || showOperatorDialog || idleLocked}
          onSwitchCashier={() => setShowOperatorDialog(true)}
          floatLimits={{ defaultFloat: settings.defaultFloat ?? 0, maxFloat: settings.maxFloat ?? 0 }}
          denominations={settings.cashDenominations ?? []}
          currency={currency}
          fp={fp}
        />
        <POSStaleDrawer
          register={register}
          operatorId={settings.cashierId}
          canClose={settings.canCloseRegister}
          suppressed={showRegisterDialog || showOperatorDialog || idleLocked}
          onCountAndClose={() => {
            setRegisterDialogStep("close");
            setShowRegisterDialog(true);
          }}
        />
        <POSSalesDialog
          open={showSalesDialog}
          onOpenChange={setShowSalesDialog}
          initialSearch={salesFind}
          settings={settings}
          registerId={registerId}
          isOffline={offline.isOffline}
          sessionRef={register.sessionRef}
          openSessionId={registerSessionId}
          fp={fp}
          tenderLabel={tenderLabel}
          receiptFor={receiptFor}
          onPrint={(receipt) => void printReceipt(receipt)}
          // BT T3 Fashion (posmic D-801): an earlier sale's gift receipt, printed again (Settings → POS "Gift receipts").
          onPrintGift={settings.giftReceipts === true ? (receipt) => void printGiftReceipt(receipt) : undefined}
          onCashTaken={() => {
            if (settings.openCashDrawer && place.drawerKick) void kickCashDrawer(undefined, place.printerProfile);
          }}
          renderSaleActions={(sale, refresh) =>
            settings.canReturn && (sale.status === "completed" || sale.status === "partially_returned") ? (
              <Button
                type="button"
                variant="outline"
                className="h-10 w-full rounded-xl"
                disabled={offline.isOffline}
                onClick={() => {
                  refreshSalesRef.current = refresh;
                  setReturnSale(sale);
                }}
              >
                <Undo2 className="mr-1.5 h-4 w-4" />
                {tp("returns.action")}
              </Button>
            ) : null
          }
        />
        <POSReturnDialog
          sale={returnSale}
          giftReceipts={settings.giftReceipts === true}
          onClose={() => setReturnSale(null)}
          fp={fp}
          isOffline={offline.isOffline}
          sessionRef={register.sessionRef}
          registerId={registerId}
          businessName={settings.businessName}
          paperWidth={offline.snapshot?.receipt.paperWidth ?? 80}
          onReturned={(cashOut) => {
            refreshSalesRef.current?.();
            if (register.session) void refreshRegister();
            if (cashOut > 0 && settings.openCashDrawer && place.drawerKick) void kickCashDrawer(undefined, place.printerProfile);
          }}
          onExchange={(credit) => {
            setExchangeCredit(credit);
            setReturnSale(null);
            setShowSalesDialog(false);
          }}
        />
        <POSHeldOrdersDialog
          open={showHeldOrdersDialog}
          onOpenChange={setShowHeldOrdersDialog}
          heldOrders={heldOrders}
          formatPrice={fp}
          resumingId={resumingHeldId}
          onResume={resumeHeldOrder}
          onDelete={(id) => setHeldOrders(removeHeldOrder(id, holdScope))}
          registerName={place.registerName}
        />
        <POSKioskOrdersDialog
          open={showKioskOrdersDialog}
          onOpenChange={(open) => {
            setShowKioskOrdersDialog(open);
            if (!open) setKioskScan(null);
          }}
          registerId={registerId}
          disabled={offline.isOffline || cart.length > 0}
          initialSearch={kioskScan}
          onOpenOrder={openKioskOrder}
        />
        <POSQuotationOpenDialog
          open={showQuotationDialog}
          onOpenChange={(open) => {
            setShowQuotationDialog(open);
            if (!open) setQuotationScan(null);
          }}
          branchId={place.branchId}
          branchName={place.branchName}
          isOffline={offline.isOffline}
          initialNumber={quotationScan}
          onPick={(id) => void openQuotation(id)}
          openingId={openingQuotationId}
          formatPrice={fp}
        />
        <POSTransferRequestDialog product={requestProduct} registerId={registerId} onClose={() => setRequestProduct(null)} />
        {rfidOpen ? (
          <TillRfidDialog
            locationId={place.branchId}
            registerId={registerId}
            taken={saleEpcs}
            onAdd={(pieces) => {
              const next = new Set(saleEpcsRef.current);
              for (const piece of pieces) {
                addToCart(piece.product, piece.variant);
                next.add(piece.epc);
              }
              saleEpcsRef.current = next;
              setSaleEpcs(next);
            }}
            onClose={() => setRfidOpen(false)}
          />
        ) : null}
        {alternativesProduct ? (
          <MedicineAlternativesDialog product={alternativesProduct} locationId={place.branchId} registerId={registerId} fp={fp} onAdd={handleProductClick} onClose={() => setAlternativesProduct(null)} />
        ) : null}
        {detailsProduct ? <TillProductFactsDialog product={detailsProduct} fp={fp} facts={settings.productFacts} onClose={() => setDetailsProduct(null)} /> : null}
        <POSTakePaymentDialog
          isOffline={offline.isOffline}
          open={showTakePaymentDialog}
          onOpenChange={(open) => { setPaymentError(null); setShowTakePaymentDialog(open); }}
          error={paymentError}
          total={total}
          itemCount={totalItems}
          discount={coupon ? coupon.discount : discount}
          onComplete={async (tenders, options) => {
            const completed = await processPayment(tenders, options);
            if (completed) setShowTakePaymentDialog(false);
            return completed;
          }}
          customer={customer}
          exchangeCredit={exchangeCredit}
          giftCardTotal={giftCardTotal}
          isProcessing={isProcessing}
          settings={settings}
          fp={fp}
        />
        <POSSaleCheckDialog
          state={saleCheck}
          onCheckAgain={() => {
            void runPendingSaleCheck().then((found) => {
              if (found) setShowTakePaymentDialog(false);
            });
          }}
          onClose={() => setSaleCheck(null)}
        />

        {/* The rail, on the page beside the till (the workspace's slot); opened, it moves the till over. */}
        {tillRail && railSlot ? createPortal(tillRail, railSlot) : tillRail}
        {toolbarSlot ? createPortal(registerActions("toolbar"), toolbarSlot) : null}

        {/* PRODUCTS — the grid or the list (Beam, Lane), the Counter's list, or Aisle's sale under its drop-down. The pane is on
            `bg-muted/50`; a held card lifts onto the bar at its foot (hold-drop-bar.tsx). */}
        <div ref={productPaneRef} className={cn("min-h-0 min-w-0 flex-1 flex-col bg-muted/50 lg:flex lg:flex-1", mobileTab === "products" ? "flex" : "hidden")}>
          <HoldDropPane>
          {aisleView ? (
            <>
              {categories.length > 0 || showFavouritesPill ? (
                <POSCategoryStrip categories={categories} selectedCategory={selectedCategory} onSelect={pickAisleCategory} favourites={favouritesChip} trailing={aisleStripTrailing} />
              ) : null}
              <div ref={aisleSaleRef} className="relative flex min-h-0 flex-1 flex-col">
                <ScrollArea className="min-h-0 flex-1" viewportClassName={VIEWPORT_BLOCK}>
                  <div ref={linesTopRef} aria-hidden />
                  {cart.length === 0 ? (
                    cartEmpty
                  ) : aisleLinesView === "cards" ? (
                    // Cards: the wide rows, two to a line, each on a card of its own.
                    <div role="list" className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-[repeat(auto-fill,minmax(22rem,1fr))] sm:px-5" data-cart-lines="">
                      {cart.map((item) => (
                        <div key={item.id} className="overflow-hidden rounded-panel border border-border bg-popover">
                          {cartLineRow(item, true)}
                        </div>
                      ))}
                    </div>
                  ) : (
                    // The list: the wide rows across the middle; compact: the cart's own rows, tighter, so a long sale fits on one screen.
                    <div role="list" className="mx-4 my-4 overflow-hidden rounded-panel border border-border bg-popover sm:mx-5" data-cart-lines="">
                      {cart.map((item) => cartLineRow(item, aisleLinesView === "list"))}
                    </div>
                  )}
                </ScrollArea>
                {showAislePicker ? (
                  <POSAislePicker
                    headerLabel={productsHeaderLabel}
                    headerCount={productsHeaderCount}
                    isLoading={isLoading}
                    empty={gridProducts.length === 0 ? productsEmpty : null}
                    footer={loadMoreMark}
                    onClose={closeAislePicker}
                    // Aisle opens its products over an empty sale, covering the sale's Resume N held: the picker carries it.
                    headerAction={
                      cart.length === 0 && heldOrders.length > 0 ? (
                        <Button type="button" variant="secondary" size="sm" onClick={openHeld} data-held-resume="picker">
                          <Bookmark aria-hidden />
                          {resumeHeldWords}
                        </Button>
                      ) : undefined
                    }
                  >
                    {pickerView === "list" ? (
                      <ProductList className="p-3">{gridProducts.map((product) => productRow(product))}</ProductList>
                    ) : (
                      <div className="grid gap-3 p-3" style={{ gridTemplateColumns: `repeat(${pickerColumnsShown}, minmax(0, 1fr))` }} onKeyDown={moveFocusBetweenCards}>
                        {gridProducts.map((product) => productCard(product))}
                      </div>
                    )}
                  </POSAislePicker>
                ) : null}
              </div>
            </>
          ) : counterView ? (
            <POSCounterCatalog
              favourites={quickKeys.products.slice(0, 4).map((product) => productCard(product))}
              strip={
                categories.length > 0 || showFavouritesPill ? (
                  <POSCategoryStrip categories={categories} selectedCategory={selectedCategory} onSelect={setSelectedCategory} favourites={favouritesChip} trailing={stockFilter} />
                ) : undefined
              }
              headerLabel={productsHeaderLabel}
              headerCount={productsHeaderCount}
              headerTrailing={stockFilter}
              isLoading={isLoading}
              empty={gridProducts.length === 0 ? productsEmpty : null}
              footer={loadMoreMark}
              letters={letters}
              showCode={showCodes}
            >
              {gridProducts.map((product) => productRow(product, true))}
            </POSCounterCatalog>
          ) : (
            <>
              {categories.length > 0 || showFavouritesPill ? (
                <POSCategoryStrip categories={categories} selectedCategory={selectedCategory} onSelect={setSelectedCategory} favourites={favouritesChip} trailing={gridStripTrailing} />
              ) : null}
              <div className="flex min-h-0 flex-1">
                <ScrollArea className="min-h-0 min-w-0 flex-1" viewportClassName={VIEWPORT_BLOCK}>
                  {gridProducts.length === 0 ? (
                    productsEmpty
                  ) : listView ? (
                    <ProductList className={cn("p-5 transition-opacity", isLoading && "pointer-events-none opacity-50")} listProps={{ onKeyDown: moveFocusBetweenCards }}>
                      {gridProducts.map((product) => productRow(product))}
                    </ProductList>
                  ) : (
                    <div
                      ref={gridRef}
                      className={cn("grid gap-4 p-5 transition-opacity", isLoading && "pointer-events-none opacity-50")}
                      style={{ gridTemplateColumns: `repeat(${gridColumnsShown}, minmax(0, 1fr))` }}
                      onKeyDown={moveFocusBetweenCards}
                    >
                      {gridProducts.map((product) => productCard(product))}
                    </div>
                  )}
                  {gridProducts.length === 0 ? null : loadMoreMark}
                </ScrollArea>
                {gridProducts.length === 0 ? null : letters}
              </div>
            </>
          )}
          </HoldDropPane>
        </div>

        {/* THE CART — on the right, or first on the left in Lane. Opaque, a hairline on its inner side; only the lines scroll: the
            customer row and the foot stay (COUNTER-2 §3). */}
        <div
          className={cn(
            "min-h-0 w-full flex-1 flex-col overflow-hidden bg-popover lg:flex lg:w-90 lg:flex-none lg:shrink-0 min-[1440px]:w-100",
            cartOnLeft ? "lg:order-first lg:border-e lg:border-border" : "lg:border-s lg:border-border",
            mobileTab === "cart" ? "flex" : "hidden",
          )}
        >
          {/* No "Current sale" title: the count is in the foot from 1024 and the register's actions are in the top row. The cart keeps a
              48 row with a menu of the actions the top row does not hold: the register's, below 1024, and the modules' own tools at every
              width (they sit in the top row in Posmic, whose top bar folds what does not fit: that is W5-T1's pos-top-bar). */}
          {/* Aisle keeps its "Current Sale" title and count over the customer panel, as it first had them (no hairline: the panel is
              the column's card). */}
          <div className={cn("flex shrink-0 items-center gap-2 ps-4 pe-2", aisleView ? "min-h-12 pt-3 sm:ps-5" : "h-12 border-b border-border")} data-cart-header="">
            {aisleView ? (
              <div className="min-w-0">
                <h2 className="truncate text-body font-semibold leading-tight">{tp("currentSale")}</h2>
                <p className="mt-0.5 truncate text-caption text-ink-2">{tp("itemCount", { count: totalItems })}</p>
              </div>
            ) : (
              <p className="text-body font-semibold lg:hidden">{tp("itemCount", { count: totalItems })}</p>
            )}
            <Popover>
              <PopoverTrigger asChild>
                <Button type="button" variant="quiet" size="icon" className="ms-auto size-11 rounded-full" aria-label={tSafe("pos.till2.more", "More")} title={tSafe("pos.till2.more", "More")} data-cart-more="">
                  <Ellipsis aria-hidden />
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="flex w-64 flex-col gap-1 rounded-panel p-2 [&_[data-slot=button]]:w-full [&_[data-slot=button]]:justify-start">
                {registerActions("cart")}
                <TillToolbarExtensions {...tillExtensionContext} />
                {cart.length > 0 ? (
                  <Button type="button" variant="quiet" size="sm" onClick={clearSale} className="h-11 rounded-full px-3 text-body hover:bg-status-danger-soft hover:text-status-danger-ink lg:hidden">
                    <Trash2 aria-hidden />
                    {tSafe("pos.till2.clearSale", "Clear sale")}
                  </Button>
                ) : null}
              </PopoverContent>
            </Popover>
          </div>

          {quotationBanner ? <div className="shrink-0 px-3 pt-3">{quotationBanner}</div> : null}

          {/* The customer row sits in the cart's column; Aisle's there too, as its panel until the sale has a customer (aisleCustomerBlock). */}
          {/* W5-T1: a table's order has no customer row over its round (its customer is the tab's); over its review, what its sale
              still asks (tabSaleBlock); over its round, what it already holds. */}
          {tabOrder ? null : aisleView ? aisleCustomerBlock : customerBlock}
          {tabSaleBlock}
          {tabOrder?.cartTop ?? null}

          {aisleView ? (
            // Aisle's lines sit across the middle: Settings → POS's promotion banners take their place here
            // (while POS_PROMO_BANNERS_ENABLED is off, an empty space keeps the totals at the foot).
            <div className="flex min-h-0 flex-1 flex-col px-3 pb-3 pt-3 sm:px-5">
              {POS_PROMO_BANNERS_ENABLED ? <POSPromoSlider className="flex-1" images={pageSettings.adImages ?? []} /> : null}
            </div>
          ) : (
            <ScrollArea className="min-h-24 flex-1 border-t border-border" viewportClassName={VIEWPORT_BLOCK}>
              <div ref={linesTopRef} aria-hidden />
              {cart.length === 0 ? (
                cartEmpty
              ) : (
                // The shared rows, hairlines between them (components/pos/till/cart-line-row.tsx).
                <div role="list" aria-label={tp("currentSale")} data-cart-lines="">
                  {tabOrder?.phase === "review"
                    ? cart.map((item) => {
                        const state = tabOrder.removable?.[item.id];
                        const onRemove = tabOrder.onRemove;
                        return (
                          <TabBillLineRow
                            key={item.id}
                            item={item}
                            amount={fp(cartLineFigures(item).lineAmount)}
                            each={item.quantity !== 1 ? `${formatQty(item.quantity, item.unit.decimals)} × ${fp(item.price)}` : null}
                            stage={tabOrder.stages?.[item.id] ?? null}
                            removal={
                              state && onRemove
                                ? { state, disabled: tabOrder.sending || offline.isOffline, onRemove: () => onRemove(item.id, item.quantity), ...(item.quantity > 1 ? { onOneLess: () => onRemove(item.id, 1) } : {}) }
                                : undefined
                            }
                          />
                        );
                      })
                    : cart.map((item) => cartLineRow(item))}
                </div>
              )}
            </ScrollArea>
          )}

          <CartFoot
            summary={tp("unitsSummary", { items: totalItems, units: totalUnits })}
            // The subtotal only when it is not the total: discounts, a coupon or tax on top made them differ.
            subtotal={
              billWait ? undefined : lineDiscountTotal > 0 ? (
                <>
                  <span className="me-1.5 font-normal text-ink-2 line-through">{fp(subtotal)}</span>
                  {fp(discountedSubtotal)}
                </>
              ) : fp(subtotal) !== fp(total) ? (
                fp(subtotal)
              ) : undefined
            }
            clearLabel={tSafe("pos.till2.clearSale", "Clear sale")}
            onClear={cart.length > 0 && tabOrder?.phase !== "review" ? clearSale : undefined}
            lines={
              // W5-T1 review: no figure of the till's own while a review's bill is being read.
              billWait ? null : (
              <>
                {/* rst-t3: the service charge, the tip, the bill split and paying tabs together. */}
                {billed && tabOrder?.phase === "review" && !offline.isOffline ? (
                  <TabChargesRows
                    bill={billed}
                    tip={tabTip}
                    onTip={setTabTip}
                    version={tabOrder.version}
                    registerId={registerId}
                    registerSessionId={registerSessionId}
                    locationId={place.branchId}
                    enabledTenders={settings.enabledTenders}
                    tenderLabel={tenderLabel}
                    canWaive={operator.permissions.includes("restaurant.manage")}
                    formatPrice={fp}
                    onChanged={() => void readOrderAgain()}
                    onPaid={() => tabOrder.onPaid()}
                  />
                ) : null}
                {/* CRM 2 P42: each offer on its own row, out of the line discounts it is part of (a review's: the bill's). */}
                {cart.length > 0 && customer && offline.isOffline ? (
                  <p className="text-small text-muted-foreground">{tSafe("pos.offers.offlinePriceLists", "Price lists could not be checked while offline.")}</p>
                ) : null}
                {shownOffers?.offers.map((offer) => (
                  <div key={offer.promotionId} className="flex min-h-11 items-center justify-between gap-2 text-body text-status-success-ink" data-testid="pos-promotion-row">
                    <span className="inline-flex min-w-0 items-center gap-1.5">
                      <BadgePercent className="size-4 shrink-0" />
                      <span className="truncate">{offer.label}</span>
                    </span>
                    <span className="font-semibold tabular-nums">−{fp(offer.amount)}</span>
                  </div>
                ))}
                {freeGoods.map((hint) => (
                  <div key={hint.productId} className="flex min-h-11 items-center gap-1.5 text-body text-status-violet-ink">
                    <TicketPercent className="size-4 shrink-0" />
                    <span>{tSafe("pos.offers.freeToAdd", "{name}: {qty} more free with {scheme}. Add them to the sale.", { name: hint.productName, qty: hint.freeQty, scheme: hint.schemeName })}</span>
                  </div>
                ))}
                {roundMoney(lineDiscountTotal - offersSaving) > 0 ? (
                  <div className="flex min-h-11 items-center justify-between text-body text-status-success-ink">
                    <span className="inline-flex items-center gap-1.5">
                      <Tag className="size-4" />
                      <span>{tp("lineDiscountsSummary", { count: cart.filter((item) => item.lineDiscount).length })}</span>
                    </span>
                    <span className="font-semibold tabular-nums">−{fp(roundMoney(lineDiscountTotal - offersSaving))}</span>
                  </div>
                ) : null}
                {coupon ? (
                  <div className="flex min-h-11 items-center justify-between gap-2 text-body text-status-success-ink" data-testid="pos-coupon-applied">
                    <span className="inline-flex min-w-0 items-center gap-1.5">
                      <TicketPercent className="size-4 shrink-0" />
                      <span className="truncate">{tp("coupon.applied", { code: coupon.code, value: coupon.discount.type === "percent" ? `${coupon.discount.value}%` : fp(coupon.discount.value) })}</span>
                      <button type="button" onClick={() => setCoupon(null)} className="flex size-11 shrink-0 items-center justify-center rounded-full text-ink-2 hover:bg-muted hover:text-foreground" aria-label={tp("coupon.remove")} title={tp("coupon.remove")}>
                        <X className="size-4" />
                      </button>
                    </span>
                    <span className="font-semibold tabular-nums">−{fp(discountAmount)}</span>
                  </div>
                ) : cart.length > 0 && couponsOffered && !discount ? (
                  <div className="flex min-h-11 items-center">
                    <button type="button" onClick={openCouponDialog} className="inline-flex min-h-11 items-center gap-2 text-body font-medium text-ink-2 transition-colors hover:text-foreground" data-testid="pos-coupon-button">
                      <TicketPercent className="size-4" />
                      <span>{tp("coupon.action")}</span>
                    </button>
                  </div>
                ) : null}
                {/* The discount, once given: what it came to, with its key (F3 gives or changes it). */}
                {cart.length > 0 && !coupon && discount ? (
                  <div className="flex min-h-11 items-center justify-between gap-2 text-body">
                    <button type="button" onClick={openOrderDiscountDialog} className="inline-flex min-h-11 min-w-0 items-center gap-2 font-medium text-action-ink transition-colors">
                      <Tag className="size-4 shrink-0" />
                      <span className="truncate">{tp("discountApplied", { value: discount.type === "percent" ? `${discount.value}%` : fp(discount.value), amount: fp(discountAmount) })}</span>
                    </button>
                    <kbd className="pointer-coarse:hidden rounded border border-border bg-muted/60 px-1.5 py-0.5 font-mono text-micro text-ink-2">F3</kbd>
                  </div>
                ) : null}
                {cart.length > 0 && (tax > 0 || figures.includedTax > 0 || shownExempt || canSellTaxFree) ? (
                  <div className="flex min-h-11 items-center justify-between gap-2 text-body" data-cart-tax={taxMode}>
                    {canSellTaxFree && !exemptByCustomer ? (
                      <button type="button" onClick={() => setShowTaxExemptDialog(true)} className={cn("inline-flex min-h-11 min-w-0 items-center gap-1.5 text-body transition-colors", taxExempt ? "font-medium text-action-ink" : "text-ink-2 hover:text-foreground")}>
                        <span className="truncate">{taxExempt ? tp("tax.exemptWith", { reason: taxExempt.reason }) : taxMode === "included" ? tp("tax.included") : tp("tax.label")}</span>
                      </button>
                    ) : (
                      <span className="text-ink-2">{shownExempt ? tp("tax.exempt") : taxMode === "included" ? tp("tax.included") : tp("tax.label")}</span>
                    )}
                    <span className="shrink-0 tabular-nums">{shownExempt ? fp(0) : fp(taxMode === "included" ? figures.includedTax : tax)}</span>
                  </div>
                ) : null}
              </>
              )
            }
            totalLabel={tp("totalDue")}
            total={billWait ? "–" : fp(total)}
            notices={
              <>
                {saleBlockedReason ? <WarningBanner>{saleBlockedReason}</WarningBanner> : null}
                {/* W5-T1: why the order cannot be paid yet, said where the eye is, not only in Checkout's title (a touch screen shows none). */}
                {tabOrder?.phase === "review" && tabOrder.payBlock ? (
                  <p className="text-small text-ink-2" data-tab-pay-block="">
                    {tabOrder.payBlock}
                  </p>
                ) : null}
                {/* W5-T1 review: the bill being read, or why it (or the order it waits for) could not be, with the way to read it again. */}
                {billWait ? (
                  <div className="flex min-h-11 items-center justify-between gap-2 text-small text-ink-2" role="status" data-tab-bill={tabBill.status}>
                    <span className="min-w-0">{billWait}</span>
                    {billFailed || orderUnread ? (
                      <Button type="button" variant="secondary" size="sm" className="h-11 shrink-0" onClick={retryBill} data-tab-bill-retry="">
                        {tSafe("restaurant.till.order.bill.retry", "Try again")}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
                {exchangeCredit ? (
                  <div className="flex items-start justify-between gap-2 rounded-xl border border-action/30 bg-action-soft px-3 py-2.5 text-body">
                    <div>
                      <p className="font-semibold">{tp("returns.exchangeBanner", { amount: fp(exchangeCredit.amount) })}</p>
                      <p className="text-ink-2">{exchangeCredit.reference}</p>
                    </div>
                    <button
                      type="button"
                      className="flex size-11 shrink-0 items-center justify-center rounded-full text-ink-2 hover:bg-muted"
                      aria-label={tp("returns.exchangeDismiss")}
                      title={tp("returns.exchangeDismissHint", { amount: fp(exchangeCredit.amount) })}
                      onClick={() => {
                        toast.info(tp("returns.exchangeDismissHint", { amount: fp(exchangeCredit.amount) }));
                        setExchangeCredit(null);
                      }}
                    >
                      <X className="size-4" />
                    </button>
                  </div>
                ) : null}
              </>
            }
            actions={
              tabOrder?.phase === "add" ? (
                // W5-T1 (COUNTER-2 §5): Review order beside the one Send to kitchen (F9). Offline a table's order waits (S4).
                <TabFootActions
                  review={{ label: tSafe("restaurant.till.order.reviewOrder", "Review order"), onClick: tabOrder.onReview }}
                  send={{
                    label:
                      tabOrder.sendCount > 0
                        ? tSafe("restaurant.till.order.sendCount", "Send to kitchen ({count})", { count: tabOrder.sendCount })
                        : tSafe("restaurant.till.order.send", "Send to kitchen"),
                    disabled: tabOrder.sendCount === 0 || offline.isOffline,
                    loading: tabOrder.sending,
                    onClick: tabOrder.onSend,
                    title: offline.isOffline
                      ? tSafe("restaurant.till.order.needsConnection", "Tables need a connection")
                      : tabOrder.sendCount === 0
                        ? tSafe("restaurant.till.order.nothingToSend", "Add items to send them to the kitchen")
                        : tSafe("restaurant.till.order.sendHint", "Send the new items to the kitchen (F9)"),
                  }}
                />
              ) : tabOrder ? (
                // The review: back to Add items beside the one Checkout (F9), which pays the tab through its draft.
                <TabPayFootActions
                  addItems={{ label: tSafe("restaurant.till.order.addMore", "Add items"), onClick: tabOrder.onAddItems }}
                  checkoutRef={checkoutRef}
                  checkout={{
                    label: tp("checkout"),
                    disabled: cart.length === 0 || isProcessing || !!saleBlockedReason || tabOrder.payBlock !== null || billWait !== null || offline.isOffline,
                    title: offline.isOffline ? tSafe("restaurant.till.order.needsConnection", "Tables need a connection") : (tabOrder.payBlock ?? billWait ?? saleBlockedReason ?? undefined),
                    onClick: () => {
                      setCompletedSale(null);
                      setShowTakePaymentDialog(true);
                    },
                  }}
                />
              ) : (
              <CounterFootActions
                hold={{
                  label: cart.length > 0 ? tp("hold.action") : tp("held.resume"),
                  count: heldOrders.length,
                  disabled: cart.length === 0 && heldOrders.length === 0,
                  // With nothing held the button looks off but answers, as F4 does (the reason on screen, on a touch screen too).
                  onClick: () => (cart.length > 0 ? setShowHoldDialog(true) : heldOrders.length > 0 ? openHeld() : toast.info(tp("held.empty"))),
                  title: cart.length > 0 ? tp("hold.hint") : heldOrders.length > 0 ? tp("held.resumeHintShort") : tp("held.empty"),
                }}
                discount={{ label: tp("discount.action"), active: Boolean(discount), disabled: cart.length === 0, onClick: openOrderDiscountDialog }}
                checkoutRef={checkoutRef}
                checkout={{
                  label: tp("checkout"),
                  disabled: cart.length === 0 || isProcessing || !!checkoutBlockedReason,
                  title: checkoutBlockedReason ?? undefined,
                  onClick: () => {
                    if (serialsMissing()) return;
                    if (planNeedsMember) {
                      playPOSSound("error");
                      toast.error(planNeedsMember);
                      return;
                    }
                    setCompletedSale(null);
                    setShowTakePaymentDialog(true);
                  },
                }}
              />
              )
            }
            // The seam for a restaurant till's "Send to a table" (a secondary full-width button, h-12) is `below`: not in v1.1's W5-T1.
          />
        </div>

        {/* Mobile tab bar: a flex sibling, so the panels keep a bounded height. */}
        <div className="shrink-0 border-t border-border bg-card px-2 pb-[max(env(safe-area-inset-bottom),0.5rem)] pt-2 shadow-e2 lg:hidden">
          <div className="mx-auto grid max-w-md grid-cols-2 gap-2 md:max-w-xl">
            <button type="button" onClick={() => setMobileTab("products")} aria-pressed={mobileTab === "products"} className={cn("relative flex h-14 flex-col items-center justify-center gap-0.5 rounded-2xl text-xs font-semibold transition-colors active:scale-[0.98]", mobileTab === "products" ? "bg-foreground text-background" : "bg-muted text-ink-2 hover:text-foreground")}>
              <Package className="h-6 w-6" />
              <span>{tp("tabs.products")}</span>
            </button>
            <button type="button" onClick={() => setMobileTab("cart")} aria-pressed={mobileTab === "cart"} className={cn("relative flex h-14 flex-col items-center justify-center gap-0.5 rounded-2xl text-xs font-semibold transition-colors active:scale-[0.98]", mobileTab === "cart" ? "bg-foreground text-background" : "bg-muted text-ink-2 hover:text-foreground")}>
              <span className="relative">
                <ShoppingCart className="h-6 w-6" />
                {totalItems > 0 ? (
                  <span className="absolute -end-3 -top-2 flex h-5 min-w-5 items-center justify-center rounded-full bg-action px-1 text-xs font-bold leading-none text-action-foreground">{totalItems > 99 ? "99+" : totalItems}</span>
                ) : heldOrders.length > 0 ? (
                  <span className="absolute -end-3 -top-2 flex h-5 min-w-5 items-center justify-center rounded-full bg-status-warning px-1 text-xs font-bold leading-none text-white">{heldOrders.length > 99 ? "99+" : heldOrders.length}</span>
                ) : null}
              </span>
              <span>{cart.length > 0 ? (billWait ? tp("tabs.cart") : fp(total)) : heldOrders.length > 0 ? tp("tabs.held") : tp("tabs.cart")}</span>
            </button>
          </div>
        </div>
      </div>
    </TooltipProvider>
  );
}
