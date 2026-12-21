"use client";

import { useEffect, useState } from "react";
import { CircleAlert } from "@/components/icons/i/circle-alert";
import { Printer } from "@/components/icons/i/printer";
import { ShieldCheck } from "@/components/icons/i/shield-check";
import { XCircle } from "@/components/icons/i/x-circle";
import { useTranslations } from "next-intl";
import { IconTile } from "@/components/common/icon-tile";
import { ApproverPinFields, approvalReady, approvalRefusalOf, useApprovers, type ManagerApproval } from "@/components/pos/manager-approval";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { PHONE_SHEET } from "./move-table-dialog";
import { NO_REASON, ReasonChips, reasonWords, type ReasonState } from "./pick-lines-dialog";

/**
 * A cancel the server would not take from this person alone (403 APPROVAL_REQUIRED: items the kitchen has are voided, which
 * takes `pos.void`): a colleague who may approves it with their PIN, in this dialog. `error` is the last try's refusal (a
 * wrong PIN, someone who may not).
 */
export interface CancelApprovalAsk {
  /** The till the approvers are found at; null when the order stands at none (nobody can be listed). */
  registerId: string | null;
  /** The keys the approver must hold, as the refusal named them. */
  permissions: readonly string[];
  /** Why approval is needed, in the server's words. */
  message: string;
  error: string | null;
}

const NO_PERMISSIONS: readonly string[] = [];

/**
 * The approval step a refused cancel opens, or keeps open with the refusal's words; null when the refusal has nothing to do
 * with an approval. `registerId`: the till whose colleagues may approve.
 */
export function cancelApprovalOf(error: unknown, previous: CancelApprovalAsk | null, registerId: string | null): CancelApprovalAsk | null {
  const refusal = approvalRefusalOf(error);
  if (!refusal) return null;
  if (refusal.kind === "required") return { registerId, permissions: refusal.permissions, message: refusal.message, error: null };
  return previous ? { ...previous, error: refusal.message } : null;
}

/**
 * The approval step a refused void or cancel opens in its dialog: why a colleague is needed (the server's words), who approves
 * and their PIN, and the last try's refusal. Shared by Cancel order and by taking a sent item off an order.
 */
export function ApprovalStep({
  approval,
  approvers,
  approverId,
  onApproverChange,
  pin,
  onPinChange,
  busy,
}: {
  approval: CancelApprovalAsk;
  approvers: ReturnType<typeof useApprovers>;
  approverId: string;
  onApproverChange: (id: string) => void;
  pin: string;
  onPinChange: (pin: string) => void;
  busy: boolean;
}) {
  const rt = useTranslations("restaurant.till.rt");
  return (
    <section className="space-y-2 rounded-control border border-border-strong p-3" aria-labelledby="cancel-approval-title" data-cancel-approval="">
      <h3 id="cancel-approval-title" className="flex items-center gap-2 text-small font-semibold">
        <ShieldCheck aria-hidden className="size-4 shrink-0" />
        {rt("cancel.approvalTitle")}
      </h3>
      <p className="text-small text-ink-2">{approval.message}</p>
      {approval.registerId ? (
        <ApproverPinFields approvers={approvers} approverId={approverId} onApproverChange={onApproverChange} pin={pin} onPinChange={onPinChange} disabled={busy} />
      ) : (
        <p className="text-small text-ink-2">{rt("cancel.approvalNoTill")}</p>
      )}
      {approval.error ? (
        <p role="alert" className="text-small text-status-danger-ink" data-cancel-approval-error="">
          {approval.error}
        </p>
      ) : null}
    </section>
  );
}

/**
 * Restaurant till redesign (D4.33): cancelling a whole order, the restyle of the tab screen's own dialog (same write, same
 * rule). The reason is required while the kitchen has items (`sentCount > 0`: the kitchen gets a void slip); money already
 * paid is named (cancelling does not refund it). Closing is blocked while the write runs.
 *
 * W5-T1 review (this app's own, not Posmic's): cancelling items the kitchen has takes the right to void. The dialog says so
 * before the try, and when the server asks for an approval (`approval`) a colleague who may gives their name and PIN here;
 * Cancel order then sends the same cancel again with it. The approval sits in this dialog, not the till's own approval
 * dialog, because a modal dialog holds the keyboard and the pointer: nothing outside it can be typed into.
 */
export function CancelOrderDialog({
  open,
  label,
  sentCount,
  paidAmount,
  busy,
  approval = null,
  reasonAlways = false,
  formatPrice,
  onClose,
  onConfirm,
}: {
  open: boolean;
  /** The order as the till names it ("T2"). */
  label: string;
  /** Items the kitchen already has: a reason is required while above 0. */
  sentCount: number;
  /** Money paid on the order so far (parts paid by amount); a warning while above 0. */
  paidAmount: number;
  busy: boolean;
  /** Set once the cancel was refused for want of the right to void: the approval step. */
  approval?: CancelApprovalAsk | null;
  /** A reason is asked for whatever the kitchen has: a manager cancelling another till's order from the back office says why. */
  reasonAlways?: boolean;
  formatPrice: (amount: number) => string;
  onClose: () => void;
  onConfirm: (reason: string | null, approval: ManagerApproval | null) => void;
}) {
  const t = useTranslations("restaurant.till.tab");
  const rt = useTranslations("restaurant.till.rt");
  const [reason, setReason] = useState<ReasonState>(NO_REASON);
  const [approverId, setApproverId] = useState("");
  const [pin, setPin] = useState("");
  const approvers = useApprovers(approval?.registerId, approval?.permissions ?? NO_PERMISSIONS, setApproverId);

  useEffect(() => {
    if (!open) return;
    setReason(NO_REASON);
    setApproverId("");
    setPin("");
  }, [open]);

  const reasonText = reasonWords(reason, (chip) => rt(`void.${chip}`));
  const atKitchen = sentCount > 0;
  const needsReason = atKitchen || reasonAlways;
  const approved = approval !== null && approval.registerId !== null && approvalReady(approverId, pin);
  const canConfirm = !(needsReason && reasonText === null) && (approval === null || approved);

  return (
    <Dialog open={open} onOpenChange={(next) => (!next && !busy ? onClose() : undefined)}>
      <DialogContent className={cn("max-h-[90dvh] gap-4 overflow-y-auto sm:max-w-[400px]", PHONE_SHEET)} data-cancel-tab="">
        <span aria-hidden className="mx-auto -mt-2 h-1 w-10 rounded-full bg-border-strong sm:hidden" />
        <DialogHeader className="items-center">
          <IconTile icon={<XCircle />} tone="danger" size="lg" className="rounded-full" />
          <DialogTitle>{rt("cancel.title", { name: label })}</DialogTitle>
          <DialogDescription>{atKitchen ? t("cancelSentDescription") : t("cancelDescription")}</DialogDescription>
        </DialogHeader>
        {paidAmount > 0 ? (
          <p role="alert" className="flex items-start gap-2 rounded-control border border-status-danger-line bg-status-danger-soft p-3 text-small text-status-danger-ink" data-rt-cancel-paid="">
            <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
            {rt("cancel.paid", { amount: formatPrice(paidAmount) })}
          </p>
        ) : null}
        {needsReason ? (
          <>
            <ReasonChips state={reason} onChange={setReason} disabled={busy} idPrefix="cancel" />
            {atKitchen ? (
              <p className="flex items-center gap-2 text-caption text-ink-3">
                <Printer aria-hidden className="size-4 shrink-0" />
                {rt("void.slipNote")}
              </p>
            ) : null}
            {approval || !atKitchen ? null : (
              <p className="flex items-center gap-2 text-caption text-ink-3" data-cancel-needs-void="">
                <ShieldCheck aria-hidden className="size-4 shrink-0" />
                {rt("cancel.needsVoid")}
              </p>
            )}
          </>
        ) : null}
        {approval ? <ApprovalStep approval={approval} approvers={approvers} approverId={approverId} onApproverChange={setApproverId} pin={pin} onPinChange={setPin} busy={busy} /> : null}
        <DialogFooter className="gap-2 sm:flex-wrap sm:items-center">
          {needsReason && reasonText === null ? <p className="text-caption text-ink-3 sm:order-last sm:basis-full sm:text-end">{atKitchen ? rt("void.needReason") : rt("cancel.needReason")}</p> : null}
          <Button type="button" variant="secondary" size="lg" disabled={busy} onClick={onClose}>
            {rt("cancel.keep")}
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="lg"
            disabled={!canConfirm}
            loading={busy}
            onClick={() => {
              onConfirm(reasonText, approved ? { userId: approverId, pin } : null);
              // The PIN rides on that one request: refused or lost, it is typed again, never sent twice.
              setPin("");
            }}
            data-confirm-cancel=""
          >
            {rt("cancel.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
