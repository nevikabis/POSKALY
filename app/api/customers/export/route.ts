import { withApi } from "@/lib/api/handler";
import { validateQuery } from "@/lib/api/validate";
import { audit, createAuditContext } from "@/lib/audit";
import { csvFileResponse, datedCsvFilename } from "@/lib/catalog/csv";
import { customerDuesReadable } from "@/lib/customers/customer-actor";
import { buildCustomerExport } from "@/lib/customers/customer-export";
import { CustomerListQuerySchema } from "@/lib/customers/customer-schemas";
import { segmentViewerOf } from "@/lib/marketing/segments";

/**
 * GET /api/customers/export — the customer file for the list's filters, in
 * the import template's columns (so it goes back in as it came out) plus
 * balances and status. Audited: the row is the only trace a copy was taken.
 */
export const GET = withApi(
  {
    auth: "user",
    permission: "customers.import",
    rateLimit: { action: "customers:export", preset: "lenient" },
  },
  async ({ request, session }) => {
    const query = validateQuery(request, CustomerListQuerySchema);
    const { lines, count, truncated } = await buildCustomerExport(query, {
      dues: customerDuesReadable(session.user.permissions),
      segmentViewer: segmentViewerOf(session.user),
    });
    await audit(createAuditContext(request, session), {
      action: "EXPORT",
      resource: "customer",
      changes: { summary: `Exported ${count} customers${truncated ? " (the first 100,000)" : ""}` },
      metadata: { search: query.search, status: query.status, groupId: query.groupId, tag: query.tag },
    });
    return csvFileResponse(datedCsvFilename("customers"), lines);
  },
);
