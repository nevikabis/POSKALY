import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { CandidateLetterSchema } from "@/lib/hr/letters";
import { makeOfferLetter, previewOfferLetter } from "@/lib/hr/recruitment";

type Params = { id: string };

const PreviewQuerySchema = z.object({ templateId: z.string().min(1), startsOn: z.iso.date().optional() });

/**
 * A candidate's offer letter (docs/HRM2_PLAN.md §4.15, §4.12), from the letter
 * templates, while Settings → HR switches recruitment and letters on. Takes
 * `hr.manage_letters` as well.
 *
 * GET  — a template filled in for them (`?templateId`, and `?startsOn` for the start day), to read and change.
 * POST — makes it: the page and its PDF (base64; null without Chromium, when
 *        the page is printed), noted on their history.
 */
export const GET = withApi<Params>(
  { auth: "user", permission: ["hr.manage_recruitment", "hr.manage_letters"], permissionMode: "all" },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("recruitment");
    await assertHrFeature("letters");
    const { templateId, startsOn } = validateQuery(request, PreviewQuerySchema);
    return successResponse({ preview: await previewOfferLetter(hrActorOf(request, session), params.id, templateId, startsOn ?? null) });
  },
);

export const POST = withApi<Params>(
  {
    auth: "user",
    permission: ["hr.manage_recruitment", "hr.manage_letters"],
    permissionMode: "all",
    demo: "allow",
    idempotency: { routeId: "hr.recruitment.candidates.offer" },
    rateLimit: { action: "hr:recruitment:candidates:offer", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("recruitment");
    await assertHrFeature("letters");
    const input = await validateBody(request, CandidateLetterSchema);
    return successResponse({ letter: await makeOfferLetter(hrActorOf(request, session), params.id, input) });
  },
);
