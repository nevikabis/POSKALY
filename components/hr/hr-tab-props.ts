import type { Settings } from "@/components/settings/types";
import type { HrFeature } from "@/lib/hr/hr-features";

/**
 * What W0's HR pages hand the components later tabs fill in
 * (docs/HRM_PLAN.md §6.2), so a tab builds its part without changing the
 * page: the viewer's permission keys, and on an employee's file the
 * employee's id. Data comes from each tab's own API, which checks the same
 * keys and strips what the viewer may not see (`employeeView`, P4).
 */

/** A page's content, or a tab of Attendance or Payroll. */
export interface HrContentProps {
  permissions: readonly string[];
  /** HRM2: the features switched on in Settings → HR (lib/hr/hr-features.ts); none when not given. */
  features?: readonly HrFeature[];
}

/** A tab or a card on an employee's file (/hr/employees/[id]). */
export interface EmployeeTabProps {
  employeeId: string;
  permissions: readonly string[];
  /** HRM2: the features switched on in Settings → HR; none when not given. */
  features?: readonly HrFeature[];
}

/** A card of Settings → HR: the settings being edited, and the form's writer. */
export interface HrSettingsCardProps {
  settings: Settings;
  updateField: (path: string, value: unknown) => void;
}
