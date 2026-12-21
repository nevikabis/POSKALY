import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { audit, createAuditContext } from "@/lib/audit";
import { scopeOf } from "@/lib/access/scope";
import { PinSchema } from "@/lib/access/staff-schemas";
import { clearEmployeeClockPin, clockPinStateOf, setEmployeeClockPin, type ClockPerson } from "@/lib/hr/clock-pin";
import { assertHrOn } from "@/lib/hr/hr-switch";
import type { NextRequest } from "next/server";
import type { ApiSession } from "@/lib/api/handler";

type Params = { id: string };

/**
 * /api/hr/employees/:id/pin — the clock PIN of an employee without a login
 * (docs/HRM_PLAN.md P9). Someone with a login uses their register PIN, set on
 * the Team page or their profile; this route refuses them and says so. The
 * PIN is hashed and never logged, audited or answered back: the activity log
 * records only that it was set or cleared.
 */

/** GET — whether a PIN is set (and locked), never the PIN. */
export const GET = withApi<Params>(
  { auth: "user", permission: "hr.view", rateLimit: { action: "hr:pin:read", preset: "lenient" } },
  async ({ session, params }) => {
    await assertHrOn();
    return successResponse(await clockPinStateOf(params.id, scopeOf(session.user)));
  },
);

async function auditPin(request: NextRequest, session: ApiSession, person: ClockPerson, change: "set" | "cleared") {
  await audit(createAuditContext(request, session), {
    action: "UPDATE",
    resource: "employee",
    resourceId: person._id,
    resourceName: `${person.name} (${person.code})`,
    changes: {
      fields: ["clockPin"],
      summary: change === "set" ? `Set the clock PIN of ${person.name}` : `Cleared the clock PIN of ${person.name}`,
    },
  });
}

const writeOptions = {
  auth: "user" as const,
  permission: "hr.manage_employees",
  // Demo (P38): a PIN is a sign-in secret, as a register PIN is.
  demo: "block-mutations" as const,
  rateLimit: { action: "hr:pin", preset: "strict" as const },
};

/** POST — set or replace the PIN. */
export const POST = withApi<Params>(writeOptions, async ({ request, session, params }) => {
  await assertHrOn();
  const { pin } = await validateBody(request, PinSchema);
  const person = await setEmployeeClockPin(params.id, pin, scopeOf(session.user));
  await auditPin(request, session, person, "set");
  return successResponse({ hasPin: true });
});

/** DELETE — clear the PIN (forgotten, or leaving). */
export const DELETE = withApi<Params>(writeOptions, async ({ request, session, params }) => {
  await assertHrOn();
  const person = await clearEmployeeClockPin(params.id, scopeOf(session.user));
  await auditPin(request, session, person, "cleared");
  return successResponse({ hasPin: false });
});
