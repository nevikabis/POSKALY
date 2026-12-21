"use client";

import { useEffect, useState } from "react";
import { Eraser } from "@/components/icons/i/eraser";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Undo2 } from "@/components/icons/i/undo-2";
import Link from "@/components/language/link";
import { StatusBadge } from "@/components/common/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DateCell } from "@/components/ui/data-table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useMoney } from "@/components/accounting/accounting-ui";
import { ReverseReasonDialog } from "@/components/banking/fund-transfers-list";
import { generateId } from "@/components/catalog/option-helpers";
import { Notice } from "@/components/purchasing/purchasing-ui";
import { allocationsFor, DueAllocationList, useReceivablesLabels } from "@/components/receivables/receivables-ui";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient, describeApiError, isKeptRefusal } from "@/lib/api/client";
import { quantizeToCurrency } from "@/lib/intl/money";
import type { OpenDueRow } from "@/lib/receivables/customer-receipts";
import type { CustomerWriteOffView } from "@/lib/receivables/customer-write-offs";

/**
 * Money review gap 1 on the customer's page: "Write off" open dues that will
 * never be paid (a bad debt, `accounting.write_off`), and the list of the
 * customer's write-offs — a bad debt from here, or the rest of a due settled
 * with a receipt — each undone with a reason by someone with
 * `accounting.reverse`. A write-off takes the amount off the due as a payment
 * would; the books get Dr "Bad debts and discounts allowed" / Cr AR.
 */
export function CustomerWriteOffs({
  customer,
  permissions,
  version,
  onChanged,
}: {
  customer: { id: string; name: string };
  permissions: readonly string[];
  /** Bumped by the page when something else moved what they owe. */
  version: number;
  onChanged: () => void;
}) {
  const { tSafe } = useReceivablesLabels();
  const money = useMoney();
  const [items, setItems] = useState<CustomerWriteOffView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  // Each opening mounts the dialog afresh: a clean form and a new Idempotency-Key.
  const [writing, setWriting] = useState(0);
  const [reversing, setReversing] = useState<CustomerWriteOffView | null>(null);
  const canWriteOff = hasPermission(permissions, "accounting.write_off");

  useEffect(() => {
    let live = true;
    apiClient
      .get<{ writeOffs: CustomerWriteOffView[] }>("/api/accounting/write-offs", { query: { customerId: customer.id } })
      .then((answer) => {
        if (!live) return;
        setItems(answer.writeOffs);
        setError(null);
      })
      .catch((caught: unknown) => live && setError(describeApiError(caught, tSafe("receivables.writeOff.loadFailed", "The write-offs could not be loaded"))));
    return () => {
      live = false;
    };
  }, [customer.id, reload, tSafe, version]);

  const changed = () => {
    setReload((current) => current + 1);
    onChanged();
  };

  const rows = items ?? [];
  // Nothing to show to someone who cannot write one off: the panel stays out of the way.
  if (!canWriteOff && rows.length === 0) return null;

  return (
    <Card data-testid="customer-write-offs">
      <CardHeader>
        <div>
          <CardTitle className="flex items-center gap-2 text-base">
            <Eraser className="h-4 w-4 text-muted-foreground" />
            {tSafe("receivables.writeOff.title", "Written off")}
          </CardTitle>
          <CardDescription>
            {tSafe("receivables.writeOff.hint", "What they owed and the business gave up on: a debt that will not be paid, or the small rest of a due settled with a payment.")}
          </CardDescription>
        </div>
        {canWriteOff ? (
          <CardAction>
            <Button type="button" size="sm" variant="secondary" onClick={() => setWriting((current) => current + 1)} data-testid="write-off-open">
              <Eraser className="me-1.5 h-4 w-4" />
              {tSafe("receivables.writeOff.open", "Write off")}
            </Button>
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent>
        {error ? (
          <p className="text-sm text-destructive">{error}</p>
        ) : !items ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> {tSafe("receivables.form.loadingDues", "Loading their dues…")}
          </p>
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">{tSafe("receivables.writeOff.none", "Nothing written off.")}</p>
        ) : (
          <ul className="divide-y rounded-md border text-sm" data-testid="write-off-rows">
            {rows.map((row) => {
              const reversed = row.status === "reversed";
              return (
                <li key={row.id} className="grid gap-1 px-3 py-2 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-center sm:gap-3">
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-x-2">
                      <span className="font-medium">
                        {row.kind === "settlement"
                          ? tSafe("receivables.writeOff.kindSettlement", "Settled for less")
                          : tSafe("receivables.writeOff.kindBadDebt", "Bad debt")}
                      </span>
                      {row.lines.map((line) =>
                        line.saleId ? (
                          <Link key={line.id} href={`/sales/${line.saleId}`} className={`font-mono text-xs underline-offset-4 hover:underline ${reversed ? "line-through" : ""}`}>
                            {line.number}
                          </Link>
                        ) : (
                          <span key={line.id} className={`font-mono text-xs ${reversed ? "line-through" : ""}`}>
                            {line.number}
                          </span>
                        ),
                      )}
                      {reversed ? (
                        <StatusBadge domain="receipt" state="reversed" label={tSafe("receivables.writeOff.undone", "Undone")} />
                      ) : null}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      <DateCell date={row.writtenOffAt} format="medium" />
                      {row.createdBy ? ` · ${row.createdBy}` : ""}
                      {row.receipt ? (
                        <>
                          {" · "}
                          <Link href={`/accounting/receipts/${row.receipt.id}`} className="underline-offset-4 hover:underline">
                            {row.receipt.number}
                          </Link>
                        </>
                      ) : null}
                      {" · "}
                      {row.reason}
                    </p>
                    {reversed && row.reversalReason ? <p className="text-xs text-muted-foreground">{row.reversalReason}</p> : null}
                  </div>
                  <p className={`text-end tabular-nums sm:min-w-28 ${reversed ? "text-muted-foreground line-through" : ""}`}>{money(row.amount)}</p>
                  <div className="flex justify-end">
                    {row.can.reverse ? (
                      <Button type="button" size="sm" variant="ghost" onClick={() => setReversing(row)} data-testid="write-off-reverse">
                        <Undo2 className="me-1.5 h-4 w-4" />
                        {tSafe("receivables.writeOff.reverse", "Undo")}
                      </Button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
      {canWriteOff ? (
        <WriteOffDialog key={`write-off-${writing}`} customer={customer} open={writing > 0} onOpenChange={(open) => (open ? undefined : setWriting(0))} onDone={changed} />
      ) : null}
      <ReverseReasonDialog
        open={Boolean(reversing)}
        onOpenChange={(open) => (open ? undefined : setReversing(null))}
        title={tSafe("receivables.writeOff.reverseTitle", "Undo this write-off?")}
        description={tSafe("receivables.writeOff.reverseHint", "Every due it took off is owed again, and the books get the mirror of its journal, dated now.")}
        confirmLabel={tSafe("receivables.writeOff.reverse", "Undo")}
        reasonLabel={tSafe("receivables.writeOff.reverseReason", "Why is it undone?")}
        onConfirm={async (reason, requestKey) => {
          if (!reversing) return false;
          try {
            await apiClient.post(`/api/accounting/write-offs/${reversing.id}/reverse`, { reason }, { headers: { "Idempotency-Key": requestKey } });
            toast.success(tSafe("receivables.writeOff.reversed", "The write-off was undone"));
            setReversing(null);
            changed();
            return true;
          } catch (caught) {
            toast.error(describeApiError(caught, tSafe("receivables.writeOff.reverseFailed", "The write-off was not undone")));
            return false;
          }
        }}
      />
    </Card>
  );
}

/** Chooses open dues and how much of each to write off, and why. */
function WriteOffDialog({
  customer,
  open,
  onOpenChange,
  onDone,
}: {
  customer: { id: string; name: string };
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
}) {
  const { t, tSafe } = useReceivablesLabels();
  const money = useMoney();
  const [dues, setDues] = useState<OpenDueRow[]>([]);
  const [currency, setCurrency] = useState("USD");
  const [amounts, setAmounts] = useState<Record<string, number>>({});
  const [reason, setReason] = useState("");
  // Mounted afresh for each opening (its key), so it starts loading when it starts open.
  const [loading, setLoading] = useState(open);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // One key per opening; a refusal the server keeps for it makes the next try a new request.
  const [requestKey, setRequestKey] = useState(() => `write-off-${generateId()}`);
  const q = (value: number) => quantizeToCurrency(value, currency);

  useEffect(() => {
    if (!open) return;
    let live = true;
    apiClient
      .get<{ currency: string; dues: OpenDueRow[] }>("/api/accounting/receipts/open", { query: { customerId: customer.id } })
      .then((data) => {
        if (!live) return;
        setDues(data.dues);
        setCurrency(data.currency);
      })
      .catch((caught: unknown) => live && setError(describeApiError(caught, tSafe("receivables.form.duesFailed", "The customer's dues could not be loaded"))))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [customer.id, open, tSafe]);

  const total = q(dues.reduce((sum, due) => sum + (amounts[due.id] || 0), 0));
  const over = dues.some((due) => (amounts[due.id] ?? 0) > due.due);

  const submit = async () => {
    if (!reason.trim() || !(total > 0) || over) return;
    setSaving(true);
    try {
      await apiClient.post(
        "/api/accounting/write-offs",
        { customerId: customer.id, dues: allocationsFor(dues, amounts).map((row) => ({ ...row, amount: q(row.amount) })), reason: reason.trim() },
        { headers: { "Idempotency-Key": requestKey } },
      );
      toast.success(tSafe("receivables.writeOff.done", "{amount} written off", { amount: money(total) }));
      onOpenChange(false);
      onDone();
    } catch (caught) {
      if (isKeptRefusal(caught)) setRequestKey(`write-off-${generateId()}`);
      toast.error(describeApiError(caught, tSafe("receivables.writeOff.failed", "Nothing was written off")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (!saving ? onOpenChange(next) : undefined)}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl" data-testid="write-off-dialog">
        <DialogHeader>
          <DialogTitle>{tSafe("receivables.writeOff.dialogTitle", "Write off what {name} owes", { name: customer.name })}</DialogTitle>
          <DialogDescription>
            {tSafe(
              "receivables.writeOff.dialogHint",
              "For a debt that will not be paid. It comes off the due as a payment would, shows on their statement, and is booked as a bad debt at the sale's branch. It can be undone.",
            )}
          </DialogDescription>
        </DialogHeader>
        {loading ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> {tSafe("receivables.form.loadingDues", "Loading their dues…")}
          </p>
        ) : error ? (
          <Notice tone="rose">{error}</Notice>
        ) : dues.length === 0 ? (
          <Notice tone="sky">{tSafe("receivables.writeOff.noDues", "They owe nothing at your branches that can be written off.")}</Notice>
        ) : (
          <div className="space-y-3">
            <div className="flex justify-end">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={saving}
                onClick={() => setAmounts(Object.fromEntries(dues.map((due) => [due.id, due.due])))}
              >
                {tSafe("receivables.writeOff.all", "All of it")}
              </Button>
            </div>
            <DueAllocationList
              dues={dues}
              allocations={amounts}
              onChange={(dueId, value) => setAmounts((current) => ({ ...current, [dueId]: value }))}
              disabled={saving}
              idPrefix="write-off-due"
            />
            <div className="space-y-2">
              <Label htmlFor="write-off-reason" required>{tSafe("receivables.writeOff.reason", "Why is it written off?")}</Label>
              <Textarea
                id="write-off-reason"
                rows={2}
                maxLength={500}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                placeholder={tSafe("receivables.writeOff.reasonPlaceholder", "The customer cannot be reached, the business closed…")}
                disabled={saving}
              />
            </div>
            {over ? <Notice tone="rose">{tSafe("receivables.writeOff.over", "That is more than a due owes.")}</Notice> : null}
          </div>
        )}
        <DialogFooter className="gap-2 sm:gap-2">
          <Button type="button" variant="secondary" disabled={saving} onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button type="button" variant="destructive" disabled={saving || over || !(total > 0) || !reason.trim()} onClick={() => void submit()} data-testid="write-off-submit">
            {saving ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Eraser className="mr-1.5 h-4 w-4" />}
            {tSafe("receivables.writeOff.submit", "Write off {amount}", { amount: money(total) })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
