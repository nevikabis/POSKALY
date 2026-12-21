import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { customerActorOf, idempotencyKeyOf } from "@/lib/customers/customer-actor";
import { NoteBodySchema } from "@/lib/customers/customer-schemas";
import { addCustomerNote, listCustomerNotes } from "@/lib/customers/customers";

type Params = { id: string };

/** GET /api/customers/:id/notes — the customer's signed notes, newest first. */
export const GET = withApi<Params>({ auth: "user", permission: "customers.view" }, async ({ params }) =>
  successResponse({ notes: await listCustomerNotes(params.id) }),
);

/**
 * POST /api/customers/:id/notes — a dated note signed by the caller. Notes
 * are never edited or deleted. With an Idempotency-Key a retry writes one note.
 */
export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "customers.edit",
    rateLimit: { action: "customers:note", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    const { body } = await validateBody(request, NoteBodySchema);
    const note = await addCustomerNote(params.id, body, customerActorOf(session.user), idempotencyKeyOf(request));
    return createdResponse({ note });
  },
);
