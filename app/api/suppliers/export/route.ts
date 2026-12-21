import { withApi } from "@/lib/api/handler";
import { validateQuery } from "@/lib/api/validate";
import { audit, createAuditContext } from "@/lib/audit";
import { csvFileResponse, datedCsvFilename } from "@/lib/catalog/csv";
import { buildSupplierExport } from "@/lib/suppliers/supplier-export";
import { SupplierListQuerySchema } from "@/lib/suppliers/supplier-schemas";
import { canSeeSupplierBalance } from "@/lib/suppliers/suppliers";
import { supplierBalanceViewOf } from "@/lib/suppliers/supplier-branch-payable";

/** GET /api/suppliers/export — the supplier file for the list's filters; the Payable column with `suppliers.view_balance`. Audited. */
export const GET = withApi(
  {
    auth: "user",
    permission: "suppliers.import",
    rateLimit: { action: "suppliers:export", preset: "lenient" },
  },
  async ({ request, session, permissions }) => {
    const query = validateQuery(request, SupplierListQuerySchema);
    // G8: someone limited to some branches exports what those branches owe.
    const view = await supplierBalanceViewOf(session.user);
    const { lines, count } = await buildSupplierExport(query, { showBalance: canSeeSupplierBalance(permissions), ...view });
    await audit(createAuditContext(request, session), {
      action: "EXPORT",
      resource: "supplier",
      changes: { summary: `Exported ${count} suppliers` },
      metadata: { search: query.search, status: query.status, tag: query.tag },
    });
    return csvFileResponse(datedCsvFilename("suppliers"), lines);
  },
);
