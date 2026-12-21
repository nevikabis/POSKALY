import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { audit, createAuditContext } from "@/lib/audit";
import { customerActorOf } from "@/lib/customers/customer-actor";
import { mergeCustomers, previewCustomerMerge } from "@/lib/customers/customer-merge";
import { CustomerMergeQuerySchema, CustomerMergeSchema } from "@/lib/customers/customer-schemas";

type Params = { id: string };

/**
 * Merging two records of one customer (gap A): it edits the kept customer
 * and deletes the other, so it needs both `customers.edit` and
 * `customers.delete`.
 */
const MERGE_PERMISSIONS = ["customers.edit", "customers.delete"];

/** GET /api/customers/:id/merge?dropId= — both side by side, and what the merge would do. */
export const GET = withApi<Params>(
  { auth: "user", permission: MERGE_PERMISSIONS, permissionMode: "all" },
  async ({ request, params }) => {
    const { dropId } = validateQuery(request, CustomerMergeQuerySchema);
    return successResponse({ preview: await previewCustomerMerge(params.id, dropId) });
  },
);

/**
 * POST /api/customers/:id/merge { dropId } — moves everything of `dropId` to
 * `:id` in one transaction and deletes `dropId`. The activity log keeps the
 * dropped customer as they were.
 */
export const POST = withApi<Params>(
  {
    auth: "user",
    permission: MERGE_PERMISSIONS,
    permissionMode: "all",
    rateLimit: { action: "customers:merge", preset: "moderate" },
    // It deletes a customer: a demo visitor may not fold the demo's customers into one another.
    demo: "block-mutations",
  },
  async ({ request, session, params }) => {
    const { dropId } = await validateBody(request, CustomerMergeSchema);
    const actor = customerActorOf(session.user);
    const result = await mergeCustomers(params.id, dropId, { id: actor.id, name: actor.name });
    const droppedName = String(result.dropped.name ?? "");
    await audit(createAuditContext(request, session), {
      action: "DELETE",
      resource: "customer",
      resourceId: dropId,
      resourceName: droppedName,
      changes: {
        before: result.dropped,
        summary: `Merged customer ${droppedName} into ${result.customer.name}`,
      },
      metadata: { merge: true, mergedInto: result.customer.id, mergedIntoName: result.customer.name, moved: result.moved },
    });
    return successResponse({ customer: result.customer, moved: result.moved });
  },
);
