import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { statementParties } from "@/lib/reports/statement-parties";

const QuerySchema = z.object({
  kind: z.enum(["customer", "supplier"]),
  q: z.string().trim().max(100).default(""),
});

/**
 * GET /api/reports/parties?kind=customer|supplier&q= — the statement
 * reports' picker (R12): a name, phone or email prefix, two letters at
 * least, eight answers, archived parties included (a statement is history).
 * Only an id, a name and a phone: whoever reads the finance reports may find
 * whom to open a statement for without the right to browse customers or
 * suppliers. The statement itself still keeps to the viewer's branches.
 */
export const GET = withApi(
  { auth: "user", permission: "reports.finance", rateLimit: { action: "reports:parties", preset: "lenient" } },
  async ({ request }) => {
    const { kind, q } = validateQuery(request, QuerySchema);
    if (q.length < 2) return successResponse({ parties: [] });
    return successResponse({ parties: await statementParties(kind, q) });
  },
);
