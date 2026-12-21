import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { customerActorOf, idempotencyKeyOf } from "@/lib/customers/customer-actor";
import { NoteBodySchema } from "@/lib/customers/customer-schemas";
import { addSupplierNote, listSupplierNotes } from "@/lib/suppliers/suppliers";

type Params = { id: string };

/** GET /api/suppliers/:id/notes — the supplier's signed notes, newest first. */
export const GET = withApi<Params>({ auth: "user", permission: "suppliers.view" }, async ({ params }) =>
  successResponse({ notes: await listSupplierNotes(params.id) }),
);

/** POST /api/suppliers/:id/notes — a dated note signed by the caller; never edited or deleted. */
export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "suppliers.edit",
    rateLimit: { action: "suppliers:note", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    const { body } = await validateBody(request, NoteBodySchema);
    const note = await addSupplierNote(params.id, body, customerActorOf(session.user), idempotencyKeyOf(request));
    return createdResponse({ note });
  },
);
