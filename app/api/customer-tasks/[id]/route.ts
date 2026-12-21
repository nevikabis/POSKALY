import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { closeCustomerTask, taskViewerOf } from "@/lib/customers/customer-task-list";
import { CloseTaskSchema } from "@/lib/customers/customer-task-rules";

type Params = { id: string };

/**
 * PATCH /api/customer-tasks/:id `{status: "done" | "cancelled"}` — finish or
 * cancel an open follow-up: the one it is given to (`customers.view`), or
 * someone who may change customers at its branch (`customers.edit`). Already
 * closed: 409.
 */
export const PATCH = withApi<Params>(
  {
    auth: "user",
    permission: "customers.view",
    rateLimit: { action: "customer-tasks:update", preset: "moderate" },
    idempotency: { routeId: "customer-tasks.update" },
  },
  async ({ request, session, params }) => {
    const { status } = await validateBody(request, CloseTaskSchema);
    const task = await closeCustomerTask(taskViewerOf(session.user), params.id, status, createAuditContext(request, session));
    return successResponse({ task });
  },
);
