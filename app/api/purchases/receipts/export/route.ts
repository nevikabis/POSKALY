import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { validateQuery } from "@/lib/api/validate";
import { audit, createAuditContext } from "@/lib/audit";
import { csvFileResponse, datedCsvFilename } from "@/lib/catalog/csv";
import { listFileAnswer } from "@/lib/exports/list-file";
import { listGoodsReceipts } from "@/lib/purchasing/goods-receipts";
import { goodsReceiptListDocument } from "@/lib/purchasing/purchase-list-documents";
import { buildGoodsReceiptExport } from "@/lib/purchasing/goods-receipt-export";
import { purchasingViewerOf } from "@/lib/purchasing/purchasing-actor";
import { GoodsReceiptListQuerySchema } from "@/lib/purchasing/purchasing-schemas";

/** The file asked for: the data file by default, or the PDF; and the language a PDF is written in. */
const EXPORT_QUERY = { format: z.enum(["csv", "pdf"]).default("csv"), locale: z.string().trim().max(10).optional() };

/**
 * GET /api/purchases/receipts/export — the goods received file for the list's
 * filters, at the caller's branches: the data file (CSV), or the list as the
 * other lists print it (`format=pdf`, in `locale`). Audited: the row is the
 * only trace a copy was taken.
 */
export const GET = withApi(
  { auth: "user", permission: "purchasing.view", rateLimit: { action: "purchases:receipts:export", preset: "lenient" } },
  async ({ request, session }) => {
    const query = validateQuery(request, GoodsReceiptListQuerySchema.extend(EXPORT_QUERY));
    const viewer = purchasingViewerOf(session.user);
    if (query.format === "pdf") {
      await audit(createAuditContext(request, session), {
        action: "EXPORT",
        resource: "purchase",
        changes: { summary: "Exported the goods received list as a PDF" },
        metadata: { search: query.search, billing: query.billing, location: query.location, supplierId: query.supplierId, purchaseOrderId: query.purchaseOrderId, date: query.date },
      });
      return listFileAnswer({
        format: "pdf",
        locale: query.locale,
        cookies: request.cookies,
        scope: viewer.scope,
        locationId: query.location,
        date: query.date,
        rows: async (limit) => (await listGoodsReceipts({ ...query, page: 1, limit }, viewer)).items,
        build: goodsReceiptListDocument,
      });
    }
    const { lines, count, truncated } = await buildGoodsReceiptExport(query, viewer);
    await audit(createAuditContext(request, session), {
      action: "EXPORT",
      resource: "purchase",
      changes: { summary: `Exported ${count} goods receipts${truncated ? " (the first 100,000)" : ""}` },
      metadata: { search: query.search, billing: query.billing, location: query.location, supplierId: query.supplierId, purchaseOrderId: query.purchaseOrderId, date: query.date },
    });
    return csvFileResponse(datedCsvFilename("goods-received"), lines);
  },
);
