import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { listFlaggedSerials } from "@/lib/inventory/serials";

/**
 * GET /api/serials/flagged — CRM 2 P36: the units an offline sale named while
 * they were not on its shelf, newest first, at the caller's branches: the
 * managers' list to check.
 */
export const GET = withApi(
  { auth: "user", permission: "inventory.adjust", rateLimit: { action: "inventory:serials:flagged", preset: "lenient" } },
  async ({ session }) => successResponse({ items: await listFlaggedSerials(inventoryViewerOf(session.user)) }),
);
