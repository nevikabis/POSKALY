import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { CLOCK_ACTIONS } from "@/lib/hr/time-clock-rules";
import { clockListFor, recordClockEvent } from "@/lib/hr/time-clock";
import { resolvePosOperator } from "@/lib/pos/operator";
import { loadTillRegister } from "@/lib/pos/register-session";

const recordId = z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id");

const ListQuerySchema = z.object({ registerId: recordId });

/**
 * GET /api/hr/clock?registerId= — the people who may clock in at this till's
 * branch and where each stands (docs/HRM_PLAN.md §4.3). Names, numbers,
 * states and today's shift only: the list is shown at the counter, and the
 * till keeps it for clocking in offline.
 */
export const GET = withApi(
  { auth: "user", permission: "pos.access", rateLimit: { action: "hr:clock:read", preset: "lenient" } },
  async ({ request, session }) => {
    await assertHrOn();
    const { registerId } = validateQuery(request, ListQuerySchema);
    const { locationId } = await loadTillRegister(registerId, await resolvePosOperator(session.user, request.cookies));
    return successResponse(await clockListFor(locationId));
  },
);

const EventSchema = z
  .object({
    employeeId: recordId,
    action: z.enum(CLOCK_ACTIONS),
    registerId: recordId,
    /** The till's own key for this event; the offline queue's key on a replay. */
    clientRequestId: z.string().regex(/^[A-Za-z0-9_.:-]{8,180}$/, "Not a valid request key"),
    pin: z.string().min(1).max(16).optional(),
    /** Set by the offline queue: the event happened then, and no PIN was asked (P11). */
    offline: z.literal(true).optional(),
    at: z.iso.datetime({ offset: true }).optional(),
  })
  .refine((body) => (body.offline ? Boolean(body.at) : Boolean(body.pin)), { message: "A PIN is needed, or the time of an offline event" });

/**
 * POST /api/hr/clock — one clock event at the till: clock in, a break's
 * start or end, clock out (`recordClockEvent`). Online with the person's
 * PIN; a replay from the offline queue with `offline: true` and its time,
 * taken as unconfirmed. The same `clientRequestId` again answers with the
 * first result. Whoever works the till needs `pos.access` there; the person
 * clocking needs no key of their own (P10).
 */
export const POST = withApi(
  // Demo (P38): allowed, a visitor clocks in to see it work.
  { auth: "user", permission: "pos.access", demo: "allow", rateLimit: { action: "hr:clock:event", preset: "lenient" } },
  async ({ request, session }) => {
    await assertHrOn();
    const body = await validateBody(request, EventSchema);
    const operator = await resolvePosOperator(session.user, request.cookies);
    const { locationId } = await loadTillRegister(body.registerId, operator);
    const result = await recordClockEvent({
      employeeId: body.employeeId,
      action: body.action,
      registerId: body.registerId,
      locationId,
      actor: { id: operator.id, name: operator.name },
      clientRequestId: body.clientRequestId,
      ...(body.offline ? { offlineAt: new Date(body.at!) } : { pin: body.pin }),
    });
    return successResponse(result);
  },
);
