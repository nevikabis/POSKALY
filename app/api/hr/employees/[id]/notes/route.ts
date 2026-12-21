import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { addEmployeeNote, listEmployeeNotes } from "@/lib/hr/employee-notes";
import { EmployeeNoteCreateSchema, NotesQuerySchema } from "@/lib/hr/employee-schemas";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";

type Params = { id: string };

/** GET /api/hr/employees/:id/notes — newest first; warnings and reviews only with `hr.view_private` (P8). */
export const GET = withApi<Params>({ auth: "user", permission: "hr.view" }, async ({ request, session, params }) => {
  await assertHrOn();
  return successResponse(await listEmployeeNotes(hrActorOf(request, session), params.id, validateQuery(request, NotesQuerySchema)));
});

/** POST /api/hr/employees/:id/notes — a note, praise, warning or review; added, never edited (P8). */
export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "hr.manage_employees",
    demo: "allow",
    idempotency: { routeId: "hr.employees.notes.create" },
    rateLimit: { action: "hr:employees:note", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    const input = await validateBody(request, EmployeeNoteCreateSchema);
    return createdResponse({ note: await addEmployeeNote(hrActorOf(request, session), params.id, input) });
  },
);
