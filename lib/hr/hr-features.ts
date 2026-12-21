import type { NavFeature } from "@/lib/navigation/nav";
import { normalizeHrSettings, type HrSettings } from "@/lib/settings/sections/hr";

/**
 * The HRM2 features (docs/HRM2_PLAN.md E6, §4.2): each its own switch in
 * Settings → HR, off for every business until its owner turns it on, and
 * each needing HR itself on (`featureEnabled`). Off, its menu, tabs and
 * cards are hidden and its routes answer 409 `HR_FEATURE_OFF`
 * (`assertHrFeature`, lib/hr/hr-switch.ts); its data stays.
 *
 * `approvals` is on when any of its four kinds is (pay runs, leave, pay
 * changes, claims), and `performance` when appraisals or training is: the
 * menu entries that cover them. Code that needs one kind reads its block.
 *
 * Client-safe: the pages, the settings screen and the API read the same answer.
 */

export const HR_FEATURES = [
  "lateRule",
  "approvals",
  "bonus",
  "variablePay",
  "tax",
  "pf",
  "gratuity",
  "probation",
  "payChanges",
  "letters",
  "appraisal",
  "training",
  "recruitment",
  "openShifts",
  "availability",
  "staffing",
  "claims",
] as const;
export type HrFeature = (typeof HR_FEATURES)[number];

/** The menu's HRM2 pages: each shown while one of its features is on (§4.0). */
export const HR_PAGE_FEATURES = {
  approvals: ["approvals"],
  performance: ["appraisal", "training"],
  recruitment: ["recruitment"],
  claims: ["claims"],
} as const satisfies Record<string, readonly HrFeature[]>;
export type HrFeaturePage = keyof typeof HR_PAGE_FEATURES;

export function isHrFeature(value: unknown): value is HrFeature {
  return typeof value === "string" && (HR_FEATURES as readonly string[]).includes(value);
}

/** Whether a feature is on: HR on, and the feature's own switch. Takes the stored section or a normalised one. */
export function hrFeatureOn(hr: unknown, feature: HrFeature): boolean {
  const settings: HrSettings = normalizeHrSettings(hr);
  if (!settings.featureEnabled) return false;
  if (feature === "approvals") {
    const { payRun, leave, payChange, claim } = settings.approvals;
    return payRun.enabled || leave.enabled || payChange.enabled || claim.enabled;
  }
  return settings[feature].enabled;
}

/** Every feature switched on, for a page to hand its client components. */
export function enabledHrFeatures(hr: unknown): HrFeature[] {
  const settings = normalizeHrSettings(hr);
  return HR_FEATURES.filter((feature) => hrFeatureOn(settings, feature));
}

/** Whether a menu page of HRM2 shows: one of its features on. */
export function hrPageOn(hr: unknown, page: HrFeaturePage): boolean {
  return HR_PAGE_FEATURES[page].some((feature) => hrFeatureOn(hr, feature));
}

/** The menu's switch (lib/navigation/nav.ts `NavFeature`) of each HRM2 page. */
export const HR_PAGE_NAV_FEATURES = {
  approvals: "hrApprovals",
  performance: "hrPerformance",
  recruitment: "hrRecruitment",
  claims: "hrClaims",
} as const satisfies Record<HrFeaturePage, NavFeature>;

/** The HRM2 pages whose features are all switched off, as the menu hides them. */
export function hiddenHrPages(hr: unknown): NavFeature[] {
  return (Object.keys(HR_PAGE_NAV_FEATURES) as HrFeaturePage[]).filter((page) => !hrPageOn(hr, page)).map((page) => HR_PAGE_NAV_FEATURES[page]);
}

/** Every HRM2 feature switched off, as `hr:<feature>`: the reports hub hides the reports (and toolbar choices) of each. */
export function hiddenHrFeatures(hr: unknown): NavFeature[] {
  const settings = normalizeHrSettings(hr);
  return HR_FEATURES.filter((feature) => !hrFeatureOn(settings, feature)).map((feature) => `hr:${feature}` as const);
}
