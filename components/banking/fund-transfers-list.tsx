"use client";

import { useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { ArrowRight } from "@/components/icons/i/arrow-right";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Undo2 } from "@/components/icons/i/undo-2";
import { StatusBadge } from "@/components/common/status-badge";
import { Button } from "@/components/ui/button";
import { DataTable, DateCell, type DataTableAction, type DataTableColumn } from "@/components/ui/data-table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useMoney } from "@/components/accounting/accounting-ui";
import { generateId } from "@/components/catalog/option-helpers";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { ListResult } from "@/lib/api/list-query";
import type { FundTransferView } from "@/lib/banking/fund-transfers";
import { cn } from "@/lib/utils";

/** Still read by components/purchasing/supplier-payment-detail.tsx (card A6): the transfers list itself uses `StatusBadge`. */
export const REVERSED_BADGE = "border-transparent bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300";


/**
 * Asks why a document is reversed, then reverses it. One request key per
 * opening, kept while the person retries; `onConfirm` answers whether it
 * went through (it shows its own error).
 */
export function ReverseReasonDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  reasonLabel,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel: string;
  /** The reason field's label; "Why is it reversed?" when none. */
  reasonLabel?: string;
  onConfirm: (reason: string, requestKey: string) => Promise<boolean>;
}) {
  const [saving, setSaving] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(next) => (saving ? undefined : onOpenChange(next))}>
      <DialogContent data-testid="reverse-reason-dialog">
        {/* The content unmounts when the dialog closes: each opening starts a fresh form. */}
        <ReasonForm
          title={title}
          description={description}
          confirmLabel={confirmLabel}
          reasonLabel={reasonLabel}
          saving={saving}
          setSaving={setSaving}
          onClose={() => onOpenChange(false)}
          onConfirm={onConfirm}
        />
      </DialogContent>
    </Dialog>
  );
}

function ReasonForm({
  title,
  description,
  confirmLabel,
  reasonLabel,
  saving,
  setSaving,
  onClose,
  onConfirm,
}: {
  title: string;
  description: string;
  confirmLabel: string;
  reasonLabel?: string;
  saving: boolean;
  setSaving: (saving: boolean) => void;
  onClose: () => void;
  onConfirm: (reason: string, requestKey: string) => Promise<boolean>;
}) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const [reason, setReason] = useState("");
  const [requestKey] = useState(() => `reverse-${generateId()}`);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!reason.trim()) return;
    setSaving(true);
    const done = await onConfirm(reason.trim(), requestKey).catch(() => false);
    setSaving(false);
    if (done) onClose();
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-4">
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      <div className="space-y-1.5">
        <Label htmlFor="reverse-reason">{reasonLabel ?? tSafe("banking.reverse.reason", "Why is it reversed?")}</Label>
        <Textarea
          id="reverse-reason"
          rows={3}
          maxLength={500}
          required
          autoFocus
          value={reason}
          disabled={saving}
          onChange={(event) => setReason(event.target.value)}
        />
      </div>
      <DialogFooter>
        <Button type="button" variant="secondary" disabled={saving} onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button type="submit" variant="destructive" disabled={saving || !reason.trim()}>
          {saving ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : <Undo2 className="me-1.5 h-4 w-4" />}
          {confirmLabel}
        </Button>
      </DialogFooter>
    </form>
  );
}

/**
 * Cash and bank → Recent transfers: newest first, more on request; a posted
 * one can be reversed (dated now) by someone who may reverse entries
 * (`accounting.reverse`, Money review gap 1); someone who only moves money
 * sees the button off, with why.
 */
export function FundTransfersList({
  initial,
  nameOf,
}: {
  initial: ListResult<FundTransferView>;
  /** An account's name as the screens show it (a system account translated). */
  nameOf: (account: { id: string; name: string }) => string;
}) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const money = useMoney();
  const router = useRouter();
  // The page on screen: the server's first, then each one asked for.
  const [shown, setShown] = useState(initial);
  const [seed, setSeed] = useState(initial);
  const [loading, setLoading] = useState(false);
  // Kept after the dialog closes, so its words do not blank while it fades out.
  const [reversing, setReversing] = useState<FundTransferView | null>(null);
  const [reverseOpen, setReverseOpen] = useState(false);
  const [changed, setChanged] = useState<Record<string, FundTransferView>>({});
  if (seed !== initial) {
    // A refresh (after a reversal) redraws the first page; a later page stays where it is.
    setSeed(initial);
    if (shown.page === initial.page) setShown(initial);
  }

  const rows = shown.items.map((row) => changed[row.id] ?? row);

  const goTo = async (page: number, limit = shown.limit) => {
    setLoading(true);
    try {
      setShown(await apiClient.get<ListResult<FundTransferView>>("/api/accounting/transfers", { query: { page, limit } }));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("banking.transfers.loadFailed", "More transfers could not be loaded")));
    } finally {
      setLoading(false);
    }
  };

  const reverse = async (reason: string, requestKey: string) => {
    if (!reversing) return false;
    try {
      const { transfer } = await apiClient.post<{ transfer: FundTransferView }>(
        `/api/accounting/transfers/${reversing.id}/reverse`,
        { reason },
        { headers: { "Idempotency-Key": requestKey } },
      );
      toast.success(tSafe("banking.transfers.reversed", "{number} was reversed", { number: transfer.number }));
      setChanged((current) => ({ ...current, [transfer.id]: transfer }));
      router.refresh();
      return true;
    } catch (error) {
      toast.error(describeApiError(error, tSafe("banking.transfers.reverseFailed", "The transfer was not reversed")));
      return false;
    }
  };

  const route = (row: FundTransferView) => (
    <span className="inline-flex flex-wrap items-center gap-1">
      <span>{`${row.from.code} ${nameOf(row.from)}`}</span>
      <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden />
      <span>{`${row.to.code} ${nameOf(row.to)}`}</span>
    </span>
  );

  const columns: DataTableColumn<FundTransferView>[] = [
    {
      id: "transfer",
      header: tSafe("banking.transfers.transfer", "Transfer"),
      cell: (row) => {
        const reversed = row.status === "reversed";
        return (
          <div data-testid={`fund-transfer-${row.number}`}>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className={cn("font-mono font-medium", reversed && "text-muted-foreground line-through")}>{row.number}</span>
              {reversed ? (
                <StatusBadge domain="receipt" state="reversed" label={tSafe("banking.status.reversed", "Reversed")} />
              ) : null}
            </div>
            <p className="text-xs text-muted-foreground">
              <DateCell date={row.transferredAt} format="medium" />
              {row.reference ? ` · ${row.reference}` : ""}
              <span className="lg:hidden">{row.location ? ` · ${row.location.name}` : ""}</span>
            </p>
            <p className="text-xs md:hidden">{route(row)}</p>
            {row.note ? <p className="text-xs text-muted-foreground">{row.note}</p> : null}
            {reversed ? (
              <p className="text-xs text-status-danger-ink">
                {tSafe("banking.transfers.reversedBy", "Reversed by {name}: {reason}", { name: row.reversedBy ?? "—", reason: row.reversalReason ?? "" })}
              </p>
            ) : null}
          </div>
        );
      },
    },
    {
      id: "fromTo",
      header: tSafe("banking.transfers.fromTo", "From → to"),
      cell: route,
      className: "hidden md:table-cell",
      headerClassName: "hidden md:table-cell",
    },
    {
      id: "branch",
      header: tSafe("banking.transfers.branch", "Branch"),
      cell: (row) => <span className="text-muted-foreground">{row.location?.name ?? tSafe("banking.transfers.wholeBusiness", "The whole business")}</span>,
      className: "hidden lg:table-cell",
      headerClassName: "hidden lg:table-cell",
    },
    {
      id: "amount",
      header: tSafe("banking.transfers.amount", "Amount"),
      cell: (row) => <span className={cn("font-medium", row.status === "reversed" && "text-muted-foreground line-through")}>{money(row.amount)}</span>,
      className: "text-end tabular-nums",
      headerClassName: "text-end",
    },
  ];

  /** B4: Reverse is the row's visible step. Money review gap 1: moving money and undoing it are separate rights; without the right it is off, and says why. */
  const rowActions = (row: FundTransferView): DataTableAction[] =>
    row.status === "reversed"
      ? []
      : row.can.reverse
        ? [
            {
              id: "reverse",
              label: tSafe("banking.transfers.reverseShort", "Reverse"),
              icon: <Undo2 className="size-4" />,
              next: true,
              onClick: () => {
                setReversing(row);
                setReverseOpen(true);
              },
            },
          ]
        : row.can.reverseNeedsRight
          ? [{ id: "reverse", label: tSafe("banking.transfers.reverseShort", "Reverse"), icon: <Undo2 className="size-4" />, next: true, disabled: true, hint: tSafe("banking.transfers.reverseNeedsRight", "Only someone who can reverse entries (an accountant) may reverse a transfer.") }]
          : [];

  return (
    <section className="space-y-3" data-testid="fund-transfers">
      <h2 className="text-title-3 text-ink">{tSafe("banking.transfers.title", "Recent transfers")}</h2>
      <DataTable
        data={rows}
        columns={columns}
        keyField="id"
        isLoading={loading}
        loadingMode="rows"
        rowActions={rowActions}
        rowActionsHeader=""
        pagination={{ page: shown.page, pageSize: shown.limit, total: shown.total, totalPages: shown.totalPages }}
        onPageChange={(page) => void goTo(page)}
        onPageSizeChange={(limit) => void goTo(1, limit)}
        emptyMessage={tSafe("banking.transfers.empty", "No money has been moved between accounts yet.")}
      />

      <ReverseReasonDialog
        open={reverseOpen}
        onOpenChange={setReverseOpen}
        title={tSafe("banking.transfers.reverseTitle", "Reverse {number}?", { number: reversing?.number ?? "" })}
        description={tSafe(
          "banking.transfers.reverseBody",
          "The money goes back to {account}, dated now. The transfer stays, marked reversed; enter it again if it was only wrong.",
          { account: reversing ? `${reversing.from.code} ${nameOf(reversing.from)}` : "" },
        )}
        confirmLabel={tSafe("banking.transfers.reverseConfirm", "Reverse transfer")}
        onConfirm={reverse}
      />
    </section>
  );
}
