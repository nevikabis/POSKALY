import "server-only";

import { ApiError } from "@/lib/api/errors";
import { enabledHrFeatures, hrFeatureOn, type HrFeature } from "@/lib/hr/hr-features";
import { hrSwitchedOn } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * Settings → HR → HR (docs/HRM_PLAN.md D1, P37): the one switch for the
 * whole feature, off for every business until its owner turns it on.
 *
 * Off, HR is hidden everywhere (the menu, the pages, the till's clock button,
 * My work, the HR reports and widgets) and every HR route refuses with 409
 * `HR_OFF` (`assertHrOn`, called first by each); the jobs do nothing. Nothing
 * is deleted: the employees, hours, leave and pay stay, journals already
 * posted stay in the books, and switching on brings it all back. Two things
 * run whatever it says: a new login still gets its HR file
 * (lib/hr/employee-core.ts), and the commission history (P28 a).
 */

export const HR_OFF_MESSAGE = "HR is switched off in Settings → HR";

/** An HR action refused while HR is switched off: 409 `HR_OFF`. */
export class HrOffError extends ApiError {
  constructor() {
    super(HR_OFF_MESSAGE, 409, "HR_OFF");
    this.name = "HrOffError";
  }
}

type SettingsLike = { hr?: unknown };

/** Whether HR is switched on, from the given settings or the request's read. */
export async function hrOn(settings?: SettingsLike): Promise<boolean> {
  return hrSwitchedOn((settings ?? (await getSettingsLean())).hr);
}

/** Refuses (`HrOffError`) while HR is switched off. */
export async function assertHrOn(settings?: SettingsLike): Promise<void> {
  if (!(await hrOn(settings))) throw new HrOffError();
}

/**
 * HRM2 (docs/HRM2_PLAN.md E6, §4.0): every feature has its own switch in
 * Settings → HR. While one is off its routes refuse with 409
 * `HR_FEATURE_OFF`, naming the feature (`details.feature`), so the screen can
 * say which switch to turn on. Routes call `assertHrOn` first, then this.
 */
export const HR_FEATURE_OFF_MESSAGE = "This HR feature is switched off in Settings → HR";

export class HrFeatureOffError extends ApiError {
  constructor(readonly feature: HrFeature) {
    super(HR_FEATURE_OFF_MESSAGE, 409, "HR_FEATURE_OFF");
    this.name = "HrFeatureOffError";
    this.details = { feature };
  }
}

/** Whether an HRM2 feature is on (HR on as well), from the given settings or the request's read. */
export async function hrFeatureEnabled(feature: HrFeature, settings?: SettingsLike): Promise<boolean> {
  return hrFeatureOn((settings ?? (await getSettingsLean())).hr, feature);
}

/** Every HRM2 feature switched on, for a page to hand its components (`features`). */
export async function hrFeaturesOn(settings?: SettingsLike): Promise<HrFeature[]> {
  return enabledHrFeatures((settings ?? (await getSettingsLean())).hr);
}

/** Refuses (`HrFeatureOffError`) while the feature, or HR itself, is switched off. */
export async function assertHrFeature(feature: HrFeature, settings?: SettingsLike): Promise<void> {
  if (!(await hrFeatureEnabled(feature, settings))) throw new HrFeatureOffError(feature);
}
