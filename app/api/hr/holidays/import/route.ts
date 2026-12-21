import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { importHolidays } from "@/lib/hr/holidays";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { HolidayImportSchema } from "@/lib/hr/leave-schemas";

/**
 * POST /api/hr/holidays/import — holidays from a CSV file (day, name, branch code, paid) or from the rows a
 * copy proposed; `dryRun` only reads and marks them. Rows with a problem are left out and named.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "hr.manage_leave",
    rateLimit: { action: "hr:holidays:import", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.holidays.import" },
  },
  async ({ request, session }) => {
    await assertHrOn();
    const body = await validateBody(request, HolidayImportSchema);
    return successResponse(await importHolidays(body, accountingActorOf(request, session)));
  },
);
