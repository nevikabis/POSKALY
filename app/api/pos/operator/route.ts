import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import {
  POS_OPERATOR_COOKIE,
  hasPosPin,
  issueOperatorToken,
  listPosOperators,
  operatorAtRegister,
  resolvePosOperator,
  verifyOperatorPin,
} from "@/lib/pos/operator";
import { operatorState } from "@/lib/pos/route-data";

const recordId = z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id");

const cookieOptions = (expires: Date) => ({
  httpOnly: true,
  sameSite: "strict" as const,
  secure: process.env.NODE_ENV === "production",
  path: "/",
  expires,
});

const ReadQuerySchema = z.object({ registerId: recordId.optional() });

/**
 * GET /api/pos/operator — who is working this till, who could take over at
 * `?registerId=` (colleagues with a PIN who work there), and whether the
 * signed-in person has set their own PIN.
 */
export const GET = withApi(
  { auth: "user", permission: "pos.access", rateLimit: { action: "pos:operator:read", preset: "lenient" } },
  async ({ request, session }) => {
    const { registerId } = validateQuery(request, ReadQuerySchema);
    // G6: the rights at this register's branch, when one is named.
    const operator = await operatorAtRegister(await resolvePosOperator(session.user, request.cookies), registerId);
    return successResponse({
      ...(await operatorState(session.user, operator, registerId)),
      operators: await listPosOperators({ registerId }),
      hasPin: await hasPosPin(session.user.id),
    });
  },
);

const SwitchSchema = z.object({
  userId: recordId,
  pin: z.string().min(1).max(16),
  /** The register this device stands at: a colleague who does not work there is refused. */
  registerId: recordId.optional(),
});

/**
 * POST /api/pos/operator — a colleague takes over the till with their PIN
 * (or the current one unlocks an idle-locked till). Answers with the
 * `pos_operator` cookie: signed, bound to this signed-in account, 12 hours.
 * Picking the signed-in account itself clears the switch.
 */
export const POST = withApi(
  { auth: "user", permission: "pos.access", rateLimit: { action: "pos:operator:switch", preset: "strict" } },
  async ({ request, session }) => {
    const body = await validateBody(request, SwitchSchema);
    const operator = await verifyOperatorPin({ operatorId: body.userId, pin: body.pin, registerId: body.registerId });
    const response = successResponse(await operatorState(session.user, operator, body.registerId));
    if (operator.id === session.user.id) {
      response.cookies.delete(POS_OPERATOR_COOKIE);
    } else {
      const { token, expiresAt } = issueOperatorToken({ operatorId: operator.id, sessionUserId: session.user.id });
      response.cookies.set(POS_OPERATOR_COOKIE, token, cookieOptions(expiresAt));
    }
    return response;
  },
);

/** DELETE /api/pos/operator — hand the till back to the signed-in person. */
export const DELETE = withApi(
  // Demo: allowed — handing the till back clears a cookie; nothing is deleted.
  { auth: "user", permission: "pos.access", rateLimit: { action: "pos:operator:read", preset: "lenient" }, demo: "allow" },
  async ({ request, session }) => {
    // G6: the signed-in person's rights at this register's branch (`?registerId=`), when one is named.
    const { registerId } = validateQuery(request, ReadQuerySchema);
    const self = await resolvePosOperator(session.user, { get: () => undefined });
    const response = successResponse(await operatorState(session.user, await operatorAtRegister(self, registerId), registerId));
    response.cookies.delete(POS_OPERATOR_COOKIE);
    return response;
  },
);
