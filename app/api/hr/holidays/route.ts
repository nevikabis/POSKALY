import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { accountingActorOf, accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { createHoliday, listHolidays } from "@/lib/hr/holidays";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { HolidayListQuerySchema, HolidaySchema } from "@/lib/hr/leave-schemas";

/** GET /api/hr/holidays[?year=&location=] — the holidays the viewer sees: every branch's and their own branches'. */
export const GET = withApi({ auth: "user", permission: "hr.view", rateLimit: { action: "hr:holidays", preset: "lenient" } }, async ({ request, session }) => {
  await assertHrOn();
  const query = validateQuery(request, HolidayListQuerySchema);
  return successResponse({ holidays: await listHolidays(query, accountingViewerOf(session.user)) });
});

/** POST /api/hr/holidays — a holiday for every branch (needs every branch) or one (P22); one a day per branch. */
export const POST = withApi(
  {
    auth: "user",
    permission: "hr.manage_leave",
    rateLimit: { action: "hr:holidays:create", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.holidays.create" },
  },
  async ({ request, session }) => {
    await assertHrOn();
    const body = await validateBody(request, HolidaySchema);
    return createdResponse({ holiday: await createHoliday(body, accountingActorOf(request, session)) });
  },
);
