import type { LocationRow } from "./locations";

/**
 * CLN-A (D-941): a branch as someone who works there sees it (locations/permissions.ts BRANCH_WORK_PERMISSIONS): enough
 * to choose it in a picker and read its clock, nothing of its settings. Pure.
 */
export interface WorkplaceRow {
  id: string;
  name: string;
  code: string;
  isDefault: boolean;
  isActive: boolean;
  timezone: string;
}

export function workplaceOf(row: LocationRow): WorkplaceRow {
  return { id: row.id, name: row.name, code: row.code, isDefault: row.isDefault, isActive: row.isActive, timezone: row.timezone };
}
