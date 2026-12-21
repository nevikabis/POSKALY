import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { getRoleSecurity, updateRoleSecurity } from "@/lib/access/role-security";
import { staffActorOf } from "@/lib/access/staff-rules";
import { MAX_ROSTER_MARGIN_MINUTES } from "@/lib/auth/access-gates";
import { signInTimeZone } from "@/lib/auth/access-gates-server";
import { SignInHoursSchema } from "@/lib/auth/sign-in-hours";

type Params = { id: string };

const RoleSecuritySchema = z
  .object({
    signInHours: SignInHoursSchema,
    requireTwoFactor: z.boolean(),
    /** HRM P36: sign in only around a published shift, or while clocked in. */
    signInByRoster: z.boolean(),
    signInRosterMarginMinutes: z.number().int().min(0).max(MAX_ROSTER_MARGIN_MINUTES),
    /** The version the editor loaded: a save over someone else's is refused. */
    expectedVersion: z.iso.datetime().nullable(),
  })
  .partial()
  .refine(
    (value) =>
      value.signInHours !== undefined ||
      value.requireTwoFactor !== undefined ||
      value.signInByRoster !== undefined ||
      value.signInRosterMarginMinutes !== undefined,
    { message: "Nothing to change" },
  );

/** GET /api/staff/roles/:id/security — the role's sign-in hours and two-step rule (roles review 12 + 13). */
export const GET = withApi<Params>(
  { auth: "user", permission: "staff.manage_roles" },
  // The hours are read on the business's clock: the card says which one.
  async ({ params }) => successResponse({ security: await getRoleSecurity(params.id), timeZone: await signInTimeZone() }),
);

/**
 * PATCH /api/staff/roles/:id/security — set the role's sign-in hours (on the
 * business's clock) and whether its holders must use two-step verification.
 * Takes effect on each holder's next request; never limits the Owner.
 */
export const PATCH = withApi<Params>(
  {
    auth: "user",
    permission: "staff.manage_roles",
    demo: "block-mutations",
    rateLimit: { action: "roles:security", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    const input = await validateBody(request, RoleSecuritySchema);
    const security = await updateRoleSecurity(
      staffActorOf(session.user),
      params.id,
      input,
      createAuditContext(request, session),
    );
    return successResponse({ security });
  },
);
