import { withApi } from "@/lib/api/handler";
import { validateQuery } from "@/lib/api/validate";
import { audit, createAuditContext } from "@/lib/audit";
import { csvFileResponse, datedCsvFilename } from "@/lib/catalog/csv";
import { listFileAnswer } from "@/lib/exports/list-file";
import { saleViewerOf } from "@/lib/sales/sale-access";
import { everyPage, returnListDocument, saleFileQuery } from "@/lib/sales/sale-list-documents";
import { listReturns } from "@/lib/sales/sale-read";
import { filterValue, returnFilterQuery, ReturnsFilterSchema } from "@/lib/sales/sale-screens";
import { buildSaleReturnExport } from "@/lib/sales/sale-return-export";

/**
 * GET /api/sales/returns/export — the returns file for the list's filters, at
 * the caller's branches: the detailed CSV, or (`format=pdf`, `locale`) the
 * list as the screen shows it, like every list's PDF. Audited: the row is the
 * only trace a copy was taken.
 */
export const GET = withApi(
  { auth: "user", permission: "sales.view", rateLimit: { action: "sales:returns:export", preset: "lenient" } },
  async ({ request, session }) => {
    const query = validateQuery(request, ReturnsFilterSchema.extend(saleFileQuery));
    const scope = saleViewerOf(session.user).scope;
    const filter = await returnFilterQuery(query);
    const metadata = {
      search: query.search,
      location: query.location,
      date: query.date,
      method: query.method,
      reason: query.reason,
      condition: query.condition,
      exchange: query.exchange,
      cashier: query.cashier,
      amount: query.amount,
    };
    if (query.format === "pdf") {
      await audit(createAuditContext(request, session), { action: "EXPORT", resource: "saleReturn", changes: { summary: "Exported the sale returns list as a PDF" }, metadata: { ...metadata, format: "pdf" } });
      return listFileAnswer({
        format: "pdf",
        locale: query.locale,
        cookies: request.cookies,
        scope,
        locationId: filterValue(query.location) ?? null,
        date: query.date,
        rows: (limit) => everyPage(limit, (page) => listReturns({ ...filter, page, limit: 100 }, scope)),
        build: returnListDocument,
      });
    }
    const { lines, count, truncated } = await buildSaleReturnExport(filter, scope);
    await audit(createAuditContext(request, session), {
      action: "EXPORT",
      resource: "saleReturn",
      changes: { summary: `Exported ${count} sale returns${truncated ? " (the first 100,000)" : ""}` },
      metadata,
    });
    return csvFileResponse(datedCsvFilename("sale-returns"), lines);
  },
);
