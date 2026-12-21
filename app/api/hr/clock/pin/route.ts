import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { auditPinChange } from "@/lib/access/audit-staff";
import { PinSchema } from "@/lib/access/staff-schemas";
import { setOwnClockPin } from "@/lib/hr/clock-pin";
import { assertHrOn } from "@/lib/hr/hr-switch";

/**
 * POST /api/hr/clock/pin — while HR is on, anyone with an HR file sets their
 * own PIN for the time clock, not only those who work the till
 * (docs/HRM_PLAN.md P9). It is the same register PIN; someone who works the
 * till keeps using POST /api/pos/operator/pin. Always the session's own
 * account; the PIN is hashed and never logged, audited or answered back.
 */
export const POST = withApi(
  { auth: "user", demo: "block-mutations", rateLimit: { action: "pos:operator:pin", preset: "strict" } },
  async ({ request, session }) => {
    await assertHrOn();
    const { pin } = await validateBody(request, PinSchema);
    await setOwnClockPin(session.user.id, pin);
    await auditPinChange(createAuditContext(request, session), { id: session.user.id, email: session.user.email }, "set-own");
    return successResponse({ hasPin: true });
  },
);
