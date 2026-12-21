import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { getDemoModeMutationResponse } from "@/lib/demo-mode";
import { ApprovalDecisionSchema } from "@/lib/hr/approval-schemas";
import { approvalKindOf, decideApproval } from "@/lib/hr/approvals";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";

/**
 * POST /api/hr/approvals/:id/decide — one approval step approved, refused (leave) or sent back (a pay
 * run), by whoever may decide it (docs/HRM2_PLAN.md §4.3); the last approval approves the subject.
 */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.view",
    rateLimit: { action: "hr:approvals:decide", preset: "moderate" },
    // Demo (P38): leave is decided as the demo shows it; a pay run's approval posts to the books, kept as it is.
    demo: "allow",
    idempotency: { routeId: "hr.approvals.decide" },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    await assertHrFeature("approvals");
    const body = await validateBody(request, ApprovalDecisionSchema);
    const demoBlock = getDemoModeMutationResponse({ when: (await approvalKindOf(params.id)) === "pay_run" });
    if (demoBlock) return demoBlock;
    return successResponse({ outcome: await decideApproval(params.id, body, accountingActorOf(request, session)) });
  },
);
