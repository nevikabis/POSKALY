import { USER_ACCOUNT_STATUS } from "@/config/app.config";

/**
 * One status per staff member, with a precedence (ported from main-app's
 * staff-member-status): a suspended account outranks an invitation still
 * waiting, which outranks active. Shared by the table, its tabs and the CSV,
 * so the file and the screen cannot name the same person two ways.
 */
export const MEMBER_STATUSES = ["active", "invited", "suspended"] as const;
export type MemberStatus = (typeof MEMBER_STATUSES)[number];

export function resolveMemberStatus(row: { status?: string | null; hasPassword?: boolean }): MemberStatus {
  if (row.status === USER_ACCOUNT_STATUS.SUSPENDED) return "suspended";
  if (row.hasPassword === false) return "invited";
  return "active";
}
