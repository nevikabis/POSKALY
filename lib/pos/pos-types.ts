import type { ItemGroupPrice } from "@/lib/customers/group-pricing";
import type { TillLimits } from "@/lib/access/role-limits";
import type { ProductKind } from "@/lib/products/product-kinds";
import type { ProductFactsKind } from "@/lib/products/product-profile-facts";
import type { TenderKind } from "@/lib/settings/sections/tenders";
import type { TenderKindMeta } from "@/lib/sales/tender-kinds";
import type { SaleDueKind } from "@/lib/sales/sale-types";
import type { TierView } from "@/lib/loyalty/tier-view";
import type { BadgeColour } from "@/lib/marketing/marketing-values";
import type { ChargeCode } from "@/lib/invoice-charges/charge-rules";
import type { HotelCan } from "@/lib/hotel/hotel-sections";

/**
 * What the till holds in memory and in its offline snapshot (main-app's
 * components/pos/pos-types.ts, re-homed: no vendor, stock is the branch's
 * level, tax is a group id resolved against the tax tables, quantities carry
 * the unit's decimals). Client-safe: no model imports.
 */

export interface POSUnit {
  name: string;
  symbol: string;
  decimals: number;
}

export interface POSVariant {
  _id: string;
  name: string;
  sku?: string;
  barcode?: string;
  price: number;
  comparePrice?: number;
  /** Customer groups' own prices for this variant (its own over the product's every-variant ones); absent: none. */
  groupPrices?: ItemGroupPrice[];
  /** On hand at the till's branch. */
  stock: number;
  /** G2: where it can be found when the till's branch has none (see `POSProduct.elsewhere`). */
  elsewhere?: POSStockElsewhere[];
  image?: string;
  optionValues?: Array<{ optionId: string; value: string }>;
  /** Posmic CG-37 (D-490): the packs it is sold in (its own, then the product's of other units); absent: none. */
  packs?: POSPack[];
}

/**
 * G2 (branch scope audit): another branch's on-hand figure for an item the
 * till's branch has run out of. The number only, whoever is at the till: the
 * branch's other records stay behind its own scope.
 */
export interface POSStockElsewhere {
  locationId: string;
  name: string;
  stock: number;
}

/** BT port wave 8 (posmic RST2, D-326): a modifier group at the restaurant till (lib/restaurant/modifiers.ts). */
export interface POSModifierGroup {
  id: string;
  name: string;
  /** The fewest options a line takes; 1 or more makes it required. */
  minSelect: number;
  /** The most; null for no limit. */
  maxSelect: number | null;
  options: Array<{ id: string; name: string; priceDelta: number }>;
}

/** BT port wave 8 (posmic): "Burger · Hot, Cheese": a line's name with its options, as the till, the receipt and a reprint print it. */
export function nameWithModifiers(name: string, modifiers: ReadonlyArray<{ name: string }> | null | undefined): string {
  return modifiers?.length ? `${name} · ${modifiers.map((modifier) => modifier.name).join(", ")}` : name;
}

/**
 * A service line's name with who did it, for the receipt: "Haircut" then "Stylist: Rahim" on the line under it
 * (`RECEIPT_SUB_LINE` parts the two; the receipt prints each part after the first as a sub-line, a printer of plain text
 * breaks the line there). Two lines of one service by two stylists stay apart when a receipt merges the same items.
 */
export const RECEIPT_SUB_LINE = "\n";

export function nameWithProvider(name: string, provider: { name: string } | null | undefined, label = "Stylist"): string {
  return provider?.name ? `${name}${RECEIPT_SUB_LINE}${label}: ${provider.name}` : name;
}

/** BT port wave 8: an option chosen on a restaurant line. */
export interface POSCartModifier {
  optionId: string;
  groupId: string;
  group: string;
  name: string;
  priceDelta: number;
}

export interface POSProduct {
  /** BT port wave 4: false = "cannot be sold on installments"; absent = unknown (the server decides). */
  installmentEligible?: boolean;
  _id: string;
  name: string;
  /** BT port wave 8: the modifier groups the product offers at the restaurant till, in order; absent elsewhere. */
  modifierGroups?: POSModifierGroup[];
  /** BT port wave 8 (posmic CG-07, CG-09, CG-35): what posmic's restaurant till reads. rst-t2: Posify fills the allergens, note and dietary flags at a restaurant shop (lib/pos/list-products.ts); menu windows and channel switch-offs none. */
  allergens?: string[];
  allergenNote?: string;
  dietary?: string[];
  menuWindows?: Array<{ days: number[]; start: string; end: string }>;
  menuTimeZone?: string;
  channelsOff?: string[];
  /** BT port wave 8: an electronics model's accessories (a later wave's); absent here. */
  model?: { accessories: number } | null;
  /** The pack size the product stores; absent, the till reads it off the name (productSize). */
  size?: string;
  kind: ProductKind;
  price: number;
  comparePrice?: number;
  /**
   * Customer groups' own prices for the product itself (lib/customers/group-pricing.ts),
   * carried so the till prices for a customer offline too; absent: none.
   */
  groupPrices?: ItemGroupPrice[];
  images: string[];
  sku?: string;
  barcode?: string;
  /** CRM 2 P43: the item's code inside a scale's label barcode; absent: none. */
  scaleCode?: string;
  /** On hand at the till's branch (the sum of the variants' when it has them). */
  stock: number;
  /**
   * G2: the other active stock-holding branches that hold some, most first.
   * Only on a tracked item the till's branch has none of; absent otherwise.
   */
  elsewhere?: POSStockElsewhere[];
  /** BT port wave 1 (pharmacy, posmic BT T1–T3): the medicine line, marks, look-alikes and cold storage; absent outside a pharmacy. */
  medicine?: {
    dosageForm: string | null;
    label: string;
    generics: string[];
    prescriptionRequired?: true;
    controlled?: true;
    highRisk?: true;
    lookAlikes?: string[];
    storage?: "refrigerated" | "frozen";
  };
  categoryId: string | null;
  unit: POSUnit;
  /** Posmic CG-37 (D-490): the packs a product without variants is sold in; absent: none (a variant carries its own). */
  packs?: POSPack[];
  variants: POSVariant[];
  options?: Array<{ _id: string; name: string; values: Array<{ _id: string; value: string }> }>;
  /** Stock policy (lib/products/stock-policy.ts): read stock through it, never compare the number. */
  trackStock: boolean;
  allowNegative: boolean;
  chargeTax: boolean;
  /** The effective tax group at the till's branch (product → category → branch → business), or null for tax-free. */
  taxGroupId: string | null;
  /**
   * A combo (docs/COMBO_PLAN.md §4.5): its parts and how many the branch can make. Its `price`
   * is one combo's price here, `stock` how many can be made (0 when none or unlimited: read
   * `combo.canMake`), and it has no tax group of its own: each part is taxed at its own.
   */
  combo?: POSCombo;
  /** CRM 2 P36: an item with serial numbers: the units on the till's branch's shelf (the offline catalogue only). */
  serials?: POSSerial[];
  /** CRM 2 P36 (X2-B): each unit sold names its serial; the till asks for one per unit. */
  trackSerials?: true;
  imeiSlots?: 1 | 2;
  /** CRM 2 P37 (X2-B): months of warranty from the sale, printed on the receipt. */
  warrantyMonths?: number;
  /** Posmic D-836: the brand's name, for the card menu's "Product details" (an auto parts shop's `tillFacts`); absent: none, or not read. */
  brand?: string;
  /** Gym & Club fixes (B6): the service sells a membership or a package plan, which needs a customer; absent: not a plan. */
  planKind?: "membership" | "package";
}

/** CRM 2 P36: one unit on the shelf, by its serial (IMEI) and a dual-SIM phone's second one. */
export interface POSSerial {
  serial: string;
  serial2?: string;
  variantId?: string;
}

/** One part of a combo as the till and the invoice form price it. */
export interface POSComboPart {
  productId: string;
  variantId: string | null;
  /** "Oil / 2 L" for a variant. */
  name: string;
  kind: ProductKind;
  /** Units in one combo. */
  qty: number;
  unit: POSUnit;
  /** One unit's list price at the branch. */
  price: number;
  /** On hand at the branch (0 when its stock is not kept). */
  stock: number;
  trackStock: boolean;
  allowNegative: boolean;
  chargeTax: boolean;
  taxGroupId: string | null;
  /** Still sold here: archived, a draft or off this branch's list stops the combo (P11). */
  sellable: boolean;
}

export interface POSCombo {
  priceMode: "fixed" | "percent_off";
  percentOff?: number;
  /** The parts bought separately, one combo's worth, at the branch's prices. */
  listTotal: number;
  /** Combos the branch's shelves allow; null when no part's stock limits it, 0 when a part is not sold. */
  canMake: number | null;
  items: POSComboPart[];
}

export interface POSCategory {
  _id: string;
  name: string;
  /** BT port wave 8: the colour posmic's restaurant till tints a category's items with; absent in Posify. */
  color?: string;
  slug: string;
  image?: string;
  /** A built-in icon's key (lib/catalog/category-icons.ts), worn instead of the image. */
  icon?: string;
  parentId: string | null;
}

export interface POSLineDiscount {
  type: "percent" | "amount";
  value: number;
}

export interface POSCartItem {
  id: string;
  productId: string;
  variantId?: string;
  kind: ProductKind;
  name: string;
  variantName?: string;
  /** The product's stored amount ("12 fl oz"); absent, the line reads it off the name (productSize). */
  size?: string;
  sku?: string;
  price: number;
  /** The catalogue's price for the attached customer (their group's), kept so an override shows as one. */
  listPrice: number;
  /** The branch's price before the customer's group price; absent on a line from before group pricing (= listPrice). */
  shelfPrice?: number;
  /** The item's customer group prices, so the line re-prices when the customer changes (offline too). */
  groupPrices?: ItemGroupPrice[];
  quantity: number;
  unit: POSUnit;
  image?: string;
  maxStock: number;
  lineDiscount?: POSLineDiscount;
  /** BT port wave 6: the package this line takes a use of (sold at no charge). */
  packageUse?: { packageId: string } | null;
  /** Gym & Club fixes (B6): the line sells a plan (POSProduct `planKind`): the sale needs a customer before the payment opens. */
  planKind?: "membership" | "package";
  /** The person whose service this line is (a salon's stylist, picked on the line): the commission person. */
  employeeId?: string | null;
  lineNote?: string;
  /** rst-t1 (posmic RST2, D-326): the options chosen on the line, their changes already in `price`; the sale sends their ids. */
  modifiers?: POSCartModifier[];
  taxGroupId: string | null;
  chargeTax: boolean;
  /** L1: a gift card line — a new card (optionally emailed) or a reload of one looked up. */
  giftCard?: { reloadCardId?: string; reloadLabel?: string; recipientEmail?: string };
  /**
   * A combo line (docs/COMBO_PLAN.md §4.5): `price` is one combo's, `quantity` whole combos,
   * `lineDiscount` a discount on top of its price (`pos.combo_discount`). Sold as its parts.
   */
  combo?: POSCartCombo;
  /** A line sold from a quotation (docs/QUOTATION_PLAN.md §4.6, P8): its quoted line, quantity and price. */
  quotation?: POSCartQuotedLine;
  /** CRM 2 P36 (X2-B): an item with serial numbers: one serial (IMEI) per unit, scanned or chosen. */
  trackSerials?: true;
  serials?: string[];
  /** CRM 2 P37 (X2-B): its warranty months, for the receipt printed before the server answers (offline). */
  warrantyMonths?: number;
  /** BT port wave 1 (grocery weights): weighed with its container; `quantity` is the net. */
  weight?: { gross: number; tare: number; tareSource: "product" | "manual" | "label" };
  /** BT port wave 2 (hardware): a typed charge's line (its system product, lib/invoice-charges/charge-products.ts). */
  charge?: { code: ChargeCode };
  /** BT port wave 2 (hardware): the cut pieces the line sells, their lengths its quantity. */
  pieces?: Array<{ id: string; code?: string; length: number }>;
  /**
   * Posmic CG-37 (D-490): the line is sold in this pack: `quantity` counts packs, `price`, `listPrice` and `shelfPrice` are
   * one pack's, `maxStock` whole packs. The sale sends its id; the server keeps the base unit.
   */
  pack?: POSCartPack;
  /** Posmic CG-37 (D-490): present on a line of an item sold in packs, whatever unit it is in now. */
  packing?: POSCartPacking;
}

/** The quotation line a cart line sells (lib/pos/quotation-cart.ts). */
export interface POSCartQuotedLine {
  /** `quotationLineId` on the sale. */
  lineId: string;
  /** The most the line sells: more is a separate line at today's price (P8). */
  qty: number;
  /** The quoted line's amount (net), which an amount off the whole is shared by (P10). */
  amount: number;
  /** The quoted price per unit as the shelf marks it. */
  price: number;
  /** True while the quoted price is taken (P1): the line keeps it and offers no price change. */
  locked: boolean;
  /** The quoted line discount while the quoted prices are taken; an amount is shared by the part sold. */
  discount?: POSLineDiscount;
}

/** The quotation the sale in progress is made from (docs/QUOTATION_PLAN.md §4.6). */
export interface POSSaleQuotation {
  id: string;
  number: string;
  revision: number;
  /** P1: the quoted prices, or today's (expired, or Settings → Quotations). */
  pricing: "quoted" | "today";
  customerName: string;
  validUntil: string;
  /** Every quoted line's amount: what an amount off the whole is shared by. */
  quotedAmount: number;
  /** The quotation's own sale discount, while the quoted prices are taken: it stays on the sale (P8). */
  discount: POSLineDiscount & { reason?: string; note?: string } | null;
  /** P4: `quotations.convert.warnings.<warning>`. */
  warnings: string[];
  /** The totals behind the `totalChanged` warning. */
  quotedTotal: number;
  todayTotal: number;
}

/** A combo on the cart: what one holds, at the prices and stock the catalogue gave. */
export interface POSCartCombo {
  comboId: string;
  priceMode: POSCombo["priceMode"];
  percentOff?: number;
  /** The parts bought separately, one combo's worth. */
  listTotal: number;
  items: POSComboPart[];
}

export interface POSCustomer {
  _id: string;
  name: string;
  phone?: string;
  email?: string;
  /** G2: their tax ID, printed on the receipt. */
  taxId?: string;
  taxExempt?: boolean;
  /** G7: the last business day their exemption holds; none: no end. */
  taxExemptUntil?: string | null;
  /** Their customer group and its price discount: the till prices for them (lib/customers/group-pricing.ts). */
  groupId?: string | null;
  groupName?: string | null;
  groupDiscountPercent?: number;
  /** CRM P8: the group's badge colour (none: grey). */
  groupColour?: BadgeColour | null;
  /** CRM P6, P7: their loyalty tier for the chip's badge; absent while loyalty is off. */
  tier?: TierView;
  /** CRM 2 P33: when their points expire (an ISO instant), for the chip; absent while they never do. */
  pointsExpireAt?: string;
  creditLimit?: number;
  due?: number;
  storeCredit?: number;
  loyaltyPoints?: number;
}

/** One tender as the tender dialog builds it. */
export interface POSTenderDraft {
  kind: TenderKind;
  amount: number;
  tendered?: number;
  reference?: string;
  meta?: Record<string, unknown>;
}

export interface POSReceiptLine {
  name: string;
  quantity: number;
  unit: string;
  price: number;
  amount: number;
  discount?: number;
  /** G11: the batches the units came from (an item kept by batch), printed under the line; `manufactured` only when known. */
  batches?: Array<{ number: string; expiry: string | null; manufactured?: string }>;
  /** A combo (P9): the line is the combo at its own price, its parts printed under it without prices. */
  parts?: POSReceiptPart[];
  /** CRM 2 P37 (X2-B): the units sold by serial (IMEI), each with its warranty's last day, printed under the line. */
  serials?: POSReceiptSerial[];
}

/** One unit on a receipt line: its serial, a dual-SIM phone's second IMEI, and its warranty's last day (YYYY-MM-DD). */
export interface POSReceiptSerial {
  serial: string;
  serial2?: string | null;
  warrantyUntil?: string | null;
}

/** One part under a combo's receipt line: what is in the bag, for the whole quantity. */
export interface POSReceiptPart {
  serials?: POSReceiptSerial[];
  name: string;
  quantity: number;
  /** The unit's symbol when it is not a plain count. */
  unit: string;
}

/** One rate's line under the totals (G11, G18). */
export interface ReceiptTaxLine {
  name: string;
  /** Percent; 0 for a fixed rate. */
  rate: number;
  /** A fixed rate's amount per unit (G4). */
  fixed?: number;
  /** What the rate was charged on. */
  taxable: number;
  tax: number;
}

/** What the receipt prints (browser or QZ), built from a completed sale. */
export interface ReceiptPrintPayload {
  number: string;
  soldAt: string | Date;
  /** BT port wave 8: the restaurant's order number (posmic CG-KP); a receipt carries it, the print reads it when it does. */
  orderNumber?: string;
  branchName?: string;
  registerName?: string;
  cashierName?: string;
  /** G12: the salesperson named on the sale. */
  salespersonName?: string;
  customerName?: string;
  /** G2: the customer's tax ID (VAT number, GSTIN), printed when Settings → Receipt shows tax numbers. */
  customerTaxId?: string;
  lines: POSReceiptLine[];
  subtotal: number;
  discount: number;
  tax: number;
  taxMode: "added" | "included" | "exempt";
  /** G11/G18: the tax rate by rate (name, percent or amount per unit, base, tax); they add up to `tax`. Absent on an exempt sale. */
  taxLines?: ReceiptTaxLine[];
  taxExemptReason?: string;
  rounding?: number;
  total: number;
  /**
   * CRM 2 P42: each automatic offer and what it took off, at shelf value; already in `discount`
   * (lib/pos/receipt-figures.ts). Printed as lines of their own with "You saved" under them.
   */
  offers?: Array<{ label: string; amount: number }>;
  payments: Array<{ label: string; amount: number }>;
  change: number;
  due?: number;
  dueKind?: SaleDueKind | null;
  /** Extra lines a module adds (L1: points earned, card balance). */
  extraLines?: Array<{ label: string; value: string }>;
  /** The provisional number, when the sale was taken offline. */
  localReceiptNumber?: string;
  /**
   * v1.1 (W5-T2): the table a restaurant sale was made on, as the business calls it ("T4"), from the sale's detail
   * (lib/pos/sale-table.ts); the receipt prints it after "Table" unless Settings → Receipt turns it off. Absent: no table
   * (a counter sale, and every sale queued offline: a table's order is paid online only).
   */
  tableName?: string;
}

export interface POSCompletedSale {
  _id: string;
  number: string;
  total: number;
  itemCount: number;
  change: number;
  due: number;
  dueKind: SaleDueKind | null;
  /** The server has the sale. False for one queued offline, whose `_id` is its provisional number. */
  synced: boolean;
  customerEmail?: string;
  customerPhone?: string;
  receipt: ReceiptPrintPayload;
  /** The drawer the cash went into, for the sale-complete screen. */
  cashTendered: boolean;
}

/** The settings the POS page hands the terminal (server-resolved, per seat). */
export interface POSSettings {
  currency: string;
  locale: string;
  /** BT port wave 8: the restaurant till's rights (the seat's `restaurant.waive_service_charge` and `restaurant.waive_fees`), set by /pos/tables. Tips are not ported. */
  canWaiveServiceCharge?: boolean;
  canWaiveFees?: boolean;
  canPayTips?: boolean;
  /** BT port wave 8: posmic's receipt QR (a digital receipt page); not in Posify. */
  receiptQr?: { handle?: string | null; enabled: boolean } | null;
  businessName: string;
  tenderKinds: TenderKindMeta[];
  /** Switched on in Settings → Payments; Gift card only while cards are taken as payment (R4). */
  enabledTenders: TenderKind[];
  /** BT port wave 4: the shop sells on installments (the electronics_installments type): the payment dialog offers the step. */
  installments?: boolean;
  /** R4: Settings → Gift cards "Sell and reload gift cards". */
  sellGiftCards: boolean;
  /** CRM §4.10: Settings → Marketing "Coupons": the till offers "Apply coupon" (online only). Absent: off. */
  coupons?: boolean;
  allowDeposits: boolean;
  cashRounding: { increment: number; mode: "nearest" | "up" | "down" };
  requireOpenRegister: boolean;
  /** Shift R2: the notes and coins a drawer is counted in, largest first; empty takes one figure. */
  cashDenominations: number[];
  openCashDrawer: boolean;
  discountCapPercent: number;
  /** Roles review 11: the seat's role limits (lib/access/role-limits.ts); absent on a page cached before them. */
  tillLimits?: TillLimits;
  /** Roles review 10: online, what the seat may not do alone is offered and a manager's PIN approves it. */
  managerApproves?: boolean;
  /** BT port wave 1: Settings → POS "Weighing tare" (a line weighed with its container) and "Gift receipts". */
  weighingTare?: boolean;
  /** BT port wave 1: the shop is a fashion shop (the till's size grid) or a pharmacy (medicine lines, alternatives). */
  fashionSizing?: boolean;
  medicines?: boolean;
  /**
   * Posmic D-836: the card menu offers a product's details: an electronics shop (`electronics.devices`) or, 2026-12-12, an auto
   * parts shop (`autoparts.vehicles`). `productFacts` says which facts (lib/products/product-profile-facts.ts `TILL_FACTS`).
   */
  devices?: boolean;
  productFacts?: ProductFactsKind;
  giftReceipts?: boolean;
  /** BT T3 Fashion (posmic D-767): Settings → Inventory "RFID": the till reads a pad's tags into the sale and the sale deactivates them. */
  rfid?: boolean;
  /** Settings → POS "Products shown at the POS": the most one view shows as it is scrolled; 0 or absent shows them all. */
  gridProducts?: number;
  offlineHours: number;
  idleLockMinutes: number;
  printedReceipts: boolean;
  /** G12: Settings → POS "Salesperson on each sale". */
  salespersonMode: "off" | "optional" | "required";
  sounds: { enabled: boolean; volume: number; addToCart: boolean; payment: boolean; orderComplete: boolean; error: boolean };
  pricesIncludeTax: boolean;
  exemptReasons: string[];
  /** G6: only a listed reason is taken for selling tax-free (when the list has any). Absent: free text too. */
  exemptReasonsOnly?: boolean;
  /** G6: the seat may sell tax-free on request (`pos.discount`, or `pos.tax_exempt` when Settings → Tax asks). Absent: `canApplyDiscounts`. */
  canSellTaxFree?: boolean;
  cashierId: string;
  cashierName?: string;
  cashierSwitched: boolean;
  canApplyDiscounts: boolean;
  /**
   * `pos.combo_discount` (docs/COMBO_PLAN.md P12): the seat's own key, never offered for a manager's
   * approval. Without it a combo line takes no discount and a sale discount leaves combos out.
   */
  canDiscountCombos?: boolean;
  canOverridePrice: boolean;
  canVoid: boolean;
  canReturn: boolean;
  canSellOnCredit: boolean;
  /** G11: `pos.sell_expired` — may sell from an expired batch after confirming. */
  canSellExpired: boolean;
  canMoveCash: boolean;
  canOpenRegister: boolean;
  canCloseRegister: boolean;
  /** Shift R4: Settings → POS "Blind close". */
  blindClose: boolean;
  /** Shift R4: false while Settings → POS "Blind close" is on and this seat lacks `pos.view_expected_cash`. */
  canSeeExpectedCash: boolean;
  canApproveVariance: boolean;
  /** Shift R4: a close off by more than this needs approval; 0: none. */
  varianceApprovalLimit: number;
  /** Shift R6: the float a shift starts from when nothing was left (0: none), and the most it opens with without a note (0: no limit). */
  defaultFloat: number;
  maxFloat: number;
  receiptChannels: { email: boolean; sms: boolean };
  /** Settings → POS: the Aisle layout's promotion banners, in order; absent on an older cached page. */
  adImages?: string[];
  /**
   * docs/QUOTATION_PLAN.md §4.6: Settings → Quotations is on and the seat may sell one
   * (`quotations.convert` with `sales.create`). Absent on an older cached page: off.
   */
  canOpenQuotations?: boolean;
  /** Settings → Quotations is on (the seat's own right is `canOpenQuotations`). */
  quotationsOn?: boolean;
  /** Hotel T5: Settings → Kiosks takes orders (`pos.kiosk.enabled`); false hides the till's Kiosk orders. Absent on an older cached page: shown. */
  kioskOn?: boolean;
  /** The quotation numbers' prefix (Settings → Numbering), which the till's scanner knows them by. */
  quotationPrefix?: string;
  /** HRM (docs/HRM_PLAN.md §4.3): HR is switched on, so the till shows its time clock. Absent on an older cached page: off. */
  timeClock?: boolean;
  /** v1.1 (W5-T1): Settings → Restaurant as the till reads it. Absent on an older cached page: no restaurant. */
  restaurant?: POSRestaurantSettings;
  /** D-820 (posify port): a hotel shop and a seat that reads the front desk: what it may do on the till's rooms (the Rooms | Counter switch). Null or absent: no rooms. */
  hotel?: HotelCan | null;
}

/** v1.1 (W5-T1): what the till reads of Settings → Restaurant (lib/pos/build-pos-settings.ts `tillRestaurantOf`). */
export interface POSRestaurantSettings {
  /** The restaurant is switched on: the kitchen's sold-out marks hold at the counter too. */
  on: boolean;
  /** On, and this seat takes tables' orders (`restaurant.tables`): the Tables | Counter switch shows. */
  tables: boolean;
  /** The screen the till opens on. */
  tillStart: "tables" | "counter";
  /** A new table's order asks how many guests sit at it. */
  askGuests: boolean;
  /** A tap on a busy table opens its order instead of its panel. */
  tapOpensOrder: boolean;
}

export type CustomerMode = "search" | "create";

/**
 * Posmic CG-37 (D-490): a pack the item is sold in at the till (a carton of 24): its unit, how many of the item's own unit it
 * holds, its barcode and its own price (absent: the item's price for the customer × factor, as till-core's `packUnitPrice` and
 * the server work it out).
 */
export interface POSPack {
  id: string;
  unitId: string;
  name: string;
  symbol: string;
  decimals: number;
  factor: number;
  barcode?: string | null;
  price?: number | null;
}

/** Posmic CG-37 (D-490): a cart line sold in a pack: the line's `quantity`, `price` and `listPrice` are the pack's. */
export interface POSCartPack {
  id: string;
  name: string;
  symbol: string;
  decimals: number;
  factor: number;
  /** The pack's own price; absent: the item's price for the customer × factor. */
  price?: number | null;
}

/**
 * Posmic CG-37 (D-490): the item's own unit beside a line of an item sold in packs, so the line can change unit and be
 * re-priced for a customer: the packs it is sold in, its unit, its shelf price and how many units the till may sell, all in
 * the item's own unit.
 */
export interface POSCartPacking {
  choices: POSPack[];
  unit: POSUnit;
  shelfPrice: number;
  maxStock: number;
}
