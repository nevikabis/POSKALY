import { expandPermissionKeys, PERMISSION_GROUPS } from "@/config/permissions.config";
import { homePathOf, roleHomePageOf, type RoleHomePage } from "@/lib/access/home-page";
import { hasPermission } from "@/lib/access/permissions";
import { unmetDependencies, type UnmetDependency } from "@/lib/access/permission-dependencies";
import { APPROVAL_ACTIONS, type ApprovalAction, type TillLimits } from "@/lib/access/role-limits";
import { dashboardPlan, hiddenDashboardParts, type DashboardFocus, isDashboardFocus } from "@/lib/dashboard/widgets";
import { flattenNav, visibleNavGroups, NAV_GROUPS, type NavFeature, type NavGroup } from "@/lib/navigation/nav";
import { ANY_REPORT_PERMISSION, readableLinks, readableReports, type ReportKey } from "@/lib/reports/report-catalog";

/**
 * Roles review 17: "Preview this role". What someone holding a role (or the
 * unsaved draft of one) would get, worked out with the very rules the app
 * uses: the menu from lib/navigation/nav.ts, the settings sections and
 * reports from their own catalogues, the landing page from home-page.ts, the
 * dashboard from lib/dashboard/widgets.ts, and the till's approvals from
 * role-limits.ts. Nobody signs in as anyone: it reads permissions only.
 *
 * Client-safe and pure; the settings sections are passed in, since their
 * list (components/settings/settings-sections.tsx) carries icons.
 */

export interface PreviewSettingsSection {
  id: string;
  path: string;
  permission: string;
}

export interface RolePreviewInput {
  /** The role's keys as stored or drafted; a retired key reads as what replaced it. */
  permissions: readonly unknown[];
  homePage?: string | null;
  dashboardFocus?: string | null;
  /** Parts of the menu the business switched off (Settings → Accounting). */
  hiddenNavFeatures?: readonly NavFeature[];
  settingsSections: readonly PreviewSettingsSection[];
}

/** One thing done at the till, and whether the role does it alone or a colleague approves it with their PIN. */
export interface TillActionPreview {
  action: ApprovalAction;
  permission: string;
  alone: boolean;
}

export interface RolePreview {
  /** The keys the role really grants. */
  permissions: string[];
  /** Their menu, as the sidebar would draw it. */
  menu: NavGroup[];
  /** Every page of the menu that opens for them, flattened. */
  pages: Array<{ key: string; href: string }>;
  /** The settings sections that open. */
  settings: PreviewSettingsSection[];
  /** The reports hub opens; the reports and linked statements in it. */
  reportsHub: boolean;
  reports: ReportKey[];
  reportLinks: string[];
  home: {
    /** What the role asks for. */
    asked: RoleHomePage;
    /** Where they really land: the till, the dashboard, or without the dashboard the first page of their menu. */
    path: string;
    /** The role asks for the till without the key that opens it, so it opens the dashboard. */
    tillRefused: boolean;
  };
  dashboard: {
    opens: boolean;
    focus: DashboardFocus;
    /** Picked from the keys rather than set on the role. */
    automatic: boolean;
    /** Its sections, the role's own job first. */
    sections: DashboardFocus[];
    widgets: number;
  };
  /** The keys held, by catalogue group: the buttons and actions they get. */
  actions: Array<{ group: string; keys: string[] }>;
  /** At the till (only with `pos.access`): what they do alone and what a colleague approves. */
  till: TillActionPreview[] | null;
  /** Keys that do nothing as the role stands. */
  unmet: UnmetDependency[];
}

/** The key each till action takes (lib/access/role-limits.ts and the routes that ask it). */
export const TILL_ACTION_PERMISSION: Record<ApprovalAction, string> = {
  void: "pos.void",
  discount: "pos.discount",
  price_change: "pos.price_override",
  return: "pos.return",
  credit_sale: "pos.credit_sale",
  cash_in: "pos.cash_in_out",
  cash_out: "pos.cash_in_out",
  no_sale: "pos.cash_in_out",
  combo_discount: "pos.combo_discount",
};

export function previewRole(input: RolePreviewInput): RolePreview {
  const permissions = expandPermissionKeys(input.permissions);
  const menu = visibleNavGroups(permissions, NAV_GROUPS, input.hiddenNavFeatures ?? []);
  const asked = roleHomePageOf(input.homePage);
  const path = homePathOf({ homePage: asked, permissions }, input.hiddenNavFeatures ?? []);
  const opensDashboard = hasPermission(permissions, "dashboard.view");
  const plan = dashboardPlan(permissions, input.dashboardFocus, hiddenDashboardParts(input.hiddenNavFeatures ?? []));
  const held = new Set(permissions);
  return {
    permissions,
    menu,
    pages: flattenNav(menu).map((entry) => ({ key: entry.key, href: entry.href })),
    settings: input.settingsSections.filter((section) => held.has(section.permission)),
    reportsHub: hasPermission(permissions, ANY_REPORT_PERMISSION),
    reports: readableReports(permissions, undefined, input.hiddenNavFeatures ?? []).map((entry) => entry.key),
    reportLinks: readableLinks(permissions).map((link) => link.key),
    home: {
      asked,
      path,
      tillRefused: asked === "pos" && path === "/dashboard",
    },
    dashboard: {
      opens: opensDashboard,
      focus: plan.focus,
      automatic: !isDashboardFocus(input.dashboardFocus),
      sections: plan.sections.map((section) => section.focus),
      widgets: plan.sections.reduce((sum, section) => sum + section.widgets.length, 0),
    },
    actions: PERMISSION_GROUPS.map((group) => ({ group: group.key, keys: group.permissions.filter((key) => held.has(key)) })).filter(
      (group) => group.keys.length > 0,
    ),
    till: held.has("pos.access")
      ? APPROVAL_ACTIONS.map((action) => ({ action, permission: TILL_ACTION_PERMISSION[action], alone: held.has(TILL_ACTION_PERMISSION[action]) }))
      : null,
    unmet: unmetDependencies(permissions),
  };
}

/** A till limit as the preview words it: the value, or null for "no limit". */
export function tillLimitFor(action: ApprovalAction, limits: TillLimits | null): { kind: "percent" | "amount"; value: number } | null {
  if (!limits) return null;
  switch (action) {
    case "discount":
    // A discount on a combo counts against the same discount limit.
    case "combo_discount":
      return { kind: "percent", value: limits.discountPercent };
    case "price_change":
      return limits.priceChangePercent === null ? null : { kind: "percent", value: limits.priceChangePercent };
    case "return":
      return limits.refundAmount === null ? null : { kind: "amount", value: limits.refundAmount };
    case "cash_out":
      return limits.cashOutAmount === null ? null : { kind: "amount", value: limits.cashOutAmount };
    default:
      return null;
  }
}
