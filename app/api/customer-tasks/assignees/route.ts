import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { taskAssignees, taskViewerOf } from "@/lib/customers/customer-task-list";

const QuerySchema = z.object({ customerId: z.string().trim().min(1).max(64) });

/**
 * GET /api/customer-tasks/assignees?customerId= — who a follow-up for this
 * customer can be given to: everyone active who sees customers at the
 * customer's branch, the viewer first. Without `customers.edit`, only the
 * viewer (P48).
 */
export const GET = withApi({ auth: "user", permission: "customers.view" }, async ({ request, session }) => {
  const { customerId } = validateQuery(request, QuerySchema);
  return successResponse({ people: await taskAssignees(taskViewerOf(session.user), customerId) });
});
