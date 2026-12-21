import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { roleHistory } from "@/lib/access/roles";

type Params = { id: string };

/**
 * GET /api/staff/roles/:id/history — the role's latest changes from the
 * Activity log: who, when, what (roles review 9). The whole log, filtered to
 * the role, stays behind `activity.view`.
 */
export const GET = withApi<Params>(
  { auth: "user", permission: "staff.manage_roles" },
  async ({ params }) => successResponse({ history: await roleHistory(params.id) }),
);
