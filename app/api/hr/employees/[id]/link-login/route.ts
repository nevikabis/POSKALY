import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { LinkLoginSchema } from "@/lib/hr/employee-schemas";
import { linkExistingLogin } from "@/lib/hr/employees";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";

/**
 * POST /api/hr/employees/:id/link-login — "Link an existing login" (§4.2):
 * only while the login's own HR file is empty; otherwise 409 with that file.
 * A login is a staff account: it takes `staff.edit` as well.
 */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: ["hr.manage_employees", "staff.edit"],
    permissionMode: "all",
    demo: "block-mutations",
    idempotency: { routeId: "hr.employees.link-login" },
    rateLimit: { action: "hr:employees:link-login", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    const { userId } = await validateBody(request, LinkLoginSchema);
    return successResponse({ employee: await linkExistingLogin(hrActorOf(request, session), params.id, userId) });
  },
);
