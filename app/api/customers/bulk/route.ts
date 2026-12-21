import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { audit, createAuditContext } from "@/lib/audit";
import { bulkUpdateCustomers } from "@/lib/customers/customer-bulk";
import { CustomerBulkSchema } from "@/lib/customers/customer-schemas";

/**
 * POST /api/customers/bulk { ids, action, groupId?, tag? } — one change to the
 * list's selection (at most one page, 100): a group or none, a tag added or
 * taken off, archived or restored. Answers how many it changed. One activity
 * log entry names every id.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "customers.edit",
    rateLimit: { action: "customers:bulk", preset: "moderate" },
    // It archives a page of customers at once: a demo visitor may not empty the demo's list.
    demo: "block-mutations",
  },
  async ({ request, session }) => {
    const input = await validateBody(request, CustomerBulkSchema);
    const result = await bulkUpdateCustomers(input);
    await audit(createAuditContext(request, session), {
      action: "BULK_ACTION",
      resource: "customer",
      changes: {
        after: {
          action: input.action,
          ...(input.groupId !== undefined ? { groupId: input.groupId } : {}),
          ...(input.tag ? { tag: input.tag } : {}),
        },
        summary: `Bulk ${input.action.replace("_", " ")} on ${input.ids.length} customers (${result.changed} changed)`,
      },
      metadata: { ids: input.ids, matched: result.matched, changed: result.changed },
    });
    return successResponse(result);
  },
);
