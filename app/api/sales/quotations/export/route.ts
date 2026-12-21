import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { validateQuery } from "@/lib/api/validate";
import { audit, createAuditContext } from "@/lib/audit";
import { csvFileResponse, datedCsvFilename } from "@/lib/catalog/csv";
import { listFileAnswer } from "@/lib/exports/list-file";
import { buildQuotationExport, quotationExportRows, quotationListDocument } from "@/lib/sales/quotations/quotation-export";
import { assertQuotationsOn } from "@/lib/sales/quotations/quotation-switch";
import { QuotationListQuerySchema, quotationViewerOf } from "@/lib/sales/quotations/quotations";

/** The file asked for: the data file by default, or the PDF; and the language a PDF is written in. */
const EXPORT_QUERY = { format: z.enum(["csv", "pdf"]).default("csv"), locale: z.string().trim().max(10).optional() };

/**
 * GET /api/sales/quotations/export — the quotation file for the list's
 * filters, at the caller's branches: the data file (CSV), or the list as the
 * other lists print it (`format=pdf`, in `locale`). Audited: the row is the
 * only trace a copy was taken. 404 while quotations are switched off.
 */
export const GET = withApi(
  { auth: "user", permission: "quotations.view", rateLimit: { action: "sales:quotations:export", preset: "lenient" } },
  async ({ request, session }) => {
    await assertQuotationsOn();
    const query = validateQuery(request, QuotationListQuerySchema.extend(EXPORT_QUERY));
    const viewer = quotationViewerOf(session.user);
    const filters = { search: query.search, status: query.status, location: query.location, customerId: query.customerId, date: query.date };
    if (query.format === "pdf") {
      await audit(createAuditContext(request, session), {
        action: "EXPORT",
        resource: "quotation",
        changes: { summary: "Exported the quotation list as a PDF" },
        metadata: filters,
      });
      return listFileAnswer({
        format: "pdf",
        locale: query.locale,
        cookies: request.cookies,
        scope: viewer.scope,
        locationId: query.location,
        date: query.date,
        rows: async (limit) => (await quotationExportRows(query, viewer, limit)).rows,
        build: quotationListDocument,
      });
    }
    const { lines, count, truncated } = await buildQuotationExport(query, viewer);
    await audit(createAuditContext(request, session), {
      action: "EXPORT",
      resource: "quotation",
      changes: { summary: `Exported ${count} quotations${truncated ? " (the first 100,000)" : ""}` },
      metadata: filters,
    });
    return csvFileResponse(datedCsvFilename("quotations"), lines);
  },
);
