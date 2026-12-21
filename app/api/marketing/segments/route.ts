import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { auditCreate, createAuditContext } from "@/lib/audit";
import { SegmentBodySchema } from "@/lib/marketing/segment-rules";
import { createSegment, listSegments, segmentViewerOf } from "@/lib/marketing/segments";

/**
 * GET /api/marketing/segments — every segment, newest first, each with how
 * many customers it matches today for the caller (their branches only when
 * limited to some, CRM P20; null when its rules need what they may not read).
 */
export const GET = withApi(
  { auth: "user", permission: "marketing.view", rateLimit: { action: "marketing:segments", preset: "lenient" } },
  async ({ session }) => successResponse({ segments: await listSegments(segmentViewerOf(session.user)) }),
);

/** POST /api/marketing/segments — a new segment: a name and its rules (CRM §4.7). */
export const POST = withApi(
  {
    auth: "user",
    permission: "marketing.manage",
    rateLimit: { action: "marketing:segments:create", preset: "moderate" },
    idempotency: { routeId: "marketing.segments.create" },
  },
  async ({ request, session }) => {
    const input = await validateBody(request, SegmentBodySchema);
    const segment = await createSegment(input, { userId: session.user.id }, segmentViewerOf(session.user));
    await auditCreate(createAuditContext(request, session), "segment", segment.id, { name: segment.name, rules: segment.rules }, segment.name);
    return createdResponse({ segment });
  },
);
