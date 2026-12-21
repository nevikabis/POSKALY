/**
 * Settings for a food-service shop (restaurant, café, quick service): the parts of Settings → Point of sale and Payments that
 * belong to another trade (electronics' trade-in, warranty cards and repair jobs, a grocer's scale and tare, a wholesaler's
 * trade types, credit and B2B portal) leave its pages. A part left out still shows while it is on, so the owner can turn it
 * off. Only what the pages show: the settings, their defaults and the API are unchanged. Settings → Inventory's switches for
 * these types are lib/settings/inventory-switches-by-type.ts.
 *
 * The types are lib/business-type/catalogue.ts `FOOD_SERVICE_TYPES`, kept here so the settings pages do not load the catalogue
 * and its presets.
 */

export const FOOD_SERVICE_SETTINGS_TYPES: readonly string[] = ["restaurant", "cafe", "quick_service"];

/** Whether the business type is a restaurant, a café or a quick-service shop. */
export function isFoodServiceType(industry: string | undefined): boolean {
  return industry !== undefined && FOOD_SERVICE_SETTINGS_TYPES.includes(industry);
}

/**
 * The `pos.<key>` switches of Settings → Point of sale's Features card a food-service shop has no use for. Kept: cross-sell
 * suggestions, the price floor, memberships and packages.
 */
const FOOD_SERVICE_HIDDEN_POS_SWITCHES: readonly string[] = [
  "weighingTare",
  "giftReceipts",
  "warrantyCards",
  "serviceJobs",
  "installments",
  "priceLists",
  "b2bPortal",
  "tradeTypes",
  "creditHold",
  "creditNotes",
];

/** 2026-12-10: a pharmacy's POS Features card leaves out the other trades' switches the same way. */
const PHARMACY_HIDDEN_POS_SWITCHES: readonly string[] = ["weighingTare", "giftReceipts", "warrantyCards", "serviceJobs", "b2bPortal", "tradeTypes"];

/**
 * 2026-12-10: a fashion shop's POS Features card leaves out the grocer's scale, the electronics shop's warranty cards and repair
 * jobs the same way. Kept: gift receipts (on for a fashion shop), cross-sell, the price floor, price lists, memberships, trade
 * types and credit for the shops it supplies.
 */
const FASHION_HIDDEN_POS_SWITCHES: readonly string[] = ["weighingTare", "warrantyCards", "serviceJobs"];

/**
 * 2026-12-10: an electronics shop's POS Features card leaves out the grocer's tare, the fashion shop's gift receipts and the
 * wholesaler's B2B portal the same way. Kept: warranty cards, repair jobs, installments, cross-sell, the price floor, price lists,
 * memberships, trade types and credit for the dealers it supplies.
 */
const ELECTRONICS_HIDDEN_POS_SWITCHES: readonly string[] = ["weighingTare", "giftReceipts", "b2bPortal"];

/**
 * 2026-12-12: a hardware shop's POS Features card leaves out the fashion shop's gift receipts, the electronics shop's warranty
 * cards and repair jobs and the wholesaler's B2B portal the same way. Kept: weighing tare (nails and rods sold by weight, its
 * weigh slips), cross-sell, the price floor, price lists, memberships, trade types, credit hold and credit notes for its
 * contractors.
 */
const HARDWARE_HIDDEN_POS_SWITCHES: readonly string[] = ["giftReceipts", "warrantyCards", "serviceJobs", "b2bPortal"];

/**
 * 2026-12-12: a wholesaler's POS Features card leaves out the grocer's tare, the fashion shop's gift receipts, the electronics
 * shop's warranty cards and repair jobs and the gym's memberships the same way: it sells by the carton to trade customers. Kept:
 * price lists, the B2B portal, trade types, credit hold, credit and debit notes, the price floor and cross-sell.
 */
const WHOLESALE_HIDDEN_POS_SWITCHES: readonly string[] = ["weighingTare", "giftReceipts", "warrantyCards", "serviceJobs", "memberships"];

/**
 * 2026-12-12: an auto parts shop's POS Features card leaves out the grocer's tare, the fashion shop's gift receipts, the
 * wholesaler's B2B portal and the gym's memberships the same way. Kept: warranty cards (batteries and tyres), repair jobs,
 * cross-sell, the price floor, price lists, trade types, credit hold and credit notes for its garages and fleets.
 */
const AUTO_PARTS_HIDDEN_POS_SWITCHES: readonly string[] = ["weighingTare", "giftReceipts", "b2bPortal", "memberships"];

/**
 * 2026-12-13: a general shop's POS Features card leaves out the electronics shop's repair jobs, the wholesaler's B2B portal and
 * trade types and the gym's memberships the same way. Kept: weighing tare (loose goods by weight), gift receipts, warranty cards
 * (small appliances), cross-sell, the price floor, price lists, credit hold and credit notes.
 */
const GENERAL_RETAIL_HIDDEN_POS_SWITCHES: readonly string[] = ["serviceJobs", "b2bPortal", "tradeTypes", "memberships"];

/**
 * 2026-12-13: a grocery's POS Features card leaves out the fashion shop's gift receipts, the electronics shop's warranty cards
 * and repair jobs, the wholesaler's B2B portal and trade types and the gym's memberships the same way. Kept: weighing tare (on
 * for a grocery), cross-sell, the price floor, price lists, credit hold and credit notes (its customers' running accounts).
 */
const GROCERY_HIDDEN_POS_SWITCHES: readonly string[] = ["giftReceipts", "warrantyCards", "serviceJobs", "b2bPortal", "tradeTypes", "memberships"];

/** The electronics types: the shop and the retired Electronics with installments. */
export const ELECTRONICS_SETTINGS_TYPES: readonly string[] = ["electronics", "electronics_installments"];

/** Whether the business type is an electronics shop. */
export function isElectronicsType(industry: string | undefined): boolean {
  return industry !== undefined && ELECTRONICS_SETTINGS_TYPES.includes(industry);
}

/** Whether the POS Features card leaves a switch out for this business type: never while it is on. */
export function posSwitchHiddenForType(industry: string | undefined, key: string, on: boolean): boolean {
  if (on) return false;
  if (industry === "pharmacy") return PHARMACY_HIDDEN_POS_SWITCHES.includes(key);
  if (industry === "fashion") return FASHION_HIDDEN_POS_SWITCHES.includes(key);
  if (isElectronicsType(industry)) return ELECTRONICS_HIDDEN_POS_SWITCHES.includes(key);
  if (industry === "hardware") return HARDWARE_HIDDEN_POS_SWITCHES.includes(key);
  if (industry === "wholesale") return WHOLESALE_HIDDEN_POS_SWITCHES.includes(key);
  if (industry === "auto_parts") return AUTO_PARTS_HIDDEN_POS_SWITCHES.includes(key);
  if (industry === "general_retail") return GENERAL_RETAIL_HIDDEN_POS_SWITCHES.includes(key);
  if (industry === "grocery") return GROCERY_HIDDEN_POS_SWITCHES.includes(key);
  return isFoodServiceType(industry) && FOOD_SERVICE_HIDDEN_POS_SWITCHES.includes(key);
}

/**
 * Whether the type's pages leave out a grocer's scale barcodes and an electronics shop's trade-in while they are off: also a
 * wholesaler's (2026-12-12: it sells cartons, bags and pallets by count, and takes no trade-in), and an auto parts shop's
 * (2026-12-12: an auto parts shop sells parts by count and takes old cores back as a core deposit, not as trade-in).
 */
export function hidesScaleAndTradeIn(industry: string | undefined): boolean {
  return industry === "pharmacy" || industry === "wholesale" || industry === "auto_parts" || isFoodServiceType(industry);
}

/**
 * 2026-12-12: whether Settings → Payments leaves out the electronics shop's trade-in while it is off: also a hardware shop's (it
 * keeps the scale barcodes, for what it sells by weight), and a general shop's and a grocery's (2026-12-13: the same, for their
 * loose goods).
 */
export function hidesTradeIn(industry: string | undefined): boolean {
  return hidesScaleAndTradeIn(industry) || industry === "hardware" || industry === "general_retail" || industry === "grocery";
}

/** Whether the type's pages leave out a grocer's scale barcodes while they are off: also an electronics shop's (it keeps trade-in). */
export function hidesScaleBarcodes(industry: string | undefined): boolean {
  return hidesScaleAndTradeIn(industry) || isElectronicsType(industry);
}
