import "server-only";

import { and, eq, gte, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { registerSessionClosings, registerSessions } from "@/lib/pg/schema";

/**
 * Closed drawers the dashboards count: those still waiting for someone's yes,
 * and those whose count came out wrong. A drawer's `closing` lives in its own
 * row (`register_session_closings`), read here with a left join, so a closed
 * drawer without one is matched as the MongoDB document without a `closing`
 * was: never "waiting" (`closing.needsApproval: true`), always "off"
 * (`closing.totalVariance: { $ne: 0 }`).
 */
export interface ClosedDrawerFilter {
  /** The branches shown: `branchCondition` on `register_sessions.location_id`. */
  branch: SQL | undefined;
  /** Only a close replayed from offline that waits for a yes. */
  waitingApproval?: boolean;
  /** Only those closed since this instant whose count was off. */
  offSince?: Date;
  /** Only those this user closed. */
  closedBy?: string;
}

export function closedDrawerCondition({ branch, waitingApproval, offSince, closedBy }: ClosedDrawerFilter): SQL | undefined {
  return and(
    branch,
    eq(registerSessions.status, "closed"),
    waitingApproval ? eq(registerSessionClosings.needsApproval, true) : undefined,
    offSince ? and(gte(registerSessions.closedAt, offSince), sql`${registerSessionClosings.totalVariance} is distinct from 0`) : undefined,
    closedBy ? eq(registerSessions.closedBy, closedBy) : undefined,
  );
}

export async function closedDrawers(filter: ClosedDrawerFilter): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(registerSessions)
    .leftJoin(registerSessionClosings, eq(registerSessionClosings.registerSessionId, registerSessions._id))
    .where(closedDrawerCondition(filter));
  return row?.count ?? 0;
}
