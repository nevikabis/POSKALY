"use client";

import { useState, type FormEvent } from "react";
import { ArrowLeftRight } from "@/components/icons/i/arrow-left-right";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useAccountingLabels, useMoney } from "@/components/accounting/accounting-ui";
import { cashShortOf, useCashShort } from "@/components/accounting/cash-short";
import { generateId } from "@/components/catalog/option-helpers";
import { preventEnterSubmit } from "@/components/common/prevent-enter-submit";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError, isKeptRefusal } from "@/lib/api/client";
import type { SystemAccountKey } from "@/lib/accounting/system-accounts";
import type { FundTransferView } from "@/lib/banking/fund-transfers";

/** An account money can move from or to, as Cash and bank knows it. */
export interface TransferAccount {
  id: string;
  code: string;
  name: string;
  systemKey: SystemAccountKey | null;
  /** In the viewer's branches, as of today. */
  balance: number;
  /** The branches whose cash it is. */
  cashOf: Array<{ id: string; name: string }>;
  /** Settings → Accounting's default bank: where cash in transit usually goes. */
  isDefaultBank?: boolean;
}

/** A calendar day as a Date at local midnight, for the date picker's limit. */
function dayToDate(day: string): Date | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined;
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year!, month! - 1, date!);
}

/**
 * "Transfer money" (G2): money moved from one of the business's cash or bank
 * accounts to another — a branch's cash banked, a till's cash in transit put
 * into the bank, the bank topping up a branch's cash. Never edited: a wrong
 * one is reversed from the list and entered again.
 */
export function FundTransferDialog({
  open,
  onOpenChange,
  accounts,
  branches,
  branchRequired,
  asOfDay,
  initialFromId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accounts: TransferAccount[];
  branches: Array<{ id: string; name: string }>;
  /** A person limited to some branches names the branch it was done at. */
  branchRequired: boolean;
  /** The business's today: the latest day a transfer may carry. */
  asOfDay: string;
  /** Start from this account (the cash in transit card's button). */
  initialFromId?: string;
}) {
  const [saving, setSaving] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(next) => (saving ? undefined : onOpenChange(next))}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl" data-testid="fund-transfer-dialog">
        {/* The content unmounts when the dialog closes: each opening starts a fresh form. */}
        <FundTransferForm
          accounts={accounts}
          branches={branches}
          branchRequired={branchRequired}
          asOfDay={asOfDay}
          initialFromId={initialFromId}
          saving={saving}
          setSaving={setSaving}
          onClose={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

function FundTransferForm({
  accounts,
  branches,
  branchRequired,
  asOfDay,
  initialFromId,
  saving,
  setSaving,
  onClose,
}: {
  accounts: TransferAccount[];
  branches: Array<{ id: string; name: string }>;
  branchRequired: boolean;
  asOfDay: string;
  initialFromId?: string;
  saving: boolean;
  setSaving: (saving: boolean) => void;
  onClose: () => void;
}) {
  const { t, tSafe, accountName } = useAccountingLabels();
  const money = useMoney();
  const router = useRouter();
  const branchOfCash = (account: TransferAccount | undefined) => (account && account.cashOf.length === 1 ? account.cashOf[0]!.id : "");
  const initialFrom = accounts.find((account) => account.id === initialFromId);
  const [fromId, setFromId] = useState(initialFrom?.id ?? "");
  // Started from an account (the cash in transit card): it is usually going to the bank.
  const [toId, setToId] = useState(() => (initialFrom ? (accounts.find((account) => account.isDefaultBank && account.id !== initialFrom.id)?.id ?? "") : ""));
  const [amount, setAmount] = useState(initialFrom && initialFrom.balance > 0 ? initialFrom.balance : 0);
  const [day, setDay] = useState(asOfDay);
  const [locationId, setLocationId] = useState(() => {
    const own = branchOfCash(initialFrom);
    if (own && branches.some((branch) => branch.id === own)) return own;
    return branchRequired ? (branches[0]?.id ?? "") : "";
  });
  const [branchTouched, setBranchTouched] = useState(false);
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [requestKey, setRequestKey] = useState(() => `fund-transfer-${generateId()}`);
  const cashShort = useCashShort();

  const from = accounts.find((account) => account.id === fromId);
  const to = accounts.find((account) => account.id === toId);
  const label = (account: TransferAccount) => `${account.code} · ${accountName(account)}`;
  const same = Boolean(fromId && fromId === toId);
  const ready = Boolean(from && to && !same && amount > 0 && (!branchRequired || locationId));

  /** Picking a branch's cash account names that branch, until the person picks one themselves. */
  const followBranch = (account: TransferAccount | undefined) => {
    if (branchTouched) return;
    const own = branchOfCash(account);
    if (own && branches.some((branch) => branch.id === own)) setLocationId(own);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!from || !to) return toast.error(tSafe("banking.transfer.chooseAccounts", "Choose the account it left and the one it went to"));
    if (same) return toast.error(tSafe("banking.transfer.sameAccount", "Choose two different accounts"));
    if (!(amount > 0)) return toast.error(tSafe("banking.transfer.amountNeeded", "Enter how much was moved"));
    if (branchRequired && !locationId) return toast.error(tSafe("banking.transfer.branchNeeded", "Choose the branch it was done at"));
    setSaving(true);
    const send = (key: string, allowOverdraw: boolean) =>
      apiClient.post<{ transfer: FundTransferView }>(
        "/api/accounting/transfers",
        {
          fromAccountId: from.id,
          toAccountId: to.id,
          amount,
          // Today is "now": the server stamps the moment, never a day ahead of the business's clock.
          day: day && day !== asOfDay ? day : null,
          locationId: locationId || null,
          reference: reference.trim() || null,
          note: note.trim() || null,
          ...(allowOverdraw ? { allowOverdraw: true } : {}),
        },
        { headers: { "Idempotency-Key": key } },
      );
    try {
      let key = requestKey;
      let allowOverdraw = false;
      let transfer: FundTransferView | null = null;
      while (!transfer) {
        try {
          ({ transfer } = await send(key, allowOverdraw));
        } catch (error) {
          const short = cashShortOf(error);
          if (!short) throw error;
          // The server keeps that refusal for its key: what is sent next is a new request.
          key = `fund-transfer-${generateId()}`;
          setRequestKey(key);
          if (!allowOverdraw && short.canOverride && (await cashShort.askAnyway(short))) {
            allowOverdraw = true;
            continue;
          }
          if (!short.canOverride) toast.error(cashShort.message(short));
          setSaving(false);
          return;
        }
      }
      toast.success(tSafe("banking.transfer.created", "Transfer {number} recorded", { number: transfer.number }));
      setSaving(false);
      onClose();
      router.refresh();
    } catch (error) {
      // A refusal the server keeps for its key: the corrected form is sent as a new request.
      if (isKeptRefusal(error)) setRequestKey(`fund-transfer-${generateId()}`);
      toast.error(describeApiError(error, tSafe("banking.transfer.failed", "The transfer was not recorded")));
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} onKeyDown={preventEnterSubmit} className="space-y-4" data-testid="fund-transfer-form">
      <DialogHeader>
        <DialogTitle>{tSafe("banking.transfer.title", "Transfer money")}</DialogTitle>
        <DialogDescription>
          {tSafe("banking.transfer.description", "Money moved between two of your accounts: cash banked, the bank topping up a branch's cash. A wrong transfer is reversed, not edited.")}
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="transfer-from" required>{tSafe("banking.transfer.from", "From")}</Label>
          <NativeSelect
            id="transfer-from"
            className="w-full"
            value={fromId}
            disabled={saving}
            onChange={(event) => {
              setFromId(event.target.value);
              followBranch(accounts.find((account) => account.id === event.target.value));
            }}
          >
            <option value="" disabled>
              {tSafe("banking.transfer.chooseAccount", "Choose an account")}
            </option>
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {label(account)}
              </option>
            ))}
          </NativeSelect>
          {from ? (
            <p className="text-xs text-muted-foreground">{tSafe("banking.transfer.balance", "Balance {amount}", { amount: money(from.balance) })}</p>
          ) : null}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="transfer-to" required>{tSafe("banking.transfer.to", "To")}</Label>
          <NativeSelect
            id="transfer-to"
            className="w-full"
            value={toId}
            disabled={saving}
            aria-invalid={same || undefined}
            onChange={(event) => {
              setToId(event.target.value);
              if (!branchOfCash(from)) followBranch(accounts.find((account) => account.id === event.target.value));
            }}
          >
            <option value="" disabled>
              {tSafe("banking.transfer.chooseAccount", "Choose an account")}
            </option>
            {accounts.map((account) => (
              <option key={account.id} value={account.id} disabled={account.id === fromId}>
                {label(account)}
              </option>
            ))}
          </NativeSelect>
          {to ? (
            <p className="text-xs text-muted-foreground">{tSafe("banking.transfer.balance", "Balance {amount}", { amount: money(to.balance) })}</p>
          ) : null}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="transfer-amount" required>{tSafe("banking.transfer.amount", "Amount")}</Label>
          <NumberInput
            id="transfer-amount"
            inputMode="decimal"
            value={amount}
            min={0}
            step={0.01}
            whenEmpty={0}
            disabled={saving}
            onValueChange={(next) => setAmount(next ?? 0)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="transfer-day">{tSafe("banking.transfer.day", "Date")}</Label>
          <DateField id="transfer-day" value={day} onChange={setDay} disabled={saving} disableAfter={dayToDate(asOfDay)} yearPicker />
        </div>
        {from && from.balance >= 0 && amount > from.balance ? (
          <p className="rounded-md border border-status-warning-line bg-status-warning-soft px-3 py-2 text-xs text-status-warning-ink sm:col-span-2">
            {tSafe("banking.transfer.moreThanBalance", "That is more than {account} holds ({balance}).", { account: accountName(from), balance: money(from.balance) })}
          </p>
        ) : null}
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="transfer-branch">{tSafe("banking.transfer.branch", "Branch")}</Label>
          <NativeSelect
            id="transfer-branch"
            className="w-full"
            value={locationId}
            disabled={saving}
            onChange={(event) => {
              setBranchTouched(true);
              setLocationId(event.target.value);
            }}
          >
            {branchRequired ? null : <option value="">{tSafe("banking.transfer.noBranch", "None (the whole business)")}</option>}
            {branches.map((branch) => (
              <option key={branch.id} value={branch.id}>
                {branch.name}
              </option>
            ))}
          </NativeSelect>
          <p className="text-xs text-muted-foreground">{tSafe("banking.transfer.branchHint", "Where it was done: the branch's books carry it.")}</p>
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="transfer-reference">{tSafe("banking.transfer.reference", "Deposit slip or reference")}</Label>
          <Input id="transfer-reference" value={reference} maxLength={120} disabled={saving} onChange={(event) => setReference(event.target.value)} />
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="transfer-note">{tSafe("banking.transfer.note", "Note")}</Label>
          <Textarea id="transfer-note" rows={2} maxLength={1000} value={note} disabled={saving} onChange={(event) => setNote(event.target.value)} />
        </div>
      </div>
      {same ? <p className="text-sm text-destructive">{tSafe("banking.transfer.sameAccount", "Choose two different accounts")}</p> : null}
      <DialogFooter>
        <Button type="button" variant="secondary" disabled={saving} onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button type="submit" disabled={saving || !ready}>
          {saving ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : <ArrowLeftRight className="me-1.5 h-4 w-4" />}
          {amount > 0
            ? tSafe("banking.transfer.submitAmount", "Move {amount}", { amount: money(amount) })
            : tSafe("banking.transfer.submit", "Move money")}
        </Button>
      </DialogFooter>
    </form>
  );
}
