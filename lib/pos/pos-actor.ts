import "server-only";

import type { NextRequest } from "next/server";
import { createAuditContext, type AuditContext } from "@/lib/audit";
import { resolvePosOperator, type PosOperator, type SessionUserLike } from "@/lib/pos/operator";
import { saleViewerOfOperator, type SaleViewer } from "@/lib/sales/sale-access";

/**
 * Who is working the till, as every POS write route needs it: the operator
 * (the colleague switched in with their PIN, else the signed-in account,
 * lib/pos/operator.ts), their scope as a viewer, the signed-in account's id,
 * and the audit context the change is logged under. Built from the request
 * and the session, never from a body.
 */
export interface PosActor {
  operator: PosOperator;
  viewer: SaleViewer;
  sessionUserId: string;
  audit: AuditContext;
}

export async function posActorOf(
  request: NextRequest,
  session: { user: SessionUserLike & { email?: string | null } },
): Promise<PosActor> {
  const operator = await resolvePosOperator(session.user, request.cookies);
  return {
    operator,
    viewer: saleViewerOfOperator(operator),
    sessionUserId: session.user.id,
    audit: {
      ...createAuditContext(request, { user: { id: session.user.id, email: session.user.email ?? undefined, isOwner: session.user.isOwner, roleSlug: session.user.roleSlug } }),
      // The person at the till is the actor; the signed-in account is kept in the request.
      ...(operator.switched ? { userId: operator.id, userEmail: operator.email, userRole: operator.roleSlug ?? undefined } : {}),
    },
  };
}
