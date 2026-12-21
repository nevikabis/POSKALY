import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { deleteHoliday, updateHoliday } from "@/lib/hr/holidays";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { HolidayUpdateSchema } from "@/lib/hr/leave-schemas";

/** PATCH /api/hr/holidays/:id — a holiday's day, name, branch or pay changed. */
export const PATCH = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.manage_leave",
    rateLimit: { action: "hr:holidays:update", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.holidays.update" },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    const body = await validateBody(request, HolidayUpdateSchema);
    return successResponse({ holiday: await updateHoliday(params.id, body, accountingActorOf(request, session)) });
  },
);

/** DELETE /api/hr/holidays/:id — a holiday taken off the list; leave already counted keeps its days. */
export const DELETE = withApi<{ id: string }>(
  { auth: "user", permission: "hr.manage_leave", rateLimit: { action: "hr:holidays:delete", preset: "moderate" }, demo: "allow" },
  async ({ request, params, session }) => {
    await assertHrOn();
    await deleteHoliday(params.id, accountingActorOf(request, session));
    return successResponse({ deleted: true });
  },
);
