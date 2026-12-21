import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { myLetterPage } from "@/lib/hr/letters";

/** GET /api/my-work/letters/:letterId/print — one of their own letters as a page, for the browser's print frame. */
export const GET = withApi<{ letterId: string }>(
  { auth: "user", rateLimit: { action: "my-work:letters:print", preset: "moderate" } },
  async ({ session, params }) => {
    await assertHrOn();
    await assertHrFeature("letters");
    return successResponse({ html: await myLetterPage(session.user.id, params.letterId) });
  },
);
