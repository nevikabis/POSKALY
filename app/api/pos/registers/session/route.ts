import { ValidationError } from "@/lib/api/errors";
import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { posActorOf } from "@/lib/pos/pos-actor";
import { findOpenSession, loadTillRegister, openRegisterSession, registerSessionTotals, seesExpectedCash } from "@/lib/pos/register-session";
import { auditShiftOpened } from "@/lib/pos/register-session-audit";
import { registerSessionView } from "@/lib/pos/register-session-dto";
import { SessionOpenBodySchema } from "@/lib/sales/sale-schemas";

/**
 * GET /api/pos/registers/session?registerId= — this register's open drawer,
 * with its running totals (the X report), or null.
 */
export const GET = withApi(
  { auth: "user", permission: "pos.access", rateLimit: { action: "pos:registers", preset: "lenient" } },
  async ({ request, session }) => {
    const actor = await posActorOf(request, session);
    const registerId = new URL(request.url).searchParams.get("registerId") || "";
    if (!registerId) throw new ValidationError("Choose a register");
    await loadTillRegister(registerId, actor.operator);
    const open = await findOpenSession(registerId);
    if (!open) return successResponse(null);
    // Shift R4: a blind count does not see what the drawer should hold until it is closed.
    const totals = (await seesExpectedCash(actor.operator)) ? await registerSessionTotals(open) : null;
    return successResponse(await registerSessionView(open, totals));
  },
);

/** POST /api/pos/registers/session — open the register's drawer with a float (idempotent on `requestId`); a new drawer goes in the Activity log. */
export const POST = withApi(
  { auth: "user", permission: "pos.access", rateLimit: { action: "pos:registers", preset: "lenient" }, requestScope: true },
  async ({ request, session }) => {
    const actor = await posActorOf(request, session);
    const body = await validateBody(request, SessionOpenBodySchema);
    const { session: opened, created } = await openRegisterSession({
      registerId: body.registerId,
      openingFloat: body.openingFloat,
      count: body.count ?? undefined,
      note: body.note ?? undefined,
      requestId: body.requestId,
      operator: actor.operator,
      offline: body.offline === true,
      offlinePass: body.offlinePass ?? null,
      claimedOpenedAt: body.openedAt ?? null,
    });
    if (created) await auditShiftOpened(actor.audit, opened);
    const view = await registerSessionView(opened, (await seesExpectedCash(actor.operator)) ? await registerSessionTotals(opened) : null);
    return created ? createdResponse(view) : successResponse(view);
  },
);
