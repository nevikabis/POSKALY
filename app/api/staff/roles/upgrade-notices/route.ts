import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { listRoleUpgradeNotices } from "@/lib/access/role-upgrade-notice";
import { staffActorOf } from "@/lib/access/staff-rules";

/**
 * GET /api/staff/roles/upgrade-notices — the roles that have not picked up
 * permissions a newer version added (roles review 3): per preset, the preset
 * keys it lacks and nobody dismissed; per custom role, the keys added to the
 * catalogue since it was last saved.
 */
export const GET = withApi({ auth: "user", permission: "staff.manage_roles" }, async ({ session }) =>
  successResponse({ notices: await listRoleUpgradeNotices(staffActorOf(session.user)) }),
);
