import { withApi } from "@/lib/api/handler";
import { productImportSampleResponse } from "@/lib/products/import-sample";

/** GET /api/products/import-export/sample — a sample file filed under this business's own categories. */
export const GET = withApi(
  { auth: "user", permission: "products.import", rateLimit: { action: "products:import-sample", preset: "lenient" } },
  async () => productImportSampleResponse(),
);
