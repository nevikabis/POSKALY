import { withApi } from "@/lib/api/handler";
import { validateQuery } from "@/lib/api/validate";
import { audit, createAuditContext } from "@/lib/audit";
import { csvFileResponse, datedCsvFilename } from "@/lib/catalog/csv";
import { listFileAnswer } from "@/lib/exports/list-file";
import { saleViewerOf } from "@/lib/sales/sale-access";
import { buildSaleExport } from "@/lib/sales/sale-export";
import { everyPage, saleFileQuery, saleListDocument } from "@/lib/sales/sale-list-documents";
import { listSales } from "@/lib/sales/sale-read";
import { filterValue, saleFilterQuery, SalesFilterSchema } from "@/lib/sales/sale-screens";

/**
 * GET /api/sales/export — the sales file for the list's filters, inside the
 * viewer's branches (`sales.view`): the detailed CSV, or (`format=pdf`,
 * `locale`) the list as the screen shows it, like every list's PDF. It reads
 * the list's own query string, so the file holds the rows the screen showed.
 * Audited: the row is the only trace a copy was taken.
 */
export const GET = withApi(
  { auth: "user", permission: "sales.view", rateLimit: { action: "sales:export", preset: "lenient" } },
  async ({ request, session }) => {
    const query = validateQuery(request, SalesFilterSchema.extend(saleFileQuery));
    const scope = saleViewerOf(session.user).scope;
    const filter = await saleFilterQuery(query);
    const metadata = {
      search: query.search,
      channel: query.channel,
      status: query.status,
      paymentStatus: query.paymentStatus,
      method: query.method,
      location: query.location,
      register: query.register,
      cashier: query.cashier,
      customer: query.customer,
      date: query.date,
      total: query.total,
      kioskOnly: query.kioskOnly,
    };
    if (query.format === "pdf") {
      await audit(createAuditContext(request, session), { action: "EXPORT", resource: "sale", changes: { summary: "Exported the sales list as a PDF" }, metadata: { ...metadata, format: "pdf" } });
      return listFileAnswer({
        format: "pdf",
        locale: query.locale,
        cookies: request.cookies,
        scope,
        locationId: filterValue(query.location) ?? null,
        date: query.date,
        rows: (limit) => everyPage(limit, (page) => listSales({ ...filter, page, limit: 100 }, scope)),
        build: saleListDocument,
      });
    }
    const { lines, count, truncated } = await buildSaleExport(filter, scope);
    await audit(createAuditContext(request, session), {
      action: "EXPORT",
      resource: "sale",
      changes: { summary: `Exported ${count} sales${truncated ? " (the first 100,000)" : ""}` },
      metadata,
    });
    return csvFileResponse(datedCsvFilename("sales"), lines);
  },
);
