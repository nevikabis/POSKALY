import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validatePartialBody } from "@/lib/api/validate";
import { auditDelete, auditUpdate, createAuditContext } from "@/lib/audit";
import { SegmentPatchSchema } from "@/lib/marketing/segment-rules";
import { deleteSegment, getSegment, segmentViewerOf, updateSegment } from "@/lib/marketing/segments";

type Params = { id: string };

/** GET /api/marketing/segments/:id — one segment, with how many customers it matches today for the caller. */
export const GET = withApi<Params>({ auth: "user", permission: "marketing.view" }, async ({ session, params }) =>
  successResponse({ segment: await getSegment(params.id, segmentViewerOf(session.user)) }),
);

/** PATCH /api/marketing/segments/:id — rename a segment or change its rules. */
export const PATCH = withApi<Params>(
  {
    auth: "user",
    permission: "marketing.manage",
    rateLimit: { action: "marketing:segments:update", preset: "moderate" },
    idempotency: { routeId: "marketing.segments.update" },
  },
  async ({ request, session, params }) => {
    const input = await validatePartialBody(request, SegmentPatchSchema);
    const { before, after } = await updateSegment(params.id, input, segmentViewerOf(session.user));
    await auditUpdate(
      createAuditContext(request, session),
      "segment",
      after.id,
      { name: before.name, rules: before.rules },
      { name: after.name, rules: after.rules },
      after.name,
    );
    return successResponse({ segment: after });
  },
);

/** DELETE /api/marketing/segments/:id — an automation that used it goes to everyone with consent again. */
export const DELETE = withApi<Params>(
  {
    auth: "user",
    permission: "marketing.manage",
    rateLimit: { action: "marketing:segments:delete", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    const segment = await deleteSegment(params.id);
    await auditDelete(createAuditContext(request, session), "segment", segment.id, { name: segment.name }, segment.name);
    return successResponse({ removed: true });
  },
);
