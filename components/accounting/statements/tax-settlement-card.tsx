"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/components/ui/toast-notification";
import { useAccountingLabels } from "@/components/accounting/accounting-ui";
import { useMoney, useStatementText } from "@/components/accounting/statements/statement-ui";
import { apiClient, describeApiError } from "@/lib/api/client";
import { addDays } from "@/lib/dates/business-time";
import type { MoneyAccountOption } from "@/lib/accounting/money-accounts";
import type { TaxSettlementPreview, TaxSettlementView } from "@/lib/accounting/tax-settlements";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TableFrame } from "@/components/common/table-frame";

const newKey = (prefix: string) => `${prefix}-${crypto.randomUUID()}`;

/**
 * G15 (2026-10-26 tax review): the tax report's settlements — what was paid
 * to (or received back from) the authority for periods ending in the range,
 * and, optional, settling the period shown: its output tax less its input
 * tax (plus the withholding tax held back, when included), as the accounts
 * stood at its last day, paid from a cash or bank account.
 */
export function TaxSettlementCard({ from, to, onChanged }: { from: string; to: string; onChanged?: () => void }) {
  const { tSafe, accountName } = useAccountingLabels();
  const { day } = useStatementText();
  const money = useMoney();
  const [settlements, setSettlements] = useState<TaxSettlementView[]>([]);
  const [preview, setPreview] = useState<TaxSettlementPreview | null>(null);
  const [open, setOpen] = useState(false);
  const [reversing, setReversing] = useState<TaxSettlementView | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await apiClient.get<{ settlements: TaxSettlementView[]; preview: TaxSettlementPreview | null }>("/api/accounting/tax-settlements", {
        query: { from, to, preview: to },
      });
      setSettlements(data.settlements);
      setPreview(data.preview);
    } catch {
      // The report stands without them.
    }
  }, [from, to]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const changed = async () => {
    await load();
    onChanged?.();
  };

  return (
    <Card data-testid="tax-settlements">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <CardTitle>{tSafe("accounting.taxSettlement.title", "Tax settlements")}</CardTitle>
          <p className="text-small text-ink-2">
            {tSafe(
              "accounting.taxSettlement.hint",
              "Optional. Record what you paid the tax office for a period (or got back), so the tax accounts read zero for it. Left out of the figures above.",
            )}
          </p>
        </div>
        {preview?.canSettle ? (
          <Button type="button" size="sm" onClick={() => setOpen(true)}>
            {tSafe("accounting.taxSettlement.settle", "Settle tax")}
          </Button>
        ) : null}
      </CardHeader>
      <CardContent>
        <TableFrame bare>
          <TableHeader>
            <TableRow>
              <TableHead>{tSafe("accounting.taxSettlement.number", "Number")}</TableHead>
              <TableHead>{tSafe("accounting.taxSettlement.period", "Period")}</TableHead>
              <TableHead className="hidden md:table-cell">{tSafe("accounting.taxSettlement.account", "Cash or bank account")}</TableHead>
              <TableHead className="text-end">{tSafe("accounting.taxSettlement.amount", "Paid (received)")}</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {settlements.map((row) => (
              <TableRow key={row.id} className={row.status === "reversed" ? "border-b text-ink-3 line-through" : "border-b"}>
                <TableCell>
                  {row.number}
                  <span className="block text-caption text-ink-3 no-underline">{day(row.day)}</span>
                </TableCell>
                <TableCell>{`${day(row.periodFrom)} – ${day(row.periodTo)}`}</TableCell>
                <TableCell className="hidden md:table-cell">{`${row.account.code} ${accountName(row.account)}`}</TableCell>
                <TableCell className="text-end tabular-nums">{row.amount >= 0 ? money(row.amount) : `(${money(Math.abs(row.amount))})`}</TableCell>
                <TableCell className="text-end">
                  {row.can.reverse ? (
                    <Button type="button" variant="ghost" size="sm" onClick={() => setReversing(row)}>
                      {tSafe("accounting.taxSettlement.reverse", "Reverse")}
                    </Button>
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
            {settlements.length === 0 ? (
              <TableRow>
                <TableCell colSpan={5} className="py-6 text-center text-small text-ink-3">
                  {tSafe("accounting.taxSettlement.none", "No tax settled for a period ending in these dates.")}
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </TableFrame>
      </CardContent>
      {open && preview ? <SettleDialog from={from} to={to} preview={preview} onClose={() => setOpen(false)} onSaved={changed} /> : null}
      {reversing ? <ReverseDialog settlement={reversing} onClose={() => setReversing(null)} onSaved={changed} /> : null}
    </Card>
  );
}

function SettleDialog({
  from,
  to,
  preview,
  onClose,
  onSaved,
}: {
  from: string;
  to: string;
  preview: TaxSettlementPreview;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const { tSafe, accountName } = useAccountingLabels();
  const { day } = useStatementText();
  const money = useMoney();
  const today = new Date().toLocaleDateString("en-CA");
  // A period starts the day after the last one settled, when that falls inside the report's range.
  const [periodFrom, setPeriodFrom] = useState(
    preview.lastSettledTo && preview.lastSettledTo >= from && preview.lastSettledTo < to ? addDays(preview.lastSettledTo, 1) : from,
  );
  const [paidDay, setPaidDay] = useState(today < to ? to : today);
  const [accounts, setAccounts] = useState<MoneyAccountOption[]>([]);
  const [accountId, setAccountId] = useState("");
  const [includeWithholding, setIncludeWithholding] = useState(preview.withholdingTax !== 0);
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [requestKey] = useState(() => newKey("tax-settlement"));

  useEffect(() => {
    let live = true;
    apiClient
      .get<{ accounts: MoneyAccountOption[] }>("/api/accounting/money-accounts")
      .then((data) => {
        if (!live) return;
        setAccounts(data.accounts);
        setAccountId((current) => current || (data.accounts.find((account) => account.subtype === "bank") ?? data.accounts[0])?.id || "");
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  const net = includeWithholding ? preview.netWithWithholding : preview.net;

  const save = async () => {
    if (!accountId) return toast.error(tSafe("accounting.taxSettlement.accountNeeded", "Choose the account the money moved through"));
    setSaving(true);
    try {
      await apiClient.post(
        "/api/accounting/tax-settlements",
        {
          periodFrom,
          periodTo: to,
          day: paidDay,
          accountId,
          includeWithholding,
          reference: reference.trim() || null,
          note: note.trim() || null,
        },
        { headers: { "Idempotency-Key": requestKey } },
      );
      toast.success(tSafe("accounting.taxSettlement.saved", "Tax settled"));
      await onSaved();
      onClose();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("accounting.taxSettlement.saveFailed", "The settlement was not recorded")));
    } finally {
      setSaving(false);
    }
  };

  const fact = (label: string, value: number) => (
    <div className="flex items-center justify-between gap-3 text-small">
      <span className="text-ink-3">{label}</span>
      <span className="tabular-nums">{money(value)}</span>
    </div>
  );

  return (
    <Dialog open onOpenChange={(next) => (!next && !saving ? onClose() : undefined)}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{tSafe("accounting.taxSettlement.dialogTitle", "Settle tax through {day}", { day: day(to) })}</DialogTitle>
          <DialogDescription>
            {tSafe(
              "accounting.taxSettlement.dialogHint",
              "The tax accounts' balances as they stand at the end of {day}, every branch together. Sales after it stay owed for the next period.",
              { day: day(to) },
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {fact(tSafe("accounting.taxSettlement.output", "Output tax owed"), preview.outputTax)}
          {fact(tSafe("accounting.taxSettlement.input", "Input tax to reclaim"), preview.inputTax)}
          {preview.withholdingTax !== 0 ? (
            <label className="flex items-center justify-between gap-3 text-small">
              <span className="flex items-center gap-2">
                <Checkbox checked={includeWithholding} onCheckedChange={(checked) => setIncludeWithholding(checked === true)} />
                {tSafe("accounting.taxSettlement.withholding", "Withholding tax held back from suppliers")}
              </span>
              <span className="tabular-nums">{money(preview.withholdingTax)}</span>
            </label>
          ) : null}
          <div className="flex items-center justify-between gap-3 border-t pt-2 font-semibold">
            <span>{net >= 0 ? tSafe("accounting.taxSettlement.toPay", "To pay") : tSafe("accounting.taxSettlement.toReceive", "To receive back")}</span>
            <span className="tabular-nums">{money(Math.abs(net))}</span>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="tax-settle-from">{tSafe("accounting.taxSettlement.periodFrom", "Period from")}</Label>
              <Input id="tax-settle-from" type="date" value={periodFrom} max={to} onChange={(event) => setPeriodFrom(event.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tax-settle-day">{tSafe("accounting.taxSettlement.day", "Paid on")}</Label>
              <Input id="tax-settle-day" type="date" value={paidDay} min={to} max={today} onChange={(event) => setPaidDay(event.target.value)} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="tax-settle-account" required>{tSafe("accounting.taxSettlement.account", "Cash or bank account")}</Label>
            <Select value={accountId} onValueChange={setAccountId}>
              <SelectTrigger id="tax-settle-account" className="w-full">
                <SelectValue placeholder={tSafe("accounting.taxSettlement.pickAccount", "Pick an account")} />
              </SelectTrigger>
              <SelectContent>
                {accounts.map((account) => (
                  <SelectItem key={account.id} value={account.id}>
                    {`${account.code} · ${accountName(account)}`}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="tax-settle-reference">{tSafe("accounting.taxSettlement.reference", "Return or payment reference")}</Label>
              <Input id="tax-settle-reference" value={reference} maxLength={120} onChange={(event) => setReference(event.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tax-settle-note">{tSafe("accounting.taxSettlement.note", "Note")}</Label>
              <Input id="tax-settle-note" value={note} maxLength={1000} onChange={(event) => setNote(event.target.value)} />
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="secondary" disabled={saving} onClick={onClose}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button type="button" disabled={saving || !accountId} onClick={() => void save()}>
            {saving ? <Loader2 className="size-4 animate-spin" /> : null}
            {tSafe("accounting.taxSettlement.record", "Record the settlement")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ReverseDialog({ settlement, onClose, onSaved }: { settlement: TaxSettlementView; onClose: () => void; onSaved: () => Promise<void> }) {
  const { tSafe } = useAccountingLabels();
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [requestKey] = useState(() => newKey("tax-settlement-reverse"));

  const save = async () => {
    setSaving(true);
    try {
      await apiClient.post(`/api/accounting/tax-settlements/${settlement.id}/reverse`, { reason: reason.trim() }, { headers: { "Idempotency-Key": requestKey } });
      toast.success(tSafe("accounting.taxSettlement.reversed", "{number} was reversed", { number: settlement.number }));
      await onSaved();
      onClose();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("accounting.taxSettlement.reverseFailed", "It was not reversed")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(next) => (!next && !saving ? onClose() : undefined)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{tSafe("accounting.taxSettlement.reverseTitle", "Reverse {number}", { number: settlement.number })}</DialogTitle>
          <DialogDescription>
            {tSafe("accounting.taxSettlement.reverseHint", "Its journal gets a mirror dated now; the tax accounts owe the period's tax again.")}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="tax-settle-reason" required>{tSafe("accounting.taxSettlement.reason", "Why")}</Label>
          <Input id="tax-settle-reason" value={reason} maxLength={500} autoFocus onChange={(event) => setReason(event.target.value)} />
        </div>
        <DialogFooter>
          <Button type="button" variant="secondary" disabled={saving} onClick={onClose}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button type="button" variant="destructive" disabled={saving || !reason.trim()} onClick={() => void save()}>
            {saving ? <Loader2 className="size-4 animate-spin" /> : null}
            {tSafe("accounting.taxSettlement.reverse", "Reverse")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
