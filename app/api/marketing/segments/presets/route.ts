import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { segmentPresets } from "@/lib/marketing/segment-presets";
import { segmentViewerOf } from "@/lib/marketing/segments";

/**
 * GET /api/marketing/segments/presets — the builder's ready-made groups
 * (CRM §13.4 P28, P29): each one's rules, filled from the caller's own
 * buyers at their branches. A 403 without the permission to view sales.
 */
export const GET = withApi(
  { auth: "user", permission: "marketing.manage", rateLimit: { action: "marketing:segments:presets", preset: "lenient" } },
  async ({ session }) => successResponse(await segmentPresets(segmentViewerOf(session.user))),
);
