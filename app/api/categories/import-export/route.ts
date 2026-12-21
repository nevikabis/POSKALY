import * as z from "zod";
import { readFormBody } from "@/lib/api/form-body";
import { withApi } from "@/lib/api/handler";
import { errorResponse, successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { hasPermission } from "@/lib/access/permissions";
import { createAuditContext } from "@/lib/audit";
import { categoriesCsvResponse, importCategoriesCsv } from "@/lib/catalog/category-import-export";
import { auditCatalogExport, auditCatalogImport } from "@/lib/catalog/csv-import";
import { MAX_IMPORT_FILE_BYTES } from "@/lib/products/import-limits";

const ExportQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  status: z.enum(["active", "inactive"]).optional(),
});

/**
 * GET /api/categories/import-export — the category file for the list's search
 * and status tab, in tree order. Audited: the row is the only trace a copy
 * was taken.
 */
export const GET = withApi(
  { auth: "user", permission: "products.view", rateLimit: { action: "categories:export", preset: "lenient" } },
  async ({ request, session }) => {
    const query = validateQuery(request, ExportQuerySchema);
    const { response, rowCount } = await categoriesCsvResponse(query);
    await auditCatalogExport(createAuditContext(request, session), "category", rowCount, query);
    return response;
  },
);

/**
 * POST /api/categories/import-export — a category CSV (multipart `file`). One
 * request, many writes, each judged the way the category routes judge it:
 * creating needs `products.create`, editing needs `products.edit`; a row the
 * caller may not write fails with the reason, the others go through.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "products.import",
    demo: "block-mutations",
    rateLimit: { action: "categories:import", preset: "moderate" },
  },
  async ({ request, session, permissions }) => {
    const formData = await readFormBody(request);
    const file = formData.get("file");
    if (!(file instanceof File)) return errorResponse("A CSV file is required.", 400);
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      return errorResponse("This file is larger than 5 MB. Split it into smaller files and import them one at a time.", 413);
    }
    const audit = createAuditContext(request, session);
    const result = await importCategoriesCsv(await file.text(), {
      audit,
      createRefusal: hasPermission(permissions, "products.create") ? undefined : "You do not have permission to create categories.",
      updateRefusal: hasPermission(permissions, "products.edit") ? undefined : "You do not have permission to edit categories.",
    });
    await auditCatalogImport(audit, "category", file.name, result);
    return successResponse(result);
  },
);
