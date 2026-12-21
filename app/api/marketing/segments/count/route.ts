import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { SegmentCountBodySchema } from "@/lib/marketing/segment-rules";
import { countSegment, segmentViewerOf } from "@/lib/marketing/segments";

/**
 * POST /api/marketing/segments/count — the builder's live count: how many
 * customers rules not saved yet match today, for the caller. A read sent as a
 * POST (the rules are a body); it writes nothing.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "marketing.view",
    rateLimit: { action: "marketing:segments:count", preset: "lenient" },
    demo: "allow",
  },
  async ({ request, session }) => {
    const { rules } = await validateBody(request, SegmentCountBodySchema);
    return successResponse({ count: await countSegment(rules, segmentViewerOf(session.user)) });
  },
);
