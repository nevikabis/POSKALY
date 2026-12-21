import { eq } from "drizzle-orm";
import { ConflictError, ValidationError } from "@/lib/api/errors";
import { isValidId } from "@/lib/ids";
import { db } from "@/lib/pg/client";
import { registerSessions } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";

/**
 * Posmic D-817 (the 7 Dec QA walk, C6): catering's cash and card go into a drawer, as the hotel's front desk money does
 * (lib/hotel/money/desk-drawer.ts).
 *
 * A payment taken at the desk, the final bill's tenders and a refund paid back name the register session the person has
 * open at the event's branch (`registerSessionId`). The session must be open (409 `DRAWER_REQUIRED`) and the event's
 * branch's (409 `DRAWER_MISMATCH`). The money then counts in that drawer's X and Z: a payment through the receipt's till
 * path (`customer_receipts.register_session_id`), the final bill's tenders on the sale's tenders, a refund paid back on the
 * event's payment row (`refund_register_session_id`, cash out of the expected cash). Without a session the money moves as
 * before, outside any drawer.
 */

export interface CateringDrawerInput {
  /** The register session open at the event's branch; null or absent: no drawer. */
  registerSessionId?: string | null;
}

export interface CateringDrawer {
  registerSessionId: string;
  registerId: string;
  number: string;
}

/** The problems of the drawer's field (pure). */
export function cateringDrawerProblems(input: CateringDrawerInput): Record<string, string[]> {
  if (input.registerSessionId !== undefined && input.registerSessionId !== null && input.registerSessionId !== "" && !isValidId(input.registerSessionId)) {
    return { registerSessionId: ["Not a register session"] };
  }
  return {};
}

function drawerConflict(message: string, code: "DRAWER_REQUIRED" | "DRAWER_MISMATCH"): ConflictError {
  const error = new ConflictError(message);
  error.code = code;
  return error;
}

/** The drawer the money goes into, checked (see the file's comment); null when none is named. */
export async function cateringDrawerOf(input: CateringDrawerInput, locationId: string, executor: Executor = db): Promise<CateringDrawer | null> {
  const problems = cateringDrawerProblems(input);
  if (Object.keys(problems).length) throw new ValidationError(problems);
  if (!input.registerSessionId) return null;
  const id = input.registerSessionId.toLowerCase();
  const [session] = await executor
    .select({ _id: registerSessions._id, status: registerSessions.status, locationId: registerSessions.locationId, registerId: registerSessions.registerId, number: registerSessions.number })
    .from(registerSessions)
    .where(eq(registerSessions._id, id))
    .limit(1);
  if (!session) throw drawerConflict("This drawer was not found: open a drawer at the event's branch and try again", "DRAWER_REQUIRED");
  if (session.status !== "open") throw drawerConflict(`Drawer ${session.number} is closed: open a drawer to take or give back money`, "DRAWER_REQUIRED");
  if (String(session.locationId) !== String(locationId)) throw drawerConflict(`Drawer ${session.number} is another branch's: use a drawer of the event's branch`, "DRAWER_MISMATCH");
  return { registerSessionId: String(session._id), registerId: String(session.registerId), number: String(session.number) };
}
