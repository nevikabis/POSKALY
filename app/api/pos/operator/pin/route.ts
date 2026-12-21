import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { auditPinChange } from "@/lib/access/audit-staff";
import { PinSchema } from "@/lib/access/staff-schemas";
import { setOwnPosPin } from "@/lib/pos/operator";

/**
 * POST /api/pos/operator/pin — set the signed-in person's own register PIN
 * (from their profile or the till). Always the session's account, never a
 * switched-in colleague: a PIN is set by its owner. The PIN is hashed and
 * never logged, audited or answered back.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "pos.access",
    demo: "block-mutations",
    rateLimit: { action: "pos:operator:pin", preset: "strict" },
  },
  async ({ request, session }) => {
    const { pin } = await validateBody(request, PinSchema);
    await setOwnPosPin(session.user, pin);
    await auditPinChange(createAuditContext(request, session), { id: session.user.id, email: session.user.email }, "set-own");
    return successResponse({ hasPin: true });
  },
);
