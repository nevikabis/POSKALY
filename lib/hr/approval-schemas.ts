import * as z from "zod";
import { APPROVAL_SUBJECT_KINDS } from "@/lib/hr/hr-values";

/**
 * Request shapes of approvals (docs/HRM2_PLAN.md §4.3; lib/hr/approvals.ts)
 * and of a pay run's review (Q8–Q9; lib/hr/pay-runs.ts). Client-safe, so the
 * dialogs check what the routes check.
 */

const recordId = z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id");
const text = (max: number) => z.string().trim().max(max);
const version = z.number().int().min(0).optional();

export const APPROVAL_NOTE_MAX = 500;

export const ApprovalDecisionSchema = z.object({
  decision: z.enum(["approve", "reject", "return"]),
  note: text(APPROVAL_NOTE_MAX).nullish(),
  /** Q9: the lone Owner approving a pay run they made says why. */
  selfApprovalReason: text(APPROVAL_NOTE_MAX).nullish(),
  /** Leave: the shifts in it to cancel on the last approval. */
  cancelShiftIds: z.array(recordId).max(100).optional(),
});

export const ApprovalTrailQuerySchema = z.object({
  kind: z.enum(APPROVAL_SUBJECT_KINDS),
  id: recordId,
});

export const PayRunApproveSchema = z.object({ version, selfApprovalReason: text(APPROVAL_NOTE_MAX).nullish() });

export const PayRunReturnSchema = z.object({ version, note: text(APPROVAL_NOTE_MAX).pipe(z.string().min(1, "Say why")) });
