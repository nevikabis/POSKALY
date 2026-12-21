import { GRANTABLE_PERMISSIONS, PERMISSION_GROUPS } from "@/config/permissions.config";
import { PERMISSION_GROUP_LABELS, PERMISSION_LABELS, permissionGroupLabelKey, permissionLabelKey } from "@/lib/access/permission-labels";
import { roleDisplayName } from "@/lib/access/role-presets";
import type { TillLimits } from "@/lib/access/role-limits";
import type { SignInHours } from "@/lib/auth/sign-in-hours";
import { safeFilename, type ExportSection, type ReportDocument } from "@/lib/exports/report-document";
import { formatCurrency } from "@/lib/intl/money";

/**
 * Roles review 18: every role side by side — roles as columns, permissions as
 * rows, with each role's landing page, dashboard, till limits and sign-in
 * rules — for Staff → Roles → Compare and its CSV and PDF (an audit's copy).
 * One table for the screen and the files, so they always agree.
 *
 * Client-safe and pure; lib/access/role-compare-service.ts loads the roles.
 */

export type CompareTranslate = (key: string, fallback: string, values?: Record<string, string | number>) => string;

export interface RoleCompareRole {
  id: string;
  name: string;
  slug: string;
  isSystem: boolean;
  archived: boolean;
  users: number;
  permissions: string[];
  homePage: string;
  dashboardFocus: string;
  /** What its holders work under at the till, the business defaults filled in. */
  limits: TillLimits;
  requireTwoFactor: boolean;
  signInHours: SignInHours;
}

export interface RoleComparison {
  roles: RoleCompareRole[];
  currency: string;
  timeZone: string;
}

export interface CompareRow {
  /** A permission key, or `role.<setting>` for the rows above them. */
  key: string;
  label: string;
  /** For a permission: whether each role grants it; else each role's value as text. */
  values: Array<boolean | string>;
  /** The roles do not all agree. */
  differs: boolean;
}

export interface CompareSection {
  key: string;
  title: string;
  rows: CompareRow[];
}

const FOCUS_FALLBACK: Record<string, string> = {
  auto: "Automatic",
  overview: "Overview (owner, manager)",
  till: "Till",
  stock: "Stock",
  purchasing: "Buying",
  finance: "Money",
  hr: "HR",
};

const differs = (values: ReadonlyArray<boolean | string>) => values.some((value) => value !== values[0]);

function hoursText(hours: SignInHours, t: CompareTranslate, dayName: (day: number) => string): string {
  if (!hours.enabled) return t("roles.compare.anyTime", "Any time");
  return [1, 2, 3, 4, 5, 6, 0]
    .flatMap((day) => hours.windows.filter((window) => window.day === day).map((window) => `${dayName(day)} ${window.from}–${window.to}`))
    .join(", ");
}

/**
 * The table: the roles' settings first, then each permission group. `query`
 * keeps the rows whose label, key or group matches; `differencesOnly` the rows
 * where the roles disagree. A section left empty drops out.
 */
// i18n-prefix: roles.compare.
// i18n-prefix: roles.dashboardFocuses.
// i18n-prefix: roles.homePages.
export function compareSections(
  comparison: RoleComparison,
  options: {
    t: CompareTranslate;
    locale: string;
    query?: string;
    differencesOnly?: boolean;
  },
): CompareSection[] {
  const { t, locale } = options;
  const roles = comparison.roles;
  const yes = t("roles.compare.yes", "Yes");
  const no = t("roles.compare.no", "No");
  const none = t("roles.compare.noLimit", "No limit");
  const money = (value: number | null) => (value === null ? none : formatCurrency(value, comparison.currency || "USD"));
  const percent = (value: number | null) => (value === null ? none : `${value}%`);
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" });
  // 2023-01-01 was a Sunday.
  const dayName = (day: number) => weekday.format(new Date(Date.UTC(2023, 0, 1 + day)));

  const settingRow = (key: string, label: string, values: string[]): CompareRow => ({ key: `role.${key}`, label, values, differs: differs(values) });

  const sections: CompareSection[] = [
    {
      key: "role",
      title: t("roles.compare.sections.role", "The role"),
      rows: [
        settingRow("type", t("roles.compare.type", "Type"), roles.map((role) => (role.isSystem ? t("roles.preset", "Preset") : t("roles.compare.custom", "Custom")))),
        settingRow("status", t("roles.compare.status", "Status"), roles.map((role) => (role.archived ? t("roles.archivedBadge", "Archived") : t("roles.compare.active", "In use")))),
        settingRow("users", t("roles.compare.users", "People holding it"), roles.map((role) => String(role.users))),
        settingRow("homePage", t("roles.homePage", "Opens on sign-in"), roles.map((role) => t(`roles.homePages.${role.homePage}`, role.homePage === "pos" ? "POS (the till)" : "Dashboard"))),
        settingRow("dashboardFocus", t("roles.dashboardFocus", "Dashboard"), roles.map((role) => t(`roles.dashboardFocuses.${role.dashboardFocus}`, FOCUS_FALLBACK[role.dashboardFocus] ?? role.dashboardFocus))),
      ],
    },
    {
      key: "limits",
      title: t("roles.limits.title", "Till limits"),
      rows: [
        settingRow("maxDiscountPercent", t("roles.limits.maxDiscountPercent", "Most discount per sale"), roles.map((role) => percent(role.limits.discountPercent))),
        settingRow("maxPriceChangePercent", t("roles.limits.maxPriceChangePercent", "Most price change"), roles.map((role) => percent(role.limits.priceChangePercent))),
        settingRow("maxRefundAmount", t("roles.limits.maxRefundAmount", "Most refund per return"), roles.map((role) => money(role.limits.refundAmount))),
        settingRow("maxCashOutAmount", t("roles.limits.maxCashOutAmount", "Most cash out at once"), roles.map((role) => money(role.limits.cashOutAmount))),
      ],
    },
    {
      key: "signIn",
      title: t("roles.security.title", "Sign-in security"),
      rows: [
        settingRow("requireTwoFactor", t("roles.security.requireTwoFactor", "Require two-step verification"), roles.map((role) => (role.requireTwoFactor ? yes : no))),
        settingRow(
          "signInHours",
          t("roles.compare.signInHours", "Sign-in hours ({timeZone})", { timeZone: comparison.timeZone }),
          roles.map((role) => hoursText(role.signInHours, t, dayName)),
        ),
      ],
    },
    ...PERMISSION_GROUPS.map((group) => ({
      key: group.key,
      title: t(permissionGroupLabelKey(group.key), PERMISSION_GROUP_LABELS[group.key] ?? group.key),
      rows: group.permissions
        .filter((key) => GRANTABLE_PERMISSIONS.includes(key))
        .map((key) => {
          const values = roles.map((role) => role.permissions.includes(key));
          return { key, label: t(permissionLabelKey(key), PERMISSION_LABELS[key] ?? key), values, differs: differs(values) };
        }),
    })),
  ];

  const query = options.query?.trim().toLocaleLowerCase(locale) ?? "";
  return sections
    .map((section) => ({
      ...section,
      rows: section.rows.filter(
        (row) =>
          (!options.differencesOnly || row.differs) &&
          (!query || [row.label, row.key, section.title].some((text) => text.toLocaleLowerCase(locale).includes(query))),
      ),
    }))
    .filter((section) => section.rows.length > 0);
}

/** The table as a file (CSV or PDF): one column per role, a tick where it grants the key. */
export function roleCompareDocument(
  comparison: RoleComparison,
  options: {
    t: CompareTranslate;
    locale: string;
    direction?: "ltr" | "rtl";
    businessName: string;
    generatedAt: string;
    /** The business day, YYYY-MM-DD, for the file name. */
    fileDay: string;
    query?: string;
    differencesOnly?: boolean;
  },
): ReportDocument {
  const { t } = options;
  const columns = [
    { key: "row", label: t("roles.compare.permission", "Permission") },
    ...comparison.roles.map((role, index) => ({ key: `r${index}`, label: roleDisplayName(role, t) })),
  ];
  const sections: ExportSection[] = compareSections(comparison, options).map((section) => ({
    title: section.title,
    columns,
    rows: section.rows.map((row) => ({
      cells: Object.fromEntries([
        ["row", row.differs ? `${row.label} *` : row.label],
        ...row.values.map((value, index) => [`r${index}`, typeof value === "boolean" ? (value ? "✓" : "") : value]),
      ]),
    })),
  }));
  return {
    title: t("roles.compare.title", "Compare roles"),
    business: options.businessName,
    meta: [
      { label: t("roles.compare.rolesCount", "Roles"), value: String(comparison.roles.length) },
      ...(options.differencesOnly ? [{ label: t("roles.compare.differencesOnly", "Differences only"), value: t("roles.compare.yes", "Yes") }] : []),
      ...(options.query?.trim() ? [{ label: t("roles.compare.search", "Search"), value: options.query.trim() }] : []),
    ],
    currency: comparison.currency,
    locale: options.locale,
    direction: options.direction,
    sections,
    footer: `${t("roles.compare.legend", "✓ the role grants it. * the roles differ.")} ${t("roles.compare.generated", "Generated {at}", { at: options.generatedAt })}`,
    filename: safeFilename(`roles-comparison-${options.fileDay}`),
  };
}
