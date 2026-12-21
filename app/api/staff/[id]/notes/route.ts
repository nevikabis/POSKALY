import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { staffActorOf } from "@/lib/access/staff-rules";
import { StaffNoteSchema } from "@/lib/access/staff-schemas";
import { addStaffNote } from "@/lib/access/team-users";

type Params = { id: string };

/**
 * POST /api/staff/:id/notes — a dated note signed by the caller. Notes are
 * add-only: the record of what happened, never rewritten.
 */
export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "staff.edit",
    demo: "block-mutations",
    rateLimit: { action: "staff:note", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    const { body } = await validateBody(request, StaffNoteSchema);
    return successResponse({ notes: await addStaffNote(staffActorOf(session.user), params.id, body) });
  },
);
