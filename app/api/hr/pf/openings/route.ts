import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { importStatutoryOpenings } from "@/lib/hr/statutory";
import { StatutoryOpeningImportSchema } from "@/lib/hr/statutory-schemas";

/**
 * POST /api/hr/pf/openings — provident fund and gratuity balances that
 * predate posify, from a CSV file (code, day, pf_employee, pf_employer,
 * gratuity) or rows; `dryRun` only reads and marks them. Importing again
 * replaces them. `hr.manage_statutory`; a bulk import, so blocked in the demo.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "hr.manage_statutory",
    demo: "block-mutations",
    idempotency: { routeId: "hr.pf.openings" },
    rateLimit: { action: "hr:pf:openings", preset: "moderate" },
  },
  async ({ request, session }) => {
    await assertHrOn();
    await assertHrFeature("pf");
    const body = await validateBody(request, StatutoryOpeningImportSchema);
    return successResponse(await importStatutoryOpenings(hrActorOf(request, session), body));
  },
);
