import "server-only";

import { ApiError, AuthorizationError, ValidationError } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";
import { seatCovers, type ApprovalNeed } from "@/lib/access/role-limits";
import { canAccessLocation, scopeOf } from "@/lib/access/scope";
import { roleLimitsAt, tillLimitsAt, tillSeatAt } from "@/lib/pos/till-limits";
import {
  listPosOperators,
  loadPosOperatorById,
  operatorAtRegister,
  operatorPermissionsAt,
  verifyOperatorPin,
  type PosOperator,
} from "@/lib/pos/operator";
import type { ManagerApprovalRecord } from "@/lib/sales/sale-record";

/**
 * Roles review 10 and 11: manager approval at the till, and the per-role
 * limits it reaches past (lib/access/role-limits.ts holds the rules).
 *
 * When the person at the till asks for something they lack the key for (a
 * void, a discount, a typed price, a return, a credit sale, a cash movement)
 * or past their limit, the write refuses with 403 APPROVAL_REQUIRED, naming
 * what it needs. The till offers "Ask a manager": a colleague picks
 * themselves and types their register PIN on the same screen, and the till
 * sends the same request again with `approval: { userId, pin }`. Here that
 * colleague's PIN is checked as a cashier switch checks it
 * (`verifyOperatorPin`: five wrong tries lock it for five minutes; they must
 * work at this register), with the rights and limits of their role at this
 * branch (its till role when they have one there). They must hold every key
 * asked for, a limit covering each value, and not be the person asking. The
 * approval is never kept to be used again: it rides on that one request, and
 * what it approved is written on the sale, return or cash movement it made,
 * and in the Activity log (`approvalNote`).
 *
 * Where nobody can type a PIN (the back office, an offline replay) the needs
 * are refused as they always were (`canApprove: false`).
 */

export const APPROVAL_REQUIRED = "APPROVAL_REQUIRED";
export const APPROVAL_REFUSED = "APPROVAL_REFUSED";

export interface ManagerApprovalInput {
  userId: string;
  pin: string;
}

// The limits themselves are read in lib/pos/till-limits.ts; re-exported for the services that check them.
export { roleLimitsAt, tillLimitsAt, tillSeatAt };

// The record of an approval lives with the sale's records (lib/sales/sale-record.ts); here too for the till's callers.
export type { ManagerApprovalRecord };

/**
 * An approval as `approvalNote` and `approvalMetadata` read it: the record
 * this module hands back, or one stored earlier, read through `String`.
 */
type ApprovalLike = { by: unknown; byName?: string; actions: readonly string[] };

function refusedApproval(message: string): ApiError {
  return new ApiError(message, 403, APPROVAL_REFUSED);
}

/** Check the approver's PIN where the action happens; their rights become those of this branch. */
async function verifiedApprover(approval: ManagerApprovalInput, place: { locationId: string; registerId: string | null }): Promise<PosOperator> {
  let approver: PosOperator;
  try {
    approver = await verifyOperatorPin({ operatorId: approval.userId, pin: approval.pin, registerId: place.registerId });
  } catch (error) {
    // A wrong PIN, a locked one, or someone who does not work at this register: the same refusal the switch gives.
    if (error instanceof ApiError && error.statusCode >= 400 && error.statusCode < 500) throw refusedApproval(error.message);
    throw error;
  }
  if (!place.registerId) {
    // No register (a back-office invoice brought back to the till): they must work at its branch.
    const scope = scopeOf({ isOwner: approver.isOwner, locationIds: approver.locationIds, registerIds: approver.registerIds });
    if (!canAccessLocation(scope, place.locationId)) throw refusedApproval("That PIN is not right");
    approver.permissions = operatorPermissionsAt(approver, place.locationId);
  }
  return approver;
}

/**
 * The one gate every till write passes its needs through. None: null, and
 * nothing is checked. Otherwise the action stands only with a colleague's
 * approval that covers every need; the record of it is handed back for the
 * caller to keep on what it writes.
 */
export async function requireManagerApproval(params: {
  needs: ApprovalNeed[];
  approval?: ManagerApprovalInput | null;
  operator: Pick<PosOperator, "id" | "name">;
  place: { locationId: string; registerId: string | null };
  /** False where nobody can type a PIN: the back office, an offline replay. */
  canApprove: boolean;
  defaults: { discountCapPercent: number };
  now?: Date;
}): Promise<ManagerApprovalRecord | null> {
  const { needs } = params;
  if (needs.length === 0) return null;
  const message = needs.map((need) => need.message).join(". ");
  if (!params.canApprove) {
    const first = needs[0]!;
    throw first.status === 400 ? new ValidationError(message) : new AuthorizationError(message);
  }
  if (!params.approval?.userId || !params.approval.pin) {
    const error = new ApiError(`${message}. A manager can approve it with their PIN.`, 403, APPROVAL_REQUIRED);
    error.details = {
      actions: [...new Set(needs.map((need) => need.action))],
      permissions: [...new Set(needs.map((need) => need.permission))],
    };
    throw error;
  }
  if (String(params.approval.userId) === String(params.operator.id)) {
    throw refusedApproval("Someone else must approve this: you cannot approve your own request");
  }
  const approver = await verifiedApprover(params.approval, params.place);
  const seat = await tillSeatAt(approver, params.place.locationId, params.defaults);
  for (const need of needs) {
    if (!seatCovers(seat, need)) {
      const who = approver.name || "That colleague";
      throw refusedApproval(
        hasPermission(seat.permissions, need.permission) || seat.isOwner
          ? `${who}'s own limit does not cover this`
          : `${who} may not approve this at this branch`,
      );
    }
  }
  return {
    by: approver.id,
    byName: approver.name || approver.email || "",
    actions: [...new Set(needs.map((need) => need.action))],
    at: params.now ?? new Date(),
  };
}

/** The Activity log's words for an approval: " (approved by Rina: discount, price_change)". */
export function approvalNote(approval: ApprovalLike | null | undefined): string {
  if (!approval) return "";
  return ` (approved by ${approval.byName || String(approval.by)}: ${approval.actions.join(", ")})`;
}

/** The Activity log row's metadata for an approval. */
export function approvalMetadata(approval: ApprovalLike | null | undefined): Record<string, unknown> {
  if (!approval) return {};
  return { approvedBy: String(approval.by), approvedByName: approval.byName, approvedActions: approval.actions };
}

/**
 * Who can approve at a register: colleagues with a PIN who work it now and
 * hold every key asked for at its branch, never the person asking. Names
 * only, as the cashier switch lists them; limits are checked on the action.
 */
export async function listApprovers(params: { registerId: string; permissions: readonly string[]; excludeId: string }): Promise<Array<{ id: string; name: string }>> {
  const candidates = (await listPosOperators({ registerId: params.registerId })).filter((row) => row.id !== params.excludeId);
  const checked = await Promise.all(
    candidates.map(async (row) => {
      const person = await loadPosOperatorById(row.id);
      if (!person) return null;
      const here = await operatorAtRegister(person, params.registerId);
      return here.isOwner || params.permissions.every((key) => hasPermission(here.permissions, key)) ? row : null;
    }),
  );
  return checked.filter((row): row is { id: string; name: string } => Boolean(row));
}
