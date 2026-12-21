import { withApi } from "@/lib/api/handler";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { letterPdfResponse } from "@/lib/hr/letter-response";
import { openMyLetter } from "@/lib/hr/letters";

/** GET /api/my-work/letters/:letterId — one of their own letters as a PDF. A letter that is not theirs reads as not there. */
export const GET = withApi<{ letterId: string }>(
  { auth: "user", rateLimit: { action: "my-work:letters:pdf", preset: "moderate" } },
  async ({ session, params }) => {
    await assertHrOn();
    await assertHrFeature("letters");
    return letterPdfResponse(await openMyLetter(session.user.id, params.letterId));
  },
);
