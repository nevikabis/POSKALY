import "server-only";

import { audit, auditRoleChange, auditUpdate, type AuditContext } from "@/lib/audit";
import type { TeamUserRow } from "@/lib/access/team-users";

/**
 * The staff screens' Activity Log entries (ported from main-app's
 * audit-staff, on F1's audit core). One entry per kind of change, so "who
 * suspended whom" and "who changed whose branches" are filters, not searches.
 * A PIN's value is never written anywhere: its entries say only that it was
 * set or cleared.
 */

/** What a staff entry records of a member: who they are, never a secret. */
export function staffAuditSnapshot(row: TeamUserRow): Record<string, unknown> {
  return {
    name: row.name,
    email: row.email,
    role: row.role?.slug ?? null,
    // Roles review 20: the roles carried beside the main one.
    extraRoles: (row.extraRoles ?? []).map((role) => role.slug),
    jobTitle: row.jobTitle,
    status: row.status,
    locationIds: row.locationIds,
    registerIds: row.registerIds,
  };
}

export async function auditStaffCreated(context: AuditContext, row: TeamUserRow, invited: boolean): Promise<void> {
  await audit(context, {
    action: "CREATE",
    resource: "user",
    resourceId: row.id,
    resourceName: row.email,
    changes: {
      after: staffAuditSnapshot(row),
      summary: invited
        ? `Added ${row.email} and invited them to set a password`
        : `Added ${row.email} with a first password`,
      summaryKey: invited ? "staffInvited" : "staffAdded",
      summaryValues: { email: row.email },
    },
  });
}

/** One entry per kind: the role, the status, then everything else. */
export async function auditStaffUpdated(context: AuditContext, before: TeamUserRow, after: TeamUserRow): Promise<void> {
  if (before.role?.id !== after.role?.id) {
    await auditRoleChange(context, after.id, before.role?.slug ?? "none", after.role?.slug ?? "none", after.email);
  }
  // Roles review 20: the extra roles given and taken, one entry.
  const extrasBefore = (before.extraRoles ?? []).map((role) => role.slug);
  const extrasAfter = (after.extraRoles ?? []).map((role) => role.slug);
  const added = (after.extraRoles ?? []).filter((role) => !extrasBefore.includes(role.slug));
  const removed = (before.extraRoles ?? []).filter((role) => !extrasAfter.includes(role.slug));
  if (added.length > 0 || removed.length > 0) {
    await audit(context, {
      action: "ROLE_CHANGE",
      resource: "user",
      resourceId: after.id,
      resourceName: after.email,
      changes: {
        before: { extraRoles: extrasBefore },
        after: { extraRoles: extrasAfter },
        fields: ["extraRoles"],
        summary: [
          `Extra roles of ${after.email}`,
          [
            added.length ? `gave ${added.map((role) => role.name).join(", ")}` : "",
            removed.length ? `took off ${removed.map((role) => role.name).join(", ")}` : "",
          ]
            .filter(Boolean)
            .join("; "),
        ].join(": "),
      },
    });
  }
  if (before.status !== after.status) {
    await audit(context, {
      action: after.status === "suspended" ? "SUSPENSION" : "STATUS_CHANGE",
      resource: "user",
      resourceId: after.id,
      resourceName: after.email,
      changes: {
        before: { status: before.status },
        after: { status: after.status },
        summary:
          after.status === "suspended"
            ? `Suspended ${after.email}; their sessions ended`
            : `Let ${after.email} sign in again`,
        summaryKey: after.status === "suspended" ? "staffSuspended" : "staffReinstated",
        summaryValues: { email: after.email },
      },
    });
  }
  // Staff review T2 (HRM §4.9): the number texts go to and the commission
  // rate are recorded too; a rate is a percent, never a sum of money.
  const rest = (row: TeamUserRow) => ({
    name: row.name,
    jobTitle: row.jobTitle,
    phone: row.phone,
    commissionRate: row.commissionRate,
    locationIds: row.locationIds,
    registerIds: row.registerIds,
    salesTargets: row.salesTargets,
  });
  if (JSON.stringify(rest(before)) !== JSON.stringify(rest(after))) {
    await auditUpdate(context, "user", after.id, rest(before), rest(after), after.email);
  }
}

export async function auditStaffRemoved(context: AuditContext, row: TeamUserRow): Promise<void> {
  await audit(context, {
    action: "DELETE",
    resource: "user",
    resourceId: row.id,
    resourceName: row.email,
    changes: {
      before: staffAuditSnapshot(row),
      summary: `Removed ${row.email}; their sessions ended`,
      summaryKey: "staffRemoved",
      summaryValues: { email: row.email },
    },
  });
}

export async function auditStaffExported(
  context: AuditContext,
  details: { rowCount: number; filters: Record<string, unknown> },
): Promise<void> {
  await audit(context, {
    action: "EXPORT",
    resource: "user",
    changes: {
      summary: `Exported ${details.rowCount} staff ${details.rowCount === 1 ? "member" : "members"} as CSV`,
      summaryKey: "staffExported",
      summaryValues: { count: details.rowCount },
    },
    metadata: { rowCount: details.rowCount, filters: details.filters },
  });
}

export async function auditPinChange(
  context: AuditContext,
  member: { id: string; email: string },
  change: "set" | "cleared" | "set-own",
): Promise<void> {
  await audit(context, {
    action: "UPDATE",
    resource: "user",
    resourceId: member.id,
    resourceName: member.email,
    changes: {
      fields: ["registerPin"],
      summary:
        change === "set-own"
          ? `${member.email} set their own register PIN`
          : change === "set"
            ? `Set the register PIN of ${member.email}`
            : `Cleared the register PIN of ${member.email}`,
      summaryKey: change === "set-own" ? "pinSetOwn" : change === "set" ? "pinSet" : "pinCleared",
      summaryValues: { email: member.email },
    },
  });
}

/** A new password given from the staff page. The password itself is never recorded. */
export async function auditStaffPasswordSet(
  context: AuditContext,
  member: { id: string; email: string },
  twoFactorReset: boolean,
): Promise<void> {
  await audit(context, {
    action: "PASSWORD_RESET",
    resource: "user",
    resourceId: member.id,
    resourceName: member.email,
    changes: {
      summary: twoFactorReset
        ? `Set a new password for ${member.email} and turned off their two-step verification`
        : `Set a new password for ${member.email}`,
      summaryKey: twoFactorReset ? "staffPasswordSetTwoFactorOff" : "staffPasswordSet",
      summaryValues: { email: member.email },
    },
    metadata: { by: "administrator", twoFactorReset },
  });
}

export async function auditRolePermissions(
  context: AuditContext,
  role: { id: string; name: string },
  before: readonly string[],
  after: readonly string[],
): Promise<void> {
  const added = after.filter((key) => !before.includes(key));
  const removed = before.filter((key) => !after.includes(key));
  if (added.length === 0 && removed.length === 0) return;
  await audit(context, {
    action: "PERMISSION_CHANGE",
    resource: "role",
    resourceId: role.id,
    resourceName: role.name,
    changes: {
      before: { permissions: [...before] },
      after: { permissions: [...after] },
      summary: [
        added.length ? `granted ${added.join(", ")}` : "",
        removed.length ? `withdrew ${removed.join(", ")}` : "",
      ]
        .filter(Boolean)
        .join("; "),
    },
  });
}
