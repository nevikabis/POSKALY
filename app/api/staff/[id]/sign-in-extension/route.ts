import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { clearSignInExtension, grantSignInExtension } from "@/lib/access/staff-access";
import { staffActorOf } from "@/lib/access/staff-rules";
import { MAX_SIGN_IN_EXTENSION_MINUTES } from "@/lib/auth/sign-in-hours";

type Params = { id: string };

const ExtensionSchema = z.object({ minutes: z.number().int().min(1).max(MAX_SIGN_IN_EXTENSION_MINUTES) });

/**
 * POST /api/staff/:id/sign-in-extension — let them sign in outside their
 * role's hours for the next `minutes` (roles review 12): a one-time leave
 * that runs out on its own. Roles review 19: whoever may suspend them.
 */
export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "staff.suspend",
    demo: "block-mutations",
    rateLimit: { action: "staff:sign-in-extension", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    const { minutes } = await validateBody(request, ExtensionSchema);
    const access = await grantSignInExtension(staffActorOf(session.user), params.id, minutes, createAuditContext(request, session));
    return successResponse({ access });
  },
);

/** DELETE /api/staff/:id/sign-in-extension — end their extension early. */
export const DELETE = withApi<Params>(
  {
    auth: "user",
    permission: "staff.suspend",
    demo: "block-mutations",
    rateLimit: { action: "staff:sign-in-extension", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    const access = await clearSignInExtension(staffActorOf(session.user), params.id, createAuditContext(request, session));
    return successResponse({ access });
  },
);
