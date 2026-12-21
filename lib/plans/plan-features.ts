/**
 * PB-01 (D-376): whether a plan feature is on for the business, by the shell's `features`. A shell from
 * before the features (or a test's) names none: every feature is then on, as the API decides it anyway
 * (403 MODULE_DISABLED with `details.feature` for one the plan lacks). Pure.
 */
export function planFeatureOn(features: readonly string[] | undefined | null, feature: string): boolean {
  return features === undefined || features === null || features.includes(feature);
}

/** The keys the till and the restaurant's screens ask about. */
export const PLAN_FEATURE = {
  tableService: "restaurant.table_service",
  kitchenDisplay: "restaurant.kitchen_display",
  bookings: "restaurant.bookings",
  tips: "restaurant.tips",
  /** CG-34 (D-468): ordering at a table by its QR code, and the guests' calls. */
  qrOrdering: "restaurant.qr_ordering",
  /** CG-35 (D-469): delivery orders, pickups taken ahead and orders for later. */
  delivery: "restaurant.delivery",
  giftCards: "sales.gift_cards",
  loyalty: "sales.loyalty",
  storeCredit: "sales.store_credit",
  /** posify-cloud (SP-B, D-503): a business's own online payments (SP-A's PayMate, D-502): the till's QR. */
  onlinePayments: "payments.online",
  /** CG3 (IN16): selling on installments; the till's payment dialog loads its offer only where the plan has it (D-565). */
  installments: "sales.installments",
  /** CG3 W3-T11 (COM-CO9): head office's locks on a franchise company's product and price fields. */
  franchise: "accounting.franchise",
} as const;
