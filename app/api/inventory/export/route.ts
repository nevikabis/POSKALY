import { fileLocale, serverTranslate } from "@/lib/accounting/statements/statement-request";
import { withApi } from "@/lib/api/handler";
import { validateQuery } from "@/lib/api/validate";
import { audit, createAuditContext } from "@/lib/audit";
import { datedCsvFilename } from "@/lib/catalog/csv";
import { csvResponse } from "@/lib/exports/csv";
import { listFileAnswer } from "@/lib/exports/list-file";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { buildInventoryExport, INVENTORY_EXPORT_MAX_ROWS } from "@/lib/inventory/inventory-export";
import { fetchInventoryList } from "@/lib/inventory/inventory-list";
import { stockListDocument } from "@/lib/inventory/inventory-list-documents";
import { InventoryExportQuerySchema } from "@/lib/inventory/inventory-schemas";

/**
 * GET /api/inventory/export — the inventory list's file for the list's own
 * query string: every row inside the viewer's branches, not the page on
 * screen (`inventory.view`; value only with `products.view_cost`), with the
 * column names in the screen's language (`locale`); `format=pdf`, the list as
 * the other lists print it. Audited: the row is the only trace a copy was
 * taken.
 */
export const GET = withApi(
  { auth: "user", permission: "inventory.view", rateLimit: { action: "inventory:export", preset: "lenient" } },
  async ({ request, session }) => {
    const { locale, format, ...query } = validateQuery(request, InventoryExportQuerySchema);
    const viewer = inventoryViewerOf(session.user);
    if (format === "pdf") {
      await audit(createAuditContext(request, session), {
        action: "EXPORT",
        resource: "inventory",
        changes: { summary: "Exported the inventory list as a PDF" },
        metadata: { search: query.search, location: query.location, stockLevel: query.stockLevel, barcodeStatus: query.barcodeStatus },
      });
      return listFileAnswer({
        format,
        locale,
        cookies: request.cookies,
        scope: viewer.scope,
        locationId: query.location,
        rows: async (limit) => (await fetchInventoryList({ ...query, page: 1, limit }, viewer)).items,
        build: stockListDocument,
      });
    }
    const t = await serverTranslate(fileLocale(locale, request.cookies));
    const { body, count, truncated } = await buildInventoryExport(query, viewer, t);
    await audit(createAuditContext(request, session), {
      action: "EXPORT",
      resource: "inventory",
      changes: { summary: `Exported ${count} inventory rows${truncated ? ` (the first ${INVENTORY_EXPORT_MAX_ROWS.toLocaleString("en")})` : ""}` },
      metadata: { search: query.search, location: query.location, stockLevel: query.stockLevel, barcodeStatus: query.barcodeStatus },
    });
    return csvResponse(datedCsvFilename("inventory"), body);
  },
);
