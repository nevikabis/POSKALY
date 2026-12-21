import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { createManualTask, listCustomerTasks, taskToday, taskViewerOf } from "@/lib/customers/customer-task-list";
import { NewTaskSchema, TaskListSchema } from "@/lib/customers/customer-task-rules";

/**
 * GET /api/customer-tasks?who=&status=&from=&to=&locationId=&customerId=&page=
 * — follow-up tasks (docs/CRM_PLAN.md P48), with the figures above the list.
 * `who=mine` (the default): the viewer's own (`customers.view`);
 * `who=everyone`: every task at their branches (`customers.edit`, else 403).
 */
export const GET = withApi({ auth: "user", permission: "customers.view" }, async ({ request, session }) => {
  const query = validateQuery(request, TaskListSchema);
  const today = await taskToday();
  return successResponse({
    today,
    ...(await listCustomerTasks(
      taskViewerOf(session.user),
      {
        who: query.who ?? "mine",
        status: query.status ?? "open",
        from: query.from,
        to: query.to,
        locationId: query.locationId,
        customerId: query.customerId,
        page: query.page ?? 1,
        limit: query.limit ?? 25,
      },
      today,
    )),
  });
});

/**
 * POST /api/customer-tasks — a follow-up made by hand for a customer
 * (`manual`): for oneself (`customers.view`), or given to someone else who
 * sees customers at the customer's branch (`customers.edit`).
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "customers.view",
    rateLimit: { action: "customer-tasks:create", preset: "moderate" },
    idempotency: { routeId: "customer-tasks.create" },
  },
  async ({ request, session }) => {
    const input = await validateBody(request, NewTaskSchema);
    const task = await createManualTask(taskViewerOf(session.user), input, createAuditContext(request, session));
    return createdResponse({ task });
  },
);
