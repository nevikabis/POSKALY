"use client";

import { useEffect, useState } from "react";
import { Printer } from "@/components/icons/i/printer";
import { ShieldCheck } from "@/components/icons/i/shield-check";
import { XCircle } from "@/components/icons/i/x-circle";
import { useFormatter, useTranslations } from "next-intl";
import { IconTile } from "@/components/common/icon-tile";
import { approvalReady, useApprovers, type ManagerApproval } from "@/components/pos/manager-approval";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { ApprovalStep, type CancelApprovalAsk } from "./cancel-order-dialog";
import { PHONE_SHEET } from "./move-table-dialog";
import { NO_REASON, ReasonChips, reasonWords, type ReasonState } from "./pick-lines-dialog";

const NO_PERMISSIONS: readonly string[] = [];

/**
 * RC-2: taking an item the kitchen already has off the order. It is voided, so the kitchen's ticket shows it voided (a void
 * slip), which asks a reason and the right to void: the server says so (403 APPROVAL_REQUIRED) and a colleague who may gives
 * their name and PIN here (`approval`), the same step as Cancel order. An item not yet sent never opens this: it just comes
 * off. `quantity` is how many of the line go (all of it, or one fewer).
 */
export function RemoveItemDialog({
  open,
  name,
  quantity,
  whole,
  busy,
  approval,
  onClose,
  onConfirm,
}: {
  open: boolean;
  name: string;
  quantity: number;
  /** The whole line goes (not one fewer of several). */
  whole: boolean;
  busy: boolean;
  /** Set once the removal was refused for want of the right to void: the approval step. */
  approval: CancelApprovalAsk | null;
  onClose: () => void;
  onConfirm: (reason: string, approval: ManagerApproval | null) => void;
}) {
  const t = useTranslations("restaurant.till.order.remove");
  const rt = useTranslations("restaurant.till.rt");
  const format = useFormatter();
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
  const approved = approval !== null && approval.registerId !== null && approvalReady(approverId, pin);
  const canConfirm = reasonText !== null && (approval === null || approved);

  return (
    <Dialog open={open} onOpenChange={(next) => (!next && !busy ? onClose() : undefined)}>
      <DialogContent className={cn("max-h-[90dvh] gap-4 overflow-y-auto sm:max-w-[400px]", PHONE_SHEET)} data-remove-item="">
        <span aria-hidden className="mx-auto -mt-2 h-1 w-10 rounded-full bg-border-strong sm:hidden" />
        <DialogHeader className="items-center">
          <IconTile icon={<XCircle />} tone="danger" size="lg" className="rounded-full" />
          <DialogTitle>{whole ? t("title", { name }) : t("titleSome", { quantity: format.number(quantity), name })}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        <ReasonChips state={reason} onChange={setReason} disabled={busy} idPrefix="remove" />
        <p className="flex items-center gap-2 text-caption text-ink-3">
          <Printer aria-hidden className="size-4 shrink-0" />
          {rt("void.slipNote")}
        </p>
        {approval ? (
          <ApprovalStep approval={approval} approvers={approvers} approverId={approverId} onApproverChange={setApproverId} pin={pin} onPinChange={setPin} busy={busy} />
        ) : (
          <p className="flex items-center gap-2 text-caption text-ink-3" data-remove-needs-void="">
            <ShieldCheck aria-hidden className="size-4 shrink-0" />
            {t("needsVoid")}
          </p>
        )}
        <DialogFooter className="gap-2 sm:flex-wrap sm:items-center">
          {reasonText === null ? <p className="text-caption text-ink-3 sm:order-last sm:basis-full sm:text-end">{t("needReason")}</p> : null}
          <Button type="button" variant="secondary" size="lg" disabled={busy} onClick={onClose}>
            {t("keep")}
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="lg"
            disabled={!canConfirm}
            loading={busy}
            onClick={() => {
              if (reasonText === null) return;
              onConfirm(reasonText, approved ? { userId: approverId, pin } : null);
              // The PIN rides on that one request: refused or lost, it is typed again, never sent twice.
              setPin("");
            }}
            data-confirm-remove=""
          >
            {t("confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
