import { withApi } from "@/lib/api/handler";
import { csvFileResponse } from "@/lib/catalog/csv";
import { openingStockSampleLines } from "@/lib/inventory/opening-stock";

/** GET /api/inventory/opening/sample — a sample opening-stock file with every column. */
export const GET = withApi(
  { auth: "user", permission: "inventory.adjust", rateLimit: { action: "inventory:opening:sample", preset: "lenient" } },
  async () => csvFileResponse("opening-stock-sample.csv", openingStockSampleLines()),
);
