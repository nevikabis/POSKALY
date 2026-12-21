import { hasPermission } from "@/lib/access/permissions";
import { parseNumberRange } from "@/lib/filters/number-range";
import type { NavFeature } from "@/lib/navigation/nav";
import type { ReportPreset } from "@/lib/reports/report-period";

/**
 * Every report the hub offers (PLAN §2.1 Reports, §4.8), as data: its URL
 * key, the group (one page each), who may read it, and which filters its
 * toolbar shows. The pages, the one report route, the hub, the nav and the
 * permission test all read this list, so a report cannot be reachable by one
 * path and refused by another.
 *
 * Runtime-free.
 */

// The staff reports moved into sales (2026-10-20); `/reports/staff` redirects there.
// HRM (docs/HRM_PLAN.md §4.16): the HR reports are "hr", never "staff" (that name redirects to sales).
export const REPORT_GROUPS = ["sales", "registers", "inventory", "purchasing", "profit", "finance", "loyalty", "hr", "hotel", "catering"] as const;
export type ReportGroup = (typeof REPORT_GROUPS)[number];

export const REPORT_KEYS = [
  "hotel-payments-by-method",
  "hotel-revenue-split",
  "hotel-open-folios",
  "hotel-agent-commissions",
  "hotel-night-audits",
  "hotel-guest-history",
  // Posmic D-844: the service charge the final bills took (Money → Hotel money).
  "hotel-service-charge",
  // Posmic D-847 (a hotel's Reports tab): the manager's day report, the nights ahead, the business mix, the guest register, deposits held, minibar.
  "hotel-manager-flash",
  "hotel-forecast",
  "hotel-booking-sources",
  "hotel-room-type-performance",
  "hotel-in-house-guests",
  "hotel-deposits-held",
  "hotel-minibar",
  // Posmic D-790 (d71427c3e): the PMS reports through the report path (screen, CSV, PDF, Excel): occupancy, ADR and RevPAR by
  // night; no-shows and cancellations; housekeeping by housekeeper; rooms out of order; the folio reconciliation.
  "hotel-occupancy",
  "hotel-movement",
  "hotel-housekeeping",
  "hotel-out-of-order",
  "hotel-folio-reconciliation",
  // Catering port (posmic BT Catering C4, D-808): the catering reports.
  "catering-upcoming-events",
  "catering-instalments-due",
  "catering-revenue",
  "catering-event-margin",
  "catering-equipment-out",
  "sales-by-day",
  "sales-by-month",
  "sales-by-hour",
  "sales-by-product",
  "sales-by-category",
  "sales-by-brand",
  "sales-by-customer",
  "sales-by-customer-group",
  "sales-by-register",
  "sales-by-branch",
  "sales-by-tender",
  "sales-discounts",
  "coupons",
  "feedback",
  "promotions",
  "trending-products",
  "combo-sales",
  "kiosk-orders",
  "quotations",
  "sales-by-staff",
  "sales-by-salesperson",
  // A salon's services by who did them, and every person's commission (appointments module on).
  "sales-by-provider",
  "commission-by-staff",
  "register-sessions",
  "stock-on-hand",
  "stock-valuation",
  "stock-movements",
  "stock-adjustments",
  "low-stock",
  "oversold-items",
  "dead-stock",
  // BT T3 Fashion (posmic CG-02, D-457): how long the stock on hand has waited, in 30-day bands.
  "stock-aging",
  "opening-stock",
  "stock-batches",
  // BT port wave 1 (fashion; sell-through is every shop's).
  "broken-sizes",
  "sell-through",
  "sales-by-size",
  "sales-by-attribute",
  // BT T3 Fashion (posmic D-767): each active collection against its targets (Settings → Inventory "Collections").
  "collection-performance",
  "purchases-by-supplier",
  "purchases-by-product",
  "outstanding-bills",
  "supplier-payments",
  "profit-by-product",
  "profit-by-group",
  "profit-by-period",
  "purchase-and-sale",
  "party-summary",
  "receivables-aging",
  "payables-aging",
  "customer-receipts",
  "customer-statement",
  "supplier-statement",
  "loyalty",
  "loyalty-by-customer",
  "loyalty-by-tier",
  "loyalty-by-branch",
  "gift-cards",
  "hr-attendance-summary",
  "hr-time-entries",
  "hr-late-absence",
  "hr-overtime",
  "hr-roster-vs-actual",
  "hr-leave-balances",
  "hr-leave-taken",
  "hr-headcount",
  "hr-labour-vs-sales",
  "hr-advances",
  "hr-payroll-summary",
  "hr-payroll-items",
  "hr-labour-cost",
  // HRM2 W3-A (docs/HRM2_PLAN.md §4.21): each behind its own feature switch.
  "hr-late-deductions",
  "hr-variable-pay",
  "hr-tax-withheld",
  "hr-provident-fund",
  "hr-gratuity-liability",
  "hr-pay-changes",
  "hr-expense-claims",
  "hr-probation-due",
  "hr-training-compliance",
  "hr-recruitment-pipeline",
  "hr-appraisal-results",
  "hr-staffing",
  // --- rst-t5 --- the restaurant's reports (Posmic CG-03, CG-35, CG-47), a restaurant-type shop's alone.
  "table-turns",
  "covers",
  "kitchen-times",
  "waiter-sales",
  "sales-by-channel",
  "delivery-times",
  // --- end rst-t5 ---
] as const;
export type ReportKey = (typeof REPORT_KEYS)[number];

/** A choice a report's toolbar offers besides the period and the branch. */
export interface ReportOption {
  key: string;
  values: readonly string[];
  /** The first value when the URL names none. */
  fallback: string;
  /** Offered only while this part is switched on; off, the report reads its fallback (HRM2: the bonus run filter). */
  feature?: NavFeature;
  /** "range": two typed numbers, `min_max` (lib/filters/number-range.ts), not one of `values`. */
  kind?: "range";
}

export interface ReportEntry {
  key: ReportKey;
  group: ReportGroup;
  /** Who may read it. A list is any of them unless `permissionMode` is "all". */
  permission: string | readonly string[];
  permissionMode?: "any" | "all";
  /** Reads a period (else "as of now"). */
  period: boolean;
  /** Without a period: can be read as of a past day (`asOf=YYYY-MM-DD`; R7), else today. */
  asOf?: boolean;
  defaultPeriod?: ReportPreset;
  /** Can be narrowed to one branch. */
  location: boolean;
  options?: readonly ReportOption[];
  /** Reads one customer or supplier (`party=<id>`), reached from an aging row. */
  party?: "customer" | "supplier";
  /** Draw the rows as a chart above the table: the column on the x axis and the ones drawn. */
  chart?: { x: string; y: readonly string[] };
  /** The files lay out wide (many columns). */
  landscape?: boolean;
  /** Belongs to a part the business can switch off (lib/navigation/nav-features.ts): gone while it is. */
  feature?: NavFeature;
  /**
   * Posmic D-847: another business's report a hotel has no use for: the hub and the group's tabs leave it out for a hotel
   * (`notHotel` among the hidden parts, `withoutHotelHidden`). Its address still opens, as before.
   */
  notForHotel?: boolean;
}

const SALES = "reports.sales";
/**
 * The loyalty points reports (G12 of the 2026-10-19 loyalty audit, owner's
 * choice): `loyalty.manage` opens them on its own, for someone who looks
 * after the programme without the other sales reports; `reports.sales`
 * still opens them too.
 */
const LOYALTY_POINTS = [SALES, "loyalty.manage"] as const;
/** HRM §4.16: `reports.hr`; the advances and the payroll reports need `hr.view_pay` too, and labour against sales shows its cost only with it. */
const HR = "reports.hr";
const HR_PAY = [HR, "hr.view_pay"] as const;
/**
 * HRM2 (docs/HRM2_PLAN.md §4.21): the bonus runs are the payroll reports read
 * by the run's kind, a choice offered only while bonus runs are switched on.
 */
const RUN_KIND: ReportOption = { key: "runKind", values: ["all", "regular", "bonus"], fallback: "all", feature: "hr:bonus" };

export const REPORTS: readonly ReportEntry[] = [
  // Posmic D-847: the manager's day report and the nights ahead first.
  { key: "hotel-manager-flash", group: "hotel", permission: "hotel.reports", period: true, defaultPeriod: "today", location: true, landscape: true, feature: "bt:hotel.pms" },
  { key: "hotel-forecast", group: "hotel", permission: "hotel.reports", period: false, location: true, options: [{ key: "horizon", values: ["7", "14", "30", "60", "90"], fallback: "30" }], chart: { x: "night", y: ["occupancyPercent"] }, landscape: true, feature: "bt:hotel.pms" },
  { key: "hotel-payments-by-method", group: "hotel", permission: "hotel.reports", period: true, defaultPeriod: "today", location: true, feature: "bt:hotel.pms" },
  { key: "hotel-revenue-split", group: "hotel", permission: "hotel.reports", period: true, defaultPeriod: "this_month", location: true, feature: "bt:hotel.pms" },
  { key: "hotel-open-folios", group: "hotel", permission: "hotel.reports", period: false, location: true, landscape: true, feature: "bt:hotel.pms" },
  { key: "hotel-agent-commissions", group: "hotel", permission: "hotel.reports", period: true, defaultPeriod: "this_month", location: true, landscape: true, feature: "bt:hotel.pms" },
  { key: "hotel-night-audits", group: "hotel", permission: "hotel.reports", period: true, defaultPeriod: "last_30_days", location: false, landscape: true, feature: "bt:hotel.pms" },
  { key: "hotel-guest-history", group: "hotel", permission: "hotel.reports", period: true, defaultPeriod: "this_month", location: true, landscape: true, feature: "bt:hotel.pms" },
  // Posmic D-844: the service charge by the day the folios were billed.
  { key: "hotel-service-charge", group: "hotel", permission: "hotel.reports", period: true, defaultPeriod: "this_month", location: true, chart: { x: "day", y: ["serviceCharge"] }, feature: "bt:hotel.pms" },
  // Posmic D-847: where the bookings came from, the room types and rate plans, the guests in house, deposits held, the minibar.
  { key: "hotel-booking-sources", group: "hotel", permission: "hotel.reports", period: true, defaultPeriod: "this_month", location: true, options: [{ key: "groupBy", values: ["source", "agent"], fallback: "source" }], landscape: true, feature: "bt:hotel.pms" },
  { key: "hotel-room-type-performance", group: "hotel", permission: "hotel.reports", period: true, defaultPeriod: "this_month", location: true, options: [{ key: "groupBy", values: ["roomType", "ratePlan", "mealPlan"], fallback: "roomType" }], landscape: true, feature: "bt:hotel.pms" },
  { key: "hotel-in-house-guests", group: "hotel", permission: "hotel.reports", period: false, location: true, options: [{ key: "guests", values: ["all", "foreign"], fallback: "all" }], landscape: true, feature: "bt:hotel.pms" },
  { key: "hotel-deposits-held", group: "hotel", permission: "hotel.reports", period: false, location: true, landscape: true, feature: "bt:hotel.pms" },
  { key: "hotel-minibar", group: "hotel", permission: "hotel.reports", period: true, defaultPeriod: "this_month", location: true, feature: "bt:hotel.pms" },
  // Posmic D-790 (d71427c3e): the five PMS reports, in the Hotel group (HC-17); at most 366 nights (a longer period reads its last 366).
  { key: "hotel-occupancy", group: "hotel", permission: "hotel.reports", period: true, defaultPeriod: "this_month", location: true, chart: { x: "night", y: ["occupancyPercent"] }, landscape: true, feature: "bt:hotel.pms" },
  { key: "hotel-movement", group: "hotel", permission: "hotel.reports", period: true, defaultPeriod: "this_month", location: true, landscape: true, feature: "bt:hotel.pms" },
  { key: "hotel-housekeeping", group: "hotel", permission: "hotel.reports", period: true, defaultPeriod: "this_month", location: true, feature: "bt:hotel.pms" },
  { key: "hotel-out-of-order", group: "hotel", permission: "hotel.reports", period: true, defaultPeriod: "this_month", location: true, feature: "bt:hotel.pms" },
  { key: "hotel-folio-reconciliation", group: "hotel", permission: "hotel.reports", period: true, defaultPeriod: "this_month", location: true, landscape: true, feature: "bt:hotel.pms" },
  // Catering port (posmic BT Catering C4, D-808): a catering shop's alone (`bt:catering.events`; posmic's plan feature `catering`).
  { key: "catering-upcoming-events", group: "catering", permission: "catering.reports", period: true, defaultPeriod: "this_month", location: true, landscape: true, feature: "bt:catering.events" },
  { key: "catering-instalments-due", group: "catering", permission: ["catering.reports", "catering.payments"], period: true, defaultPeriod: "this_month", location: true, landscape: true, feature: "bt:catering.events" },
  { key: "catering-revenue", group: "catering", permission: "catering.reports", period: true, defaultPeriod: "this_year", location: true, options: [{ key: "groupBy", values: ["month", "package"], fallback: "month" }], chart: { x: "month", y: ["cateringRevenue"] }, feature: "bt:catering.events" },
  { key: "catering-event-margin", group: "catering", permission: "catering.reports", period: true, defaultPeriod: "this_month", location: true, landscape: true, feature: "bt:catering.events" },
  { key: "catering-equipment-out", group: "catering", permission: ["catering.reports", "catering.logistics"], period: false, location: true, options: [{ key: "equipmentShow", values: ["all", "overdue"], fallback: "all" }], landscape: true, feature: "bt:catering.logistics" },
  { key: "sales-by-day", group: "sales", permission: SALES, period: true, location: true, chart: { x: "day", y: ["collected"] }, landscape: true },
  { key: "sales-by-month", group: "sales", permission: SALES, period: true, defaultPeriod: "this_year", location: true, chart: { x: "month", y: ["collected"] }, landscape: true },
  { key: "sales-by-hour", group: "sales", permission: SALES, period: true, location: true, chart: { x: "hour", y: ["collected"] }, landscape: true },
  { key: "sales-by-product", group: "sales", permission: SALES, period: true, location: true, landscape: true },
  { key: "sales-by-category", group: "sales", permission: SALES, period: true, location: true, landscape: true },
  // Posmic D-847: a hotel sells no brands.
  { key: "sales-by-brand", group: "sales", permission: SALES, period: true, location: true, landscape: true, notForHotel: true },
  { key: "sales-by-customer", group: "sales", permission: SALES, period: true, location: true, landscape: true },
  { key: "sales-by-customer-group", group: "sales", permission: SALES, period: true, location: true, landscape: true },
  { key: "sales-by-register", group: "sales", permission: SALES, period: true, location: true, landscape: true },
  { key: "sales-by-branch", group: "sales", permission: SALES, period: true, location: true, landscape: true },
  // On the sales page since 2026-10-20, still behind their own key: what each person sold.
  { key: "sales-by-staff", group: "sales", permission: "reports.staff", period: true, location: true, landscape: true },
  { key: "sales-by-salesperson", group: "sales", permission: "reports.staff", period: true, defaultPeriod: "this_month", location: true, landscape: true },
  // Per stylist (the till line's provider, the appointment's person); per person, what the pay run pays as commission.
  // Both held to the appointments module: every other business type's hub leaves them out.
  { key: "sales-by-provider", group: "sales", permission: "reports.staff", period: true, defaultPeriod: "this_month", location: true, landscape: true, feature: "bt:appointments.booking" },
  { key: "commission-by-staff", group: "sales", permission: "reports.staff", period: true, defaultPeriod: "this_month", location: true, landscape: true, feature: "bt:appointments.booking" },
  { key: "sales-by-tender", group: "sales", permission: SALES, period: true, location: true },
  {
    key: "sales-discounts",
    group: "sales",
    permission: SALES,
    period: true,
    location: true,
    options: [{ key: "groupBy", values: ["staff", "product", "customer", "location", "day", "source"], fallback: "staff" }],
    landscape: true,
  },
  // CRM §4.10: each coupon's uses, discount and sales; gone while coupons are switched off.
  { key: "coupons", group: "sales", permission: SALES, period: true, defaultPeriod: "this_month", location: true, landscape: true, feature: "coupons" },
  // CRM 2 P47: customers' ratings by branch, cashier or week; the answers stay when the asking is switched off.
  {
    key: "feedback",
    group: "sales",
    permission: SALES,
    period: true,
    defaultPeriod: "this_month",
    location: true,
    options: [{ key: "groupBy", values: ["location", "staff", "week"], fallback: "location" }],
  },
  // CRM 2 P42: each automatic offer's sales, items and what it took off; gone while promotions are switched off.
  { key: "promotions", group: "sales", permission: SALES, period: true, defaultPeriod: "this_month", location: true, landscape: true, feature: "promotions" },
  {
    key: "trending-products",
    group: "sales",
    permission: SALES,
    period: true,
    defaultPeriod: "last_30_days",
    location: true,
    options: [
      { key: "rankBy", values: ["net", "qty"], fallback: "net" },
      { key: "top", values: ["10", "20", "50"], fallback: "20" },
    ],
    chart: { x: "item", y: ["net", "previousNet"] },
    landscape: true,
  },
  // docs/COMBO_PLAN.md §6 Phase 4A: each combo, its saving and its margin (the item reports count its parts).
  { key: "combo-sales", group: "sales", permission: SALES, period: true, defaultPeriod: "this_month", location: true, landscape: true },
  // Kiosk orders keep their placement-day cohort even when the linked POS sale settles later.
  {
    key: "kiosk-orders",
    group: "sales",
    permission: SALES,
    period: true,
    defaultPeriod: "this_month",
    location: true,
    options: [{ key: "groupBy", values: ["status", "kiosk", "hour"], fallback: "status" }],
    landscape: true,
    // Posmic D-847: gone while Settings → POS "Kiosk" is off (it listed the report, empty).
    feature: "kiosk",
  },
  // docs/QUOTATION_PLAN.md §4.8: quotations by status or salesperson, the conversion rate and what expired unsold.
  {
    key: "quotations",
    group: "sales",
    permission: [SALES, "quotations.view"],
    permissionMode: "all",
    period: true,
    defaultPeriod: "this_month",
    location: true,
    options: [{ key: "groupBy", values: ["status", "salesperson"], fallback: "status" }],
    landscape: true,
    feature: "quotations",
  },
  { key: "register-sessions", group: "registers", permission: SALES, period: true, location: true, landscape: true },
  {
    key: "stock-on-hand",
    group: "inventory",
    permission: "reports.inventory",
    period: false,
    asOf: true,
    location: true,
    options: [{ key: "status", values: ["all", "in", "low", "out", "negative"], fallback: "all" }],
  },
  {
    key: "stock-valuation",
    group: "inventory",
    permission: ["reports.inventory", "products.view_cost"],
    permissionMode: "all",
    period: false,
    location: true,
    options: [{ key: "groupBy", values: ["location", "category"], fallback: "location" }],
  },
  { key: "stock-movements", group: "inventory", permission: "reports.inventory", period: true, location: true },
  {
    key: "stock-adjustments",
    group: "inventory",
    permission: "reports.inventory",
    period: true,
    defaultPeriod: "this_month",
    location: true,
    options: [{ key: "groupBy", values: ["reason", "product"], fallback: "reason" }],
    landscape: true,
  },
  {
    key: "low-stock",
    group: "inventory",
    permission: "reports.inventory",
    period: false,
    location: true,
    options: [{ key: "status", values: ["all", "low", "out", "negative"], fallback: "all" }],
  },
  {
    key: "oversold-items",
    group: "inventory",
    permission: "reports.inventory",
    period: true,
    defaultPeriod: "this_month",
    location: true,
    options: [{ key: "still", values: ["all", "now"], fallback: "all" }],
    landscape: true,
  },
  {
    key: "dead-stock",
    group: "inventory",
    permission: "reports.inventory",
    period: false,
    location: true,
    options: [{ key: "days", values: ["30", "60", "90", "180", "365"], fallback: "90" }],
  },
  // BT T3 Fashion (posmic CG-02, D-457): how long the stock on hand has waited, in 30-day bands.
  {
    key: "stock-aging",
    group: "inventory",
    permission: "reports.inventory",
    period: false,
    location: true,
    options: [{ key: "aged", values: ["all", "over30", "over60", "over90"], fallback: "all" }],
    landscape: true,
  },
  { key: "opening-stock", group: "inventory", permission: "reports.inventory", period: false, location: true, landscape: true },
  { key: "sales-by-size", group: "sales", permission: SALES, period: true, defaultPeriod: "this_month", location: true, feature: "bt:fashion.sizing" },
  {
    key: "sales-by-attribute",
    group: "sales",
    permission: SALES,
    period: true,
    defaultPeriod: "this_month",
    location: true,
    options: [{ key: "groupBy", values: ["gender", "fit", "fabric", "neckline", "sleeve", "age"], fallback: "gender" }],
    feature: "bt:fashion.sizing",
  },
  // BT T3 Fashion (posmic D-767): each active collection's units, net sales, margin and stock against its targets; hidden while
  // Settings → Inventory "Collections" is off.
  { key: "collection-performance", group: "sales", permission: SALES, period: true, defaultPeriod: "this_month", location: true, landscape: true, feature: "bt:collection" },
  { key: "broken-sizes", group: "inventory", permission: "reports.inventory", period: false, location: true, landscape: true, feature: "bt:fashion.sizing" },
  {
    key: "sell-through",
    group: "inventory",
    permission: "reports.inventory",
    period: true,
    defaultPeriod: "this_month",
    location: true,
    options: [{ key: "groupBy", values: ["product", "collection", "category"], fallback: "product" }],
  },
  {
    key: "stock-batches",
    group: "inventory",
    permission: "reports.inventory",
    period: false,
    location: true,
    options: [
      { key: "status", values: ["all", "alert", "expiring30", "expiring90", "expired"], fallback: "all" },
      // Days left until the expiry, typed: `min_max`.
      { key: "daysLeft", kind: "range", values: ["all"], fallback: "all" },
    ],
    landscape: true,
  },
  { key: "purchases-by-supplier", group: "purchasing", permission: "reports.purchasing", period: true, defaultPeriod: "this_month", location: true, landscape: true },
  {
    key: "purchases-by-product",
    group: "purchasing",
    permission: "reports.purchasing",
    period: true,
    defaultPeriod: "this_month",
    location: true,
    options: [{ key: "groupBy", values: ["product", "productSupplier"], fallback: "product" }],
    landscape: true,
  },
  { key: "outstanding-bills", group: "purchasing", permission: "reports.purchasing", period: false, location: true, landscape: true },
  {
    key: "supplier-payments",
    group: "purchasing",
    permission: "reports.purchasing",
    period: true,
    defaultPeriod: "this_month",
    location: true,
    options: [{ key: "groupBy", values: ["method", "staff", "day", "supplier", "location"], fallback: "method" }],
  },
  {
    key: "profit-by-product",
    group: "profit",
    permission: ["reports.finance", "products.view_cost"],
    permissionMode: "all",
    period: true,
    defaultPeriod: "this_month",
    location: true,
    landscape: true,
  },
  {
    key: "profit-by-group",
    group: "profit",
    permission: ["reports.finance", "products.view_cost"],
    permissionMode: "all",
    period: true,
    defaultPeriod: "this_month",
    location: true,
    options: [{ key: "groupBy", values: ["category", "brand", "customer", "customerGroup", "location", "staff"], fallback: "category" }],
    landscape: true,
  },
  {
    key: "profit-by-period",
    group: "profit",
    permission: ["reports.finance", "products.view_cost"],
    permissionMode: "all",
    period: true,
    defaultPeriod: "this_month",
    location: true,
    chart: { x: "bucket", y: ["margin"] },
    landscape: true,
  },
  { key: "receivables-aging", group: "finance", permission: "reports.finance", period: false, asOf: true, location: true, landscape: true },
  { key: "payables-aging", group: "finance", permission: "reports.finance", period: false, asOf: true, location: true, landscape: true },
  { key: "customer-statement", group: "finance", permission: "reports.finance", period: true, defaultPeriod: "this_year", location: false, party: "customer", landscape: true },
  { key: "supplier-statement", group: "finance", permission: "reports.finance", period: true, defaultPeriod: "this_year", location: false, party: "supplier", landscape: true },
  {
    key: "party-summary",
    group: "finance",
    permission: "reports.finance",
    period: true,
    defaultPeriod: "this_month",
    location: true,
    options: [{ key: "contacts", values: ["customers", "suppliers"], fallback: "customers" }],
    landscape: true,
  },
  {
    key: "customer-receipts",
    group: "finance",
    permission: "reports.finance",
    period: true,
    defaultPeriod: "this_month",
    location: true,
    options: [{ key: "groupBy", values: ["method", "staff", "day", "customer", "location"], fallback: "method" }],
  },
  {
    key: "purchase-and-sale",
    group: "finance",
    permission: [SALES, "reports.purchasing"],
    permissionMode: "all",
    period: true,
    defaultPeriod: "this_month",
    location: true,
  },
  { key: "loyalty", group: "loyalty", permission: LOYALTY_POINTS, period: true, defaultPeriod: "this_month", location: false, feature: "bt:loyalty" },
  // G11: the points by customer, tier and branch (lib/reports/loyalty/loyalty-breakdowns.ts says what the branch filter reads).
  { key: "loyalty-by-customer", group: "loyalty", permission: LOYALTY_POINTS, period: true, defaultPeriod: "this_month", location: true, landscape: true, feature: "bt:loyalty" },
  { key: "loyalty-by-tier", group: "loyalty", permission: LOYALTY_POINTS, period: true, defaultPeriod: "this_month", location: false, feature: "bt:loyalty" },
  { key: "loyalty-by-branch", group: "loyalty", permission: LOYALTY_POINTS, period: true, defaultPeriod: "this_month", location: true, landscape: true, feature: "bt:loyalty" },
  { key: "gift-cards", group: "loyalty", permission: SALES, period: true, defaultPeriod: "this_month", location: false, feature: "giftCards" },
  { key: "hr-attendance-summary", group: "hr", permission: HR, period: true, defaultPeriod: "this_month", location: true, landscape: true, feature: "hr" },
  { key: "hr-time-entries", group: "hr", permission: HR, period: true, defaultPeriod: "last_7_days", location: true, landscape: true, feature: "hr" },
  {
    key: "hr-late-absence",
    group: "hr",
    permission: HR,
    period: true,
    defaultPeriod: "this_month",
    location: true,
    options: [{ key: "groupBy", values: ["day", "employee"], fallback: "day" }],
    landscape: true,
    feature: "hr",
  },
  {
    key: "hr-overtime",
    group: "hr",
    permission: HR,
    period: true,
    defaultPeriod: "this_month",
    location: true,
    options: [{ key: "groupBy", values: ["week", "day"], fallback: "week" }],
    landscape: true,
    feature: "hr",
  },
  { key: "hr-roster-vs-actual", group: "hr", permission: HR, period: true, defaultPeriod: "this_month", location: true, landscape: true, feature: "hr" },
  { key: "hr-leave-balances", group: "hr", permission: HR, period: false, asOf: true, location: true, landscape: true, feature: "hr" },
  { key: "hr-leave-taken", group: "hr", permission: HR, period: true, defaultPeriod: "this_year", location: true, feature: "hr" },
  {
    key: "hr-headcount",
    group: "hr",
    permission: HR,
    period: true,
    defaultPeriod: "this_month",
    location: true,
    options: [{ key: "groupBy", values: ["location", "department"], fallback: "location" }],
    feature: "hr",
  },
  {
    key: "hr-labour-vs-sales",
    group: "hr",
    permission: HR,
    period: true,
    defaultPeriod: "last_7_days",
    location: true,
    options: [{ key: "groupBy", values: ["day", "hour"], fallback: "day" }],
    landscape: true,
    feature: "hr",
  },
  { key: "hr-advances", group: "hr", permission: HR_PAY, permissionMode: "all", period: false, asOf: true, location: true, landscape: true, feature: "hr" },
  // HRM W3-C: the posted pay runs (lib/reports/hr/payroll-summary.ts says which count).
  {
    key: "hr-payroll-summary",
    group: "hr",
    permission: HR_PAY,
    permissionMode: "all",
    period: true,
    defaultPeriod: "last_month",
    location: true,
    options: [{ key: "groupBy", values: ["run", "location", "department", "employee"], fallback: "run" }, RUN_KIND],
    landscape: true,
    feature: "hr",
  },
  {
    key: "hr-payroll-items",
    group: "hr",
    permission: HR_PAY,
    permissionMode: "all",
    period: true,
    defaultPeriod: "last_month",
    location: true,
    options: [{ key: "section", values: ["earning", "deduction", "employer"], fallback: "earning" }, RUN_KIND],
    feature: "hr",
  },
  {
    key: "hr-labour-cost",
    group: "hr",
    permission: HR_PAY,
    permissionMode: "all",
    period: true,
    defaultPeriod: "this_year",
    location: true,
    options: [{ key: "groupBy", values: ["location", "department"], fallback: "location" }, RUN_KIND],
    landscape: true,
    feature: "hr",
  },
  // HRM2 W3-A (docs/HRM2_PLAN.md §4.21): each gone while its own switch is off (`hr:<feature>`).
  {
    key: "hr-late-deductions",
    group: "hr",
    permission: HR_PAY,
    permissionMode: "all",
    period: true,
    defaultPeriod: "last_month",
    location: true,
    options: [{ key: "groupBy", values: ["employee", "run"], fallback: "employee" }],
    feature: "hr:lateRule",
  },
  {
    key: "hr-variable-pay",
    group: "hr",
    permission: HR_PAY,
    permissionMode: "all",
    period: true,
    defaultPeriod: "last_month",
    location: true,
    options: [{ key: "groupBy", values: ["type", "employee"], fallback: "type" }],
    feature: "hr:variablePay",
  },
  {
    key: "hr-tax-withheld",
    group: "hr",
    permission: HR_PAY,
    permissionMode: "all",
    period: true,
    defaultPeriod: "this_year",
    location: true,
    options: [{ key: "groupBy", values: ["employee", "month"], fallback: "employee" }, RUN_KIND],
    feature: "hr:tax",
  },
  {
    key: "hr-provident-fund",
    group: "hr",
    permission: HR_PAY,
    permissionMode: "all",
    period: true,
    defaultPeriod: "this_year",
    location: true,
    landscape: true,
    feature: "hr:pf",
  },
  { key: "hr-gratuity-liability", group: "hr", permission: HR_PAY, permissionMode: "all", period: false, asOf: true, location: true, landscape: true, feature: "hr:gratuity" },
  { key: "hr-pay-changes", group: "hr", permission: HR_PAY, permissionMode: "all", period: true, defaultPeriod: "this_year", location: true, landscape: true, feature: "hr:payChanges" },
  {
    key: "hr-expense-claims",
    group: "hr",
    permission: HR,
    period: true,
    defaultPeriod: "this_month",
    location: true,
    options: [{ key: "groupBy", values: ["claim", "employee", "category", "status"], fallback: "claim" }],
    landscape: true,
    feature: "hr:claims",
  },
  { key: "hr-probation-due", group: "hr", permission: HR, period: false, location: true, feature: "hr:probation" },
  {
    key: "hr-training-compliance",
    group: "hr",
    permission: HR,
    period: false,
    location: true,
    options: [{ key: "status", values: ["all", "missing", "expired", "expiring"], fallback: "all" }],
    feature: "hr:training",
  },
  {
    key: "hr-recruitment-pipeline",
    group: "hr",
    permission: [HR, "hr.manage_recruitment"],
    permissionMode: "all",
    period: true,
    defaultPeriod: "this_year",
    location: true,
    options: [{ key: "groupBy", values: ["stage", "opening"], fallback: "stage" }],
    feature: "hr:recruitment",
  },
  {
    key: "hr-appraisal-results",
    group: "hr",
    permission: [HR, "hr.manage_appraisals"],
    permissionMode: "all",
    period: true,
    defaultPeriod: "this_year",
    location: true,
    options: [{ key: "groupBy", values: ["employee", "cycle"], fallback: "employee" }],
    landscape: true,
    feature: "hr:appraisal",
  },
  // Sales figures only with sales.view (lib/reports/hr/staffing-need.ts).
  {
    key: "hr-staffing",
    group: "hr",
    permission: HR,
    period: true,
    defaultPeriod: "last_7_days",
    location: true,
    options: [{ key: "groupBy", values: ["day", "hour"], fallback: "day" }],
    landscape: true,
    feature: "hr:staffing",
  },
  // --- rst-t5 --- the restaurant's reports, on the sales page, held to the restaurant (hasFeature("restaurant")).
  { key: "table-turns", group: "sales", permission: SALES, period: true, location: true, options: [{ key: "groupBy", values: ["table", "floor"], fallback: "table" }], landscape: true, feature: "restaurant" },
  { key: "covers", group: "sales", permission: SALES, period: true, location: true, options: [{ key: "groupBy", values: ["day", "hour"], fallback: "day" }], landscape: true, feature: "restaurant" },
  { key: "kitchen-times", group: "sales", permission: SALES, period: true, location: true, landscape: true, feature: "restaurant" },
  { key: "waiter-sales", group: "sales", permission: SALES, period: true, defaultPeriod: "this_month", location: true, options: [{ key: "groupBy", values: ["waiter", "section"], fallback: "waiter" }], landscape: true, feature: "restaurant" },
  { key: "sales-by-channel", group: "sales", permission: SALES, period: true, defaultPeriod: "this_month", location: true, landscape: true, feature: "restaurant" },
  // Reads rst_deliveries (rst-t4's deliveries): an error until that table exists.
  { key: "delivery-times", group: "sales", permission: SALES, period: true, location: true, options: [{ key: "groupBy", values: ["rider", "branch"], fallback: "rider" }], landscape: true, feature: "restaurant" },
  // --- end rst-t5 ---
];

/**
 * Reports that answer one question read different ways (2026-10-20): the
 * group's page shows each family as one tab (`label`) whose choice (the
 * `choice` option's label and words, `reports.ui.options.<choice>.*`) picks
 * the member, in this order. A member is a report, or one value of that
 * report's own option (`option`; its own select then stays hidden). Each
 * report keeps its key and permission, so links, files and the report route
 * still name it and the choice offers only what the viewer may read.
 */
export interface ReportFamilyMember {
  key: ReportKey;
  /** Its word in the choice. */
  by: string;
  /** The value of the report's own option this member stands for. */
  option?: { key: string; value: string };
}

export interface ReportFamily {
  key: string;
  /** The tab's words (a full translation key). */
  label: string;
  choice: string;
  members: readonly ReportFamilyMember[];
}

const groupedBy = (key: ReportKey, values: readonly string[]): ReportFamilyMember[] =>
  values.map((value) => ({ key, by: value, option: { key: "groupBy", value } }));

export const REPORT_FAMILIES: readonly ReportFamily[] = [
  {
    key: "salesSummary",
    label: "reports.ui.salesSummary",
    choice: "groupBy",
    members: [
      { key: "sales-by-day", by: "day" },
      { key: "sales-by-month", by: "month" },
      { key: "sales-by-hour", by: "hour" },
      { key: "sales-by-product", by: "product" },
      { key: "sales-by-category", by: "category" },
      { key: "sales-by-brand", by: "brand" },
      { key: "sales-by-customer", by: "customer" },
      { key: "sales-by-customer-group", by: "customerGroup" },
      { key: "sales-by-register", by: "register" },
      { key: "sales-by-branch", by: "location" },
      // The cashier needs reports.staff.
      { key: "sales-by-staff", by: "staff" },
    ],
  },
  {
    key: "profit",
    label: "reports.groups.profit",
    choice: "groupBy",
    members: [
      { key: "profit-by-product", by: "product" },
      ...groupedBy("profit-by-group", ["category", "brand", "customer", "customerGroup", "location", "staff"]),
      { key: "profit-by-period", by: "period" },
    ],
  },
  {
    key: "purchases",
    label: "reports.ui.families.purchases",
    choice: "groupBy",
    members: [{ key: "purchases-by-supplier", by: "supplier" }, ...groupedBy("purchases-by-product", ["product", "productSupplier"])],
  },
  {
    key: "aging",
    label: "reports.ui.families.aging",
    choice: "contacts",
    members: [
      { key: "receivables-aging", by: "customers" },
      { key: "payables-aging", by: "suppliers" },
    ],
  },
  {
    key: "statement",
    label: "reports.ui.families.statement",
    choice: "contacts",
    members: [
      { key: "customer-statement", by: "customers" },
      { key: "supplier-statement", by: "suppliers" },
    ],
  },
  {
    key: "loyaltyPoints",
    label: "reports.list.loyalty.title",
    choice: "groupBy",
    members: [
      { key: "loyalty", by: "overview" },
      { key: "loyalty-by-customer", by: "customer" },
      { key: "loyalty-by-tier", by: "tier" },
      { key: "loyalty-by-branch", by: "location" },
    ],
  },
];

export function familyOf(key: ReportKey): ReportFamily | undefined {
  return REPORT_FAMILIES.find((family) => family.members.some((member) => member.key === key));
}

/**
 * Pages elsewhere that belong with the reports, linked rather than rebuilt;
 * each keeps its own guard. T1's till report is a tab on the registers page
 * (`tab`); G3's statements are one card for their own page (2026-10-20).
 */
export const REPORT_LINKS: readonly { key: string; group: ReportGroup; href: string; permission: string | readonly string[]; tab?: boolean }[] = [
  { key: "tillReports", group: "registers", href: "/sales/reports", permission: SALES, tab: true },
  { key: "statements", group: "finance", href: "/accounting/statements", permission: ["accounting.view", "reports.finance", "reports.tax"] },
  { key: "trialBalance", group: "finance", href: "/accounting/trial-balance", permission: "accounting.view" },
  { key: "generalLedger", group: "finance", href: "/accounting/ledger", permission: "accounting.view" },
];

/** Any report key at all: what opens the hub and the nav entry. */
export const ANY_REPORT_PERMISSION = [
  "reports.sales",
  "reports.inventory",
  "reports.purchasing",
  "reports.finance",
  "reports.tax",
  "reports.staff",
  // HRM: the HR reports (docs/HRM_PLAN.md §4.16).
  "reports.hr",
  // G12: the loyalty points reports alone.
  "loyalty.manage",
] as const;

export function isReportKey(value: unknown): value is ReportKey {
  return typeof value === "string" && (REPORT_KEYS as readonly string[]).includes(value);
}

export function isReportGroup(value: unknown): value is ReportGroup {
  return typeof value === "string" && (REPORT_GROUPS as readonly string[]).includes(value);
}

export function reportEntry(key: ReportKey): ReportEntry {
  const entry = REPORTS.find((report) => report.key === key);
  if (!entry) throw new Error(`Unknown report ${key}`);
  return entry;
}

export function canReadReport(permissions: readonly string[], entry: Pick<ReportEntry, "permission" | "permissionMode">): boolean {
  return hasPermission(permissions, entry.permission, entry.permissionMode);
}

/** The reports of a group this person may read, in the catalogue's order, but those of a part switched off (`hidden`). */
export function readableReports(permissions: readonly string[], group?: ReportGroup, hidden: readonly NavFeature[] = []): ReportEntry[] {
  return REPORTS.filter(
    (entry) => (!group || entry.group === group) && canReadReport(permissions, entry) && !(entry.feature && featureHidden(entry.feature, hidden)),
  ).map((entry) => withVisibleOptions(entry, hidden));
}

/** A report without the toolbar choices of a part switched off (`ReportOption.feature`): the report then reads their fallback. */
export function withVisibleOptions(entry: ReportEntry, hidden: readonly NavFeature[]): ReportEntry {
  if (!entry.options?.some((option) => option.feature && featureHidden(option.feature, hidden))) return entry;
  return { ...entry, options: entry.options.filter((option) => !(option.feature && featureHidden(option.feature, hidden))) };
}

/**
 * Posmic D-847: the reports a hotel is offered in the hub and a group's tabs: those not flagged `notForHotel`. A hotel is a
 * shop whose hidden parts name `notHotel` (lib/navigation/nav-features.ts); any other business is offered all of them.
 */
export function withoutHotelHidden<T extends Pick<ReportEntry, "notForHotel">>(entries: readonly T[], hidden: readonly NavFeature[]): T[] {
  return hidden.includes("notHotel") ? entries.filter((entry) => !entry.notForHotel) : [...entries];
}

/** Posmic D-847: the groups in the hub's order, a hotel's Hotel group first. */
export function hotelFirst(groups: readonly ReportGroup[], hidden: readonly NavFeature[]): ReportGroup[] {
  return hidden.includes("notHotel") ? ["hotel", ...groups.filter((group) => group !== "hotel")] : [...groups];
}

/** Whether a part is switched off: itself, or (an HRM2 feature, `hr:<feature>`) HR as a whole. */
export function featureHidden(feature: NavFeature, hidden: readonly NavFeature[]): boolean {
  return hidden.includes(feature) || (feature.startsWith("hr:") && hidden.includes("hr"));
}

export function readableLinks(permissions: readonly string[], group?: ReportGroup) {
  return REPORT_LINKS.filter((link) => (!group || link.group === group) && hasPermission(permissions, link.permission));
}

/** "sales-by-day" → "salesByDay": the report's translation key. */
export function reportTextKey(key: ReportKey): string {
  return key.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
}

/** The option's value from a URL, else its fallback. */
export function optionValue(option: ReportOption, raw: string | null | undefined): string {
  if (option.kind === "range") return raw && parseNumberRange(raw) ? raw : option.fallback;
  return raw && option.values.includes(raw) ? raw : option.fallback;
}
