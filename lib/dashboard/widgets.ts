import { hasPermission, type PermissionRequirement } from "@/lib/access/permissions";
import { isTillFocused } from "@/lib/dashboard/till-home";
import type { NavFeature } from "@/lib/navigation/nav";

/**
 * The dashboard's widgets and who sees which (role dashboards, 2026-10-18,
 * R1). Each widget names the keys it needs, never a role: roles are renamed
 * and custom ones made, so what someone sees follows what they may do. A
 * "focus" orders the widgets for the job — the owner's overview, the till,
 * stock, buying, money, HR — picked from the viewer's keys or set per role
 * (Staff → Roles). Someone whose keys reach into another job also gets that
 * job's widgets, below their own. Runtime-free, so the page and the tests
 * share one plan.
 */

export const DASHBOARD_FOCUSES = ["overview", "till", "stock", "purchasing", "finance", "hr"] as const;
export type DashboardFocus = (typeof DASHBOARD_FOCUSES)[number];

/** What a role stores: a focus, or "auto" (absent) to pick one from its keys. */
export const ROLE_DASHBOARD_FOCUSES = ["auto", ...DASHBOARD_FOCUSES] as const;
export type RoleDashboardFocus = (typeof ROLE_DASHBOARD_FOCUSES)[number];

export function isDashboardFocus(value: unknown): value is DashboardFocus {
  return typeof value === "string" && (DASHBOARD_FOCUSES as readonly string[]).includes(value);
}

export function roleDashboardFocusOf(value: unknown): RoleDashboardFocus {
  return isDashboardFocus(value) ? value : "auto";
}

/** Where a widget sits: in the row of figures, the wide column, or the narrow one. */
export type WidgetSlot = "cards" | "main" | "side";

export interface WidgetRule {
  slot: WidgetSlot;
  /** Any of these keys; none for a widget everyone may have (it shows nothing when it has nothing). */
  permission?: PermissionRequirement;
  /** Follows the page's period picker. */
  periodDriven?: boolean;
  /** Belongs to a part the business can switch off (lib/navigation/nav-features.ts): gone while it is. */
  feature?: DashboardPart;
  /** Gym & Club fixes (D17): gone too while this part is hidden (a gym keeps no stock to watch: `notGym`). */
  alsoHiddenBy?: DashboardPart;
}

/**
 * A part of the dashboard that can be left out: a part of the app switched off (lib/navigation/nav-features.ts), or
 * `appointmentsDay`, today's appointments, left out without the appointments feature and for a clinic (its own day strip).
 */
export type DashboardPart = NavFeature | "appointmentsDay";

/** The parts left out of the dashboard, from the menu's hidden parts. Pure. */
export function hiddenDashboardParts(hidden: readonly NavFeature[]): DashboardPart[] {
  const books = !hidden.includes("bt:appointments.booking");
  const clinic = !hidden.includes("bt:clinic.records");
  return books && !clinic ? [...hidden] : [...hidden, "appointmentsDay"];
}

export const DASHBOARD_WIDGETS = {
  // The owner's figures (PLAN §2.1), as dashboard v3 (2026-10-20) lays them out.
  kpis: { slot: "cards", permission: "reports.sales", periodDriven: true },
  salesOverview: { slot: "main", permission: "reports.sales", periodDriven: true },
  // Hotel T5 (QA §6): a hotel's Home opens on its own summary (occupancy, arrivals, folios); the shop-floor branch
  // comparison and the till's busy hours are a store's, left out (the sales figures stay, below the hotel summary).
  branchPerformance: { slot: "main", permission: "reports.sales", periodDriven: true, feature: "notHotel" },
  posOperations: { slot: "side", permission: ["sales.view", "reports.sales"] },
  registers: { slot: "cards", permission: ["sales.view", "reports.sales"] },
  lowStock: { slot: "cards", permission: "inventory.view" },
  stockOut: { slot: "cards", permission: "inventory.view" },
  inTransit: { slot: "cards", permission: "inventory.view" },
  dues: { slot: "cards", permission: ["reports.finance", "accounting.view"] },
  // Posmic D-819: a hotel sells rooms, not stock: its Home leaves out the best sellers, the category mix and the low stock list.
  // Gym & Club fixes (D17): nor a gym's (it sells plans and passes, not stock), as "Running low" below.
  categoryMix: { slot: "side", permission: "reports.sales", periodDriven: true, feature: "notHotel", alsoHiddenBy: "notGym" },
  topProducts: { slot: "side", permission: "reports.sales", periodDriven: true, feature: "notHotel" },
  activity: { slot: "side", permission: "sales.view" },
  busyHours: { slot: "main", permission: "reports.sales", feature: "notHotel" },
  // The till (cashier dashboard audit).
  ownCards: { slot: "cards", permission: "reports.sales_own", periodDriven: true },
  shift: { slot: "main", permission: "pos.access" },
  recentSales: { slot: "main", permission: "sales.view" },
  attention: { slot: "side", permission: "pos.access" },
  targets: { slot: "side" },
  quickActions: { slot: "side", permission: "pos.access" },
  // R2: stock.
  stockCards: { slot: "cards", permission: "inventory.view" },
  stockWork: { slot: "main", permission: ["inventory.transfer", "inventory.count", "inventory.adjust", "inventory.approve", "purchasing.receive"] },
  lowStockList: { slot: "main", permission: "inventory.view", feature: "notHotel", alsoHiddenBy: "notGym" },
  expiringBatches: { slot: "side", permission: "inventory.view" },
  // R3: buying.
  purchaseCards: { slot: "cards", permission: "purchasing.view" },
  openOrders: { slot: "main", permission: "purchasing.view" },
  topSuppliers: { slot: "side", permission: "purchasing.view" },
  // R4: money.
  financeCards: { slot: "cards", permission: ["accounting.view", "reports.finance"] },
  profitMonth: { slot: "main", permission: ["accounting.view", "reports.finance"] },
  receivables: { slot: "main", permission: ["accounting.view", "reports.finance"] },
  moneyAccounts: { slot: "side", permission: "accounting.view" },
  billsDue: { slot: "side", permission: ["accounting.view", "purchasing.pay", "purchasing.bill"] },
  financeChecks: { slot: "side", permission: "accounting.view" },
  // R5: running the shop.
  approvals: { slot: "cards", permission: ["inventory.approve", "pos.approve_variance", "inventory.transfer", "purchasing.approve"] },
  team: { slot: "main", permission: "reports.sales" },
  // HRM W2-D (docs/HRM_PLAN.md §4.16): the people at work, for the manager and the owner, while HR is on.
  hrClockedIn: { slot: "side", permission: "hr.view", feature: "hr" },
  hrToday: { slot: "main", permission: "hr.view", feature: "hr" },
  hrLeavePending: { slot: "side", permission: "hr.manage_leave", feature: "hr" },
  // The till home's own shift (P32): needs no key, shows only to someone with an HR file and a shift or a clock in.
  myShift: { slot: "side", feature: "hr" },
  // HRM2 (docs/HRM2_PLAN.md Q29): the approval steps waiting for the viewer, while approvals are on.
  hrApprovals: { slot: "side", permission: "hr.view", feature: "hrApprovals" },
  // The HR dashboard: today's figures, the last days, the leave ahead, and what waits: hours, documents, payroll.
  hrCards: { slot: "cards", permission: "hr.view", feature: "hr" },
  hrTrend: { slot: "main", permission: "hr.view", feature: "hr" },
  hrOnLeave: { slot: "main", permission: "hr.view", feature: "hr" },
  hrDocuments: { slot: "main", permission: "hr.view_private", feature: "hr" },
  hrHoursToFix: { slot: "side", permission: "hr.manage_attendance", feature: "hr" },
  hrPayroll: { slot: "side", permission: "hr.view_pay", feature: "hr" },
  // CRM 2 P48: the viewer's open follow-ups; nothing while they have none.
  myTasks: { slot: "side", permission: "customers.view" },
  // The day's appointments by status and the next five, for a business that books (part `appointmentsDay`: gone without
  // the appointments feature, and for a clinic).
  todayAppointments: { slot: "main", permission: "appointments.view", feature: "appointmentsDay" },
} as const satisfies Record<string, WidgetRule>;

export type DashboardWidgetId = keyof typeof DASHBOARD_WIDGETS;

export const OVERVIEW_BANDS = ["today", "branches", "people", "products", "money", "activity"] as const;
export type OverviewBand = (typeof OVERVIEW_BANDS)[number];

/**
 * The owner's overview in bands (dashboard v4, 2026-10-20, after the Figma
 * design): the period's figures and its sales overview first (the viewer's
 * own drawer is in the header's store dialog); each branch beside the busy
 * hours; the best sellers, the category mix and what runs low; the
 * financial summary (cash and bank, the month so far, the bills to pay);
 * and the latest transactions. Only the design's own widgets: the till now,
 * the stock, dues and approvals tiles and the team (2026-10-21) are left
 * out, as the open registers and low stock tiles were before them. HRM
 * (2026-11-01): the people at work, today's attendance and the leave to
 * approve, under the branches, while HR is on.
 */
export const OVERVIEW_LAYOUT: Record<OverviewBand, readonly DashboardWidgetId[]> = {
  // A salon's day opens with its appointments.
  today: ["todayAppointments", "kpis", "salesOverview", "attention", "targets", "hrApprovals", "myTasks"],
  branches: ["branchPerformance", "busyHours"],
  people: ["hrClockedIn", "hrToday", "hrLeavePending"],
  products: ["topProducts", "categoryMix", "lowStockList"],
  money: ["moneyAccounts", "profitMonth", "billsDue"],
  activity: ["activity"],
};

/** A section's widgets by overview band, in band order, the empty bands left out. */
export function overviewBands(widgets: readonly DashboardWidgetId[]): Array<{ band: OverviewBand; widgets: DashboardWidgetId[] }> {
  return OVERVIEW_BANDS.map((band) => ({ band, widgets: OVERVIEW_LAYOUT[band].filter((id) => widgets.includes(id)) })).filter((entry) => entry.widgets.length > 0);
}

/** Each focus's widgets, in the order they read. */
export const FOCUS_LAYOUTS: Record<DashboardFocus, readonly DashboardWidgetId[]> = {
  overview: OVERVIEW_BANDS.flatMap((band) => OVERVIEW_LAYOUT[band]),
  till: ["ownCards", "todayAppointments", "shift", "myShift", "hrApprovals", "recentSales", "attention", "targets", "myTasks", "quickActions"],
  stock: ["stockCards", "stockWork", "lowStockList", "expiringBatches", "targets", "myTasks"],
  purchasing: ["purchaseCards", "openOrders", "lowStockList", "topSuppliers", "billsDue", "targets", "myTasks"],
  finance: ["financeCards", "profitMonth", "receivables", "moneyAccounts", "billsDue", "financeChecks", "targets", "myTasks"],
  hr: ["hrCards", "hrToday", "hrTrend", "hrOnLeave", "hrDocuments", "hrApprovals", "hrLeavePending", "hrHoursToFix", "hrPayroll", "hrClockedIn"],
};

/** The jobs a viewer's keys reach into, besides selling to the business's figures. */
export type WorkArea = Exclude<DashboardFocus, "overview">;

const HR_WORK_KEYS = ["hr.manage_employees", "hr.manage_roster", "hr.manage_attendance", "hr.manage_leave", "hr.approve_payroll"];

export function workAreas(permissions: readonly string[]): WorkArea[] {
  const areas: WorkArea[] = [];
  if (isTillFocused(permissions)) areas.push("till");
  if (hasPermission(permissions, ["inventory.adjust", "inventory.count", "inventory.transfer", "inventory.approve"])) areas.push("stock");
  if (hasPermission(permissions, ["purchasing.create", "purchasing.approve"])) areas.push("purchasing");
  if (hasPermission(permissions, "accounting.view")) areas.push("finance");
  // Keeping files, time or leave, or running payroll apart from the books: an accountant pays the staff and stays on money.
  if (hasPermission(permissions, HR_WORK_KEYS) || (hasPermission(permissions, "hr.run_payroll") && !areas.includes("finance"))) areas.push("hr");
  return areas;
}

/**
 * The focus a viewer's keys point to (D1): the till for someone who sells
 * without the business's figures; the overview for someone with the sales
 * figures who reaches into two jobs or more (an owner, a manager); else the
 * one job they do (stock before buying before money before HR); else the
 * overview.
 */
export function autoFocus(permissions: readonly string[]): DashboardFocus {
  const areas = workAreas(permissions);
  if (areas.includes("till")) return "till";
  if (hasPermission(permissions, "reports.sales") && areas.length >= 2) return "overview";
  return areas[0] ?? "overview";
}

export function resolveFocus(permissions: readonly string[], roleFocus?: string | null): DashboardFocus {
  return isDashboardFocus(roleFocus) ? roleFocus : autoFocus(permissions);
}

/**
 * R4: the money figures a viewer may read, each with the statement's own
 * keys: cash and bank (`accounting.view`), what customers owe and this
 * month's profit (`accounting.view` or `reports.finance`), what suppliers are
 * owed (`accounting.view` or `purchasing.pay`).
 */
export function financeCardKeys(permissions: readonly string[]): Array<"cash" | "receivable" | "payable" | "profit"> {
  const keys: Array<"cash" | "receivable" | "payable" | "profit"> = [];
  if (hasPermission(permissions, "accounting.view")) keys.push("cash");
  if (hasPermission(permissions, ["accounting.view", "reports.finance"])) keys.push("receivable");
  if (hasPermission(permissions, ["accounting.view", "purchasing.pay"])) keys.push("payable");
  if (hasPermission(permissions, ["accounting.view", "reports.finance"])) keys.push("profit");
  return keys;
}

/** How many figures a card widget puts in the row, for the row's columns. */
export function cardCount(id: DashboardWidgetId, permissions: readonly string[]): number {
  switch (id) {
    case "kpis":
    case "hrCards":
      return 6;
    case "ownCards":
    case "stockCards":
      return 4;
    case "financeCards":
      return financeCardKeys(permissions).length;
    case "purchaseCards":
      return hasPermission(permissions, "suppliers.view_balance") ? 4 : 3;
    default:
      return 1;
  }
}

export interface DashboardSectionPlan {
  focus: DashboardFocus;
  widgets: DashboardWidgetId[];
}

export interface DashboardPlan {
  focus: DashboardFocus;
  /** The viewer's own focus first, then the other jobs their keys reach into; widgets they may not see left out. */
  sections: DashboardSectionPlan[];
  /** Whether any widget shown follows the period picker. */
  periodDriven: boolean;
}

/** Whether a viewer sees a widget: its keys, and its part of the app not switched off (`hidden`). */
export function canSeeWidget(id: DashboardWidgetId, permissions: readonly string[], hidden: readonly DashboardPart[] = []): boolean {
  const rule: WidgetRule = DASHBOARD_WIDGETS[id];
  if (rule.feature && hidden.includes(rule.feature)) return false;
  if (rule.alsoHiddenBy && hidden.includes(rule.alsoHiddenBy)) return false;
  return rule.permission === undefined || hasPermission(permissions, rule.permission);
}

export function dashboardPlan(permissions: readonly string[], roleFocus?: string | null, hidden: readonly DashboardPart[] = []): DashboardPlan {
  const focus = resolveFocus(permissions, roleFocus);
  // The overview already sums every job up; a single job adds the others it reaches into.
  const companions = focus === "overview" ? [] : workAreas(permissions).filter((area) => area !== focus);
  const shown = new Set<DashboardWidgetId>();
  const sections: DashboardSectionPlan[] = [];
  for (const sectionFocus of [focus, ...companions]) {
    const widgets = FOCUS_LAYOUTS[sectionFocus].filter((id) => !shown.has(id) && canSeeWidget(id, permissions, hidden));
    for (const id of widgets) shown.add(id);
    if (widgets.length > 0) sections.push({ focus: sectionFocus, widgets });
  }
  const periodDriven = [...shown].some((id) => (DASHBOARD_WIDGETS[id] as WidgetRule).periodDriven === true);
  return { focus, sections, periodDriven };
}
