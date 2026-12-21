import "server-only";

import type { ApprovalNeed } from "@/lib/access/role-limits";
import { requireManagerApproval, type ManagerApprovalInput } from "@/lib/pos/manager-approval";
import type { PosOperator } from "@/lib/pos/operator";

/**
 * BT port shim for posmic's staff PIN override (packages/core/src/approvals). Posmic keeps approval requests a
 * manager decides from their own device; Posify approves at the till with a colleague's PIN
 * (lib/pos/manager-approval.ts). A ported check that asks for an override calls `requirePinOverride` with the
 * action it guards and the permission an approver must hold; the record it returns is kept on what is written.
 */

export type PinOverrideRecord = NonNullable<Awaited<ReturnType<typeof requireManagerApproval>>>;

export async function requirePinOverride(params: {
  /** What is being approved (an ApprovalAction of lib/access/role-limits.ts, or a ported action key). */
  action: string;
  permission: string;
  message: string;
  approval?: ManagerApprovalInput | null;
  operator: Pick<PosOperator, "id" | "name">;
  place: { locationId: string; registerId: string | null };
  canApprove?: boolean;
  discountCapPercent?: number;
}): Promise<PinOverrideRecord> {
  const need = {
    action: params.action,
    permission: params.permission,
    overLimit: false,
    message: params.message,
    status: 403,
  } as ApprovalNeed;
  const record = await requireManagerApproval({
    needs: [need],
    approval: params.approval,
    operator: params.operator,
    place: params.place,
    canApprove: params.canApprove ?? true,
    defaults: { discountCapPercent: params.discountCapPercent ?? 100 },
  });
  return record!;
}
