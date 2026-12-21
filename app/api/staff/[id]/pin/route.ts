import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { auditPinChange } from "@/lib/access/audit-staff";
import { staffActorOf } from "@/lib/access/staff-rules";
import { PinSchema } from "@/lib/access/staff-schemas";
import { clearPosPinFor, setPosPinFor } from "@/lib/pos/operator";

type Params = { id: string };

const options = {
  auth: "user" as const,
  // Roles review 19: its own key, apart from editing someone.
  permission: "staff.set_pin",
  demo: "block-mutations" as const,
  rateLimit: { action: "staff:pin", preset: "strict" as const },
};

/**
 * POST /api/staff/:id/pin — set a colleague's register PIN: someone who works
 * the till, whom the caller outranks, never the Owner. The PIN is hashed
 * here and never logged, audited or sent back.
 */
export const POST = withApi<Params>(options, async ({ request, session, params }) => {
  const { pin } = await validateBody(request, PinSchema);
  const member = await setPosPinFor(staffActorOf(session.user), params.id, pin);
  await auditPinChange(createAuditContext(request, session), member, "set");
  return successResponse({ hasPin: true });
});

/** DELETE /api/staff/:id/pin — clear a colleague's PIN (forgotten, or leaving the till). */
export const DELETE = withApi<Params>(options, async ({ request, session, params }) => {
  const member = await clearPosPinFor(staffActorOf(session.user), params.id);
  await auditPinChange(createAuditContext(request, session), member, "cleared");
  return successResponse({ hasPin: false });
});
