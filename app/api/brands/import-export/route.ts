import * as z from "zod";
import { readFormBody } from "@/lib/api/form-body";
import { withApi } from "@/lib/api/handler";
import { errorResponse, successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { hasPermission } from "@/lib/access/permissions";
import { createAuditContext } from "@/lib/audit";
import { brandsCsvResponse, importBrandsCsv } from "@/lib/catalog/brand-import-export";
import { auditCatalogExport, auditCatalogImport } from "@/lib/catalog/csv-import";
import { MAX_IMPORT_FILE_BYTES } from "@/lib/products/import-limits";

const ExportQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  status: z.enum(["active", "inactive"]).optional(),
});

/**
 * GET /api/brands/import-export — the brand file for the list's search and
 * status tab. Audited: the row is the only trace a copy was taken.
 */
export const GET = withApi(
  { auth: "user", permission: "products.view", rateLimit: { action: "brands:export", preset: "lenient" } },
  async ({ request, session }) => {
    const query = validateQuery(request, ExportQuerySchema);
    const { response, rowCount } = await brandsCsvResponse(query);
    await auditCatalogExport(createAuditContext(request, session), "brand", rowCount, query);
    return response;
  },
);

/**
 * POST /api/brands/import-export — a brand CSV (multipart `file`). One
 * request, many writes, each judged the way the brand routes judge it:
 * creating needs `products.create`, editing needs `products.edit`; a row the
 * caller may not write fails with the reason, the others go through.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "products.import",
    demo: "block-mutations",
    rateLimit: { action: "brands:import", preset: "moderate" },
  },
  async ({ request, session, permissions }) => {
    const formData = await readFormBody(request);
    const file = formData.get("file");
    if (!(file instanceof File)) return errorResponse("A CSV file is required.", 400);
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      return errorResponse("This file is larger than 5 MB. Split it into smaller files and import them one at a time.", 413);
    }
    const audit = createAuditContext(request, session);
    const result = await importBrandsCsv(await file.text(), {
      audit,
      createRefusal: hasPermission(permissions, "products.create") ? undefined : "You do not have permission to create brands.",
      updateRefusal: hasPermission(permissions, "products.edit") ? undefined : "You do not have permission to edit brands.",
    });
    await auditCatalogImport(audit, "brand", file.name, result);
    return successResponse(result);
  },
);
