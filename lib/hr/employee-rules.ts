/**
 * The pure rules of an HR file (docs/HRM_PLAN.md P6, §4.2), apart from the
 * database so a test can walk every case.
 */

/**
 * Why `managerId` cannot be who `employeeId` reports to, or null when it can:
 * nobody reports to themselves, and no chain goes round in a circle
 * (A → B → A). `managerOf` maps each employee to who they report to now.
 */
export function reportsToProblem(
  employeeId: string,
  managerId: string | null,
  managerOf: ReadonlyMap<string, string | null>,
): "self" | "circle" | null {
  if (!managerId) return null;
  if (managerId === employeeId) return "self";
  const seen = new Set<string>([employeeId]);
  let current: string | null = managerId;
  while (current) {
    if (seen.has(current)) return current === employeeId ? "circle" : null;
    seen.add(current);
    current = managerOf.get(current) ?? null;
  }
  return null;
}

/**
 * Whether someone limited to some branches sees an HR file: its home branch or
 * one of the branches they also work at is theirs (§4.2). Null branches: every
 * branch, so every file.
 */
export function employeeInScope(
  scopeLocationIds: readonly string[] | null,
  employee: { homeLocationId: string; otherLocationIds: readonly string[] },
): boolean {
  if (scopeLocationIds === null) return true;
  const mine = new Set(scopeLocationIds);
  return mine.has(employee.homeLocationId) || employee.otherLocationIds.some((id) => mine.has(id));
}

/** Work days as stored: each day once, 0 (Sunday) to 6, in week order. */
export function normalizeWorkDays(days: readonly number[]): number[] {
  return [...new Set(days.filter((day) => Number.isInteger(day) && day >= 0 && day <= 6))].sort((a, b) => a - b);
}
