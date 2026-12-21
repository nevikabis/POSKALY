import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { previewBonusRun } from "@/lib/hr/bonus";
import { BonusPreviewSchema } from "@/lib/hr/bonus-schemas";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";

/** POST /api/hr/bonus/preview — who a bonus run would pay, who is left out and why, and how much; nothing is kept. */
export const POST = withApi(
  // Reads only: the demo may preview.
  { auth: "user", permission: "hr.give_bonus", rateLimit: { action: "hr:bonus:preview", preset: "lenient" }, demo: "allow" },
  async ({ request, session }) => {
    await assertHrOn();
    await assertHrFeature("bonus");
    const body = await validateBody(request, BonusPreviewSchema);
    return successResponse({ preview: await previewBonusRun(body, accountingViewerOf(session.user)) });
  },
);
