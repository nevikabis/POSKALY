import { eq } from "drizzle-orm";
import { registerSessions } from "@/lib/pg/schema";
import type { Tx } from "@/lib/pg/transaction";
import { hasPermission } from "../../access/permissions";
import { canAccessRegister } from "../../access/scope";
import { ConflictError, ValidationError } from "../../api/errors";
import { clean, isId, type HotelViewer } from "../hotel-access";

/**
 * HC lane B (D-811, HC-03): the front desk's money goes into a drawer (Q2: the desk device's own register).
 *
 * A deposit, a folio payment and a refund (a deposit's, or the rest of a settlement) carry the register session open at the
 * desk's device. Inside the money's own transaction the session is read `FOR SHARE` and must be:
 *
 *   open                 a closed drawer refuses (a close racing the money waits for it, so the money is in that Z, or the
 *                        close went first and the desk is told to open a drawer);
 *   the branch's         the folio's (or the booking's) branch;
 *   this desk's          the device's register (`registerId`, what the browser knows of its register) or, without it, a drawer
 *                        this member opened.
 *
 * Anything else is 409 `DRAWER_REQUIRED`/`DRAWER_MISMATCH`. Without a session the money moves only for a member holding
 * `hotel.cash_without_drawer`, with a reason (kept on the money row and in the activity log by the caller).
 *
 * `registerSessionId` absent (undefined) is an internal caller's (cancel-refund.ts settling a cancelled booking's advance,
 * lane C's recovery, the database tests): it moves money as before, outside any drawer. The routes' contracts default it to
 * null (packages/contracts hotel.ts `DESK_DRAWER`), so every request from a desk is checked.
 */
export const CASH_WITHOUT_DRAWER = "hotel.cash_without_drawer";

export interface DeskDrawerInput {
  /** The open register session at the desk's device; null: none open (needs the key and a reason); absent: an internal call. */
  registerSessionId?: string | null;
  /** The desk device's register, when the browser knows it. */
  registerId?: string | null;
  /** Why the money moves without a drawer (with `hotel.cash_without_drawer`). */
  withoutDrawerReason?: string | null;
}

export interface DeskDrawer {
  registerSessionId: string | null;
  /** Set when the money moved without a drawer: the reason given. */
  withoutDrawer: string | null;
  /** True for an internal call (no word from a desk). */
  internal: boolean;
}

/** The problems of the drawer's fields (pure). */
export function deskDrawerProblems(input: DeskDrawerInput): Record<string, string[]> {
  const problems: Record<string, string[]> = {};
  if (input.registerSessionId !== undefined && input.registerSessionId !== null && !isId(input.registerSessionId)) problems.registerSessionId = ["Not a register session"];
  if (input.registerId !== undefined && input.registerId !== null && !isId(input.registerId)) problems.registerId = ["Not a register"];
  if (clean(input.withoutDrawerReason).length > 300) problems.withoutDrawerReason = ["At most 300 characters"];
  return problems;
}

/**
 * The drawer the desk's money goes into, checked inside the money's transaction (see the module comment). Call it only when
 * money moves (a settlement that moves none needs no drawer).
 */
export async function deskDrawerIn(tx: Tx, input: DeskDrawerInput, where: { locationId: string; viewer: Pick<HotelViewer, "userId" | "permissions"> & Partial<Pick<HotelViewer, "scope">> }): Promise<DeskDrawer> {
  if (input.registerSessionId === undefined && input.withoutDrawerReason === undefined) return { registerSessionId: null, withoutDrawer: null, internal: true };
  if (input.registerSessionId) {
    const id = input.registerSessionId.toLowerCase();
    const [session] = await tx
      .select({ _id: registerSessions._id, status: registerSessions.status, locationId: registerSessions.locationId, registerId: registerSessions.registerId, openedBy: registerSessions.openedBy, number: registerSessions.number })
      .from(registerSessions)
      .where(eq(registerSessions._id, id))
      .limit(1)
      .for("share");
    if (!session) throw new ConflictError("This drawer was not found: open the front desk's drawer and try again", { code: "DRAWER_REQUIRED" });
    if (session.status !== "open") throw new ConflictError(`Drawer ${session.number} is closed: open a drawer at this desk to take or give back money`, { code: "DRAWER_REQUIRED" });
    if (session.locationId !== where.locationId) throw new ConflictError(`Drawer ${session.number} is another branch's: use a drawer of the folio's branch`, { code: "DRAWER_MISMATCH" });
    const device = input.registerId ? input.registerId.toLowerCase() : null;
    // POS-155 (posmic 5a0d653e5): whoever works the till must still work this register (a cashier moved to another register or
    // branch after the PIN switch is refused, as every till write is), not only the drawer be this device's.
    if (device && where.viewer.scope && !canAccessRegister(where.viewer.scope, device)) {
      throw new ConflictError(`Drawer ${session.number} is at a register you do not work: switch to a cashier of this till`, { code: "DRAWER_MISMATCH" });
    }
    const mine = device ? session.registerId === device : isId(where.viewer.userId) && session.openedBy === where.viewer.userId.toLowerCase();
    if (!mine) throw new ConflictError(`Drawer ${session.number} is not this desk's: use the drawer open at this device`, { code: "DRAWER_MISMATCH" });
    return { registerSessionId: session._id, withoutDrawer: null, internal: false };
  }
  if (!hasPermission([...where.viewer.permissions], CASH_WITHOUT_DRAWER)) {
    throw new ConflictError("Open a drawer at this desk first: guests' money goes into a drawer", { code: "DRAWER_REQUIRED" });
  }
  const reason = clean(input.withoutDrawerReason);
  if (!reason) throw new ValidationError({ withoutDrawerReason: ["Say why the money is taken without a drawer"] });
  return { registerSessionId: null, withoutDrawer: reason.slice(0, 300), internal: false };
}

/** The note a money row keeps of a drawer-less movement (null otherwise). */
export function withoutDrawerNote(drawer: DeskDrawer): string | null {
  return drawer.withoutDrawer ? `Without a drawer: ${drawer.withoutDrawer}` : null;
}
