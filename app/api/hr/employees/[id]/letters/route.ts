import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { requestKeyOf } from "@/lib/accounting/money-docs";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { IssueLetterSchema, issueLetter, listEmployeeLetters } from "@/lib/hr/letters";

type Params = { id: string };

/**
 * An HR file's letters (docs/HRM2_PLAN.md §4.12).
 *
 * GET  — the letters issued to them, newest first.
 * POST — issues one from a template, its wording changed for this one if
 *        sent: numbered (LTR-), its PDF filed on the file as a letter
 *        document, the person told. `pdf: false` when the server has no
 *        Chromium: the letter is kept and printed from the browser. The same
 *        Idempotency-Key issues it once.
 */
export const GET = withApi<Params>({ auth: "user", permission: "hr.manage_letters" }, async ({ request, session, params }) => {
  await assertHrOn();
  await assertHrFeature("letters");
  return successResponse({ letters: await listEmployeeLetters(hrActorOf(request, session), params.id) });
});

export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "hr.manage_letters",
    idempotency: { routeId: "hr.employees.letters.issue", required: true },
    rateLimit: { action: "hr:employees:letters:issue", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("letters");
    const input = await validateBody(request, IssueLetterSchema);
    const issued = await issueLetter(hrActorOf(request, session), params.id, {
      ...input,
      requestKey: requestKeyOf(session.user.id, request.headers.get("idempotency-key")),
    });
    return createdResponse(issued);
  },
);
