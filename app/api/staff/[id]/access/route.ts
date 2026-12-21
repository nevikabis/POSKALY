import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { getStaffAccess, setStaffAccessEnd } from "@/lib/access/staff-access";
import { staffActorOf } from "@/lib/access/staff-rules";
import { isDay } from "@/lib/dates/business-time";

type Params = { id: string };

const AccessEndSchema = z.object({
  /** On the business's clock; null removes the end date. */
  accessEnds: z
    .object({
      date: z.string().refine(isDay, "Pick a date"),
      time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 18:00"),
    })
    .nullable(),
});

/** GET /api/staff/:id/access — their access end date, sign-in extension and role hours (roles review 12 + 14). */
export const GET = withApi<Params>(
  { auth: "user", permission: "staff.view" },
  async ({ session, params }) => successResponse({ access: await getStaffAccess(staffActorOf(session.user), params.id) }),
);

/**
 * PUT /api/staff/:id/access — set, move or remove the date and time their
 * access ends (on the business's clock). From then on they cannot sign in and
 * their sessions end. Never the Owner, never yourself. Roles review 19:
 * whoever may suspend them.
 */
export const PUT = withApi<Params>(
  {
    auth: "user",
    permission: "staff.suspend",
    demo: "block-mutations",
    rateLimit: { action: "staff:access-end", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    const { accessEnds } = await validateBody(request, AccessEndSchema);
    const access = await setStaffAccessEnd(staffActorOf(session.user), params.id, accessEnds, createAuditContext(request, session));
    return successResponse({ access });
  },
);
