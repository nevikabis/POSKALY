import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { employeePrivacyStatus, eraseEmployeeNow } from "@/lib/hr/privacy";

type Params = { id: string };

const EraseSchema = z.object({
  /** The person's name as on the file, typed to confirm (P34). */
  confirmName: z.string().trim().min(1).max(200),
});

/**
 * GET /api/hr/employees/:id/erase — what the file's Privacy card offers its
 * viewer: "Erase now" and the export are the owner's; when the retention
 * setting will erase it.
 */
export const GET = withApi<Params>({ auth: "user", permission: "hr.view_private" }, async ({ request, session, params }) => {
  await assertHrOn();
  return successResponse({ privacy: await employeePrivacyStatus(hrActorOf(request, session), params.id) });
});

/**
 * POST /api/hr/employees/:id/erase — the owner erases a former employee's
 * personal details now (P34), typing their name to confirm. Their hours and
 * pay history stay. Cannot be undone.
 */
export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "hr.view_private",
    demo: "block-mutations",
    idempotency: { routeId: "hr.employees.erase" },
    rateLimit: { action: "hr:employees:erase", preset: "strict" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    const input = await validateBody(request, EraseSchema);
    return successResponse({ erasure: await eraseEmployeeNow(hrActorOf(request, session), params.id, input) });
  },
);
