"use client";

import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { preventEnterSubmit } from "@/components/common/prevent-enter-submit";
import { dayToDate, useCashGuardedPost } from "@/components/accounting/owner-loans-shared";
import { generateId } from "@/components/catalog/option-helpers";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError, isKeptRefusal } from "@/lib/api/client";
import type { MoneyAccountOption } from "@/lib/accounting/money-accounts";
import { PAY_FREQUENCIES, PAY_ITEM_SECTIONS, type PayFrequency, type PayItemSection, type PayRunItemKind } from "@/lib/hr/hr-values";
import { MANUAL_ITEM_KINDS, payPeriodOf } from "@/lib/hr/pay-calc";
import type { PayRunFormOptions, PayRunLineView, PayRunView } from "@/lib/hr/pay-runs";
import type { LiabilityFormOptions, LiabilityPaymentView } from "@/lib/hr/payroll-liabilities";
import { usePayRunLabels, usePeriodText } from "./pay-run-ui";

/** A form dialog that cannot be closed while it saves; each opening starts a fresh form. */
export function FormDialog({ open, onOpenChange, saving, testId, children }: { open: boolean; onOpenChange: (open: boolean) => void; saving: boolean; testId: string; children: ReactNode }) {
  return (
    <Dialog open={open} onOpenChange={(next) => (saving ? undefined : onOpenChange(next))}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg" data-testid={testId}>
        {open ? children : null}
      </DialogContent>
    </Dialog>
  );
}

function ClosedNote({ day, closedThrough }: { day: string; closedThrough: string | null }) {
  const { tSafe } = usePayRunLabels();
  if (!closedThrough || !day || day > closedThrough) return null;
  return <p className="text-destructive text-xs">{tSafe("hr.payRuns.closedPeriod", "The books are closed through {day}: choose a later date.", { day: closedThrough })}</p>;
}

function AccountSelect({ id, value, onChange, accounts, disabled }: { id: string; value: string; onChange: (value: string) => void; accounts: MoneyAccountOption[]; disabled: boolean }) {
  const { account } = usePayRunLabels();
  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger id={id}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {accounts.map((entry) => (
          <SelectItem key={entry.id} value={entry.id}>
            {account(entry)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

const EVERY_BRANCH = "__all__";

/** "New pay run": how often, which period (any day of it), the pay day, and every branch or one. */
export function NewPayRunDialog({ open, onOpenChange, options }: { open: boolean; onOpenChange: (open: boolean) => void; options: PayRunFormOptions }) {
  const [saving, setSaving] = useState(false);
  return (
    <FormDialog open={open} onOpenChange={onOpenChange} saving={saving} testId="pay-run-new-dialog">
      <NewPayRunForm options={options} saving={saving} setSaving={setSaving} onClose={() => onOpenChange(false)} />
    </FormDialog>
  );
}

function NewPayRunForm({ options, saving, setSaving, onClose }: { options: PayRunFormOptions; saving: boolean; setSaving: (saving: boolean) => void; onClose: () => void }) {
  const { tSafe, frequency: frequencyLabel } = usePayRunLabels();
  const periodText = usePeriodText();
  const router = useRouter();
  const busiest = [...options.frequencies].sort((a, b) => b.people - a.people)[0]?.frequency ?? "monthly";
  const [frequency, setFrequency] = useState<PayFrequency>(busiest);
  const [day, setDay] = useState(options.today);
  const [payDay, setPayDay] = useState("");
  const [branch, setBranch] = useState(options.wholeBusiness ? EVERY_BRANCH : (options.branches[0]?.id ?? ""));
  const [requestKey, setRequestKey] = useState(() => `pay-run-${generateId()}`);
  const period = useMemo(() => (day ? payPeriodOf(frequency, day, options.periodSettings) : null), [frequency, day, options.periodSettings]);
  const inClosed = Boolean(options.closedThrough && period && period.to <= options.closedThrough);
  const ready = Boolean(period) && !inClosed && Boolean(branch) && (!payDay || (period !== null && payDay >= period.from));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setSaving(true);
    try {
      const result = await apiClient.post<{ payRun: PayRunView }>(
        "/api/hr/pay-runs",
        { frequency, day, payDay: payDay || null, locationId: branch === EVERY_BRANCH ? null : branch },
        { headers: { "Idempotency-Key": requestKey } },
      );
      toast.success(tSafe("hr.payRuns.created", "{number} was worked out for {count} people", { number: result.payRun.number, count: result.payRun.people }));
      onClose();
      router.push(`/hr/payroll/${result.payRun.id}`);
    } catch (error) {
      if (isKeptRefusal(error)) setRequestKey(`pay-run-${generateId()}`);
      toast.error(describeApiError(error, tSafe("hr.payRuns.saveFailed", "It was not saved")));
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} onKeyDown={preventEnterSubmit} className="space-y-4">
      <DialogHeader>
        <DialogTitle>{tSafe("hr.payRuns.new", "New pay run")}</DialogTitle>
        <DialogDescription>
          {tSafe("hr.payRuns.newHint", "Everyone paid this often, with a pay rate in the period, is worked out as a draft. Check it, then approve it.")}
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="pay-run-frequency">{tSafe("hr.payRuns.frequencyLabel", "Paid")}</Label>
          <Select value={frequency} onValueChange={(value) => setFrequency(value as PayFrequency)} disabled={saving}>
            <SelectTrigger id="pay-run-frequency">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PAY_FREQUENCIES.map((value) => (
                <SelectItem key={value} value={value}>
                  {frequencyLabel(value)} · {tSafe("hr.payRuns.peopleCount", "{count} people", { count: options.frequencies.find((entry) => entry.frequency === value)?.people ?? 0 })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="pay-run-day" required>{tSafe("hr.payRuns.dayInPeriod", "A day in the period")}</Label>
          <DateField id="pay-run-day" value={day} onChange={setDay} disabled={saving} invalid={inClosed} yearPicker />
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          {period ? (
            <p className="text-sm" data-testid="pay-run-period">
              {tSafe("hr.payRuns.periodIs", "Period: {period}", { period: periodText(period.from, period.to) })}
            </p>
          ) : (
            <p className="text-destructive text-sm">{tSafe("hr.payRuns.noWeeklyStart", "Set the day weekly pay counts from in Settings → HR → Pay first.")}</p>
          )}
          <ClosedNote day={period?.to ?? ""} closedThrough={options.closedThrough} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="pay-run-pay-day">{tSafe("hr.payRuns.payDay", "Pay day")}</Label>
          <DateField
            id="pay-run-pay-day"
            value={payDay}
            onChange={setPayDay}
            disabled={saving}
            placeholder={period ? tSafe("hr.payRuns.payDayDefault", "The period's last day") : ""}
            disableBefore={period ? dayToDate(period.from) : undefined}
            yearPicker
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="pay-run-branch" required>{tSafe("hr.payRuns.branch", "Branch")}</Label>
          <Select value={branch} onValueChange={setBranch} disabled={saving}>
            <SelectTrigger id="pay-run-branch">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {options.wholeBusiness ? <SelectItem value={EVERY_BRANCH}>{tSafe("hr.payRuns.everyBranch", "Every branch")}</SelectItem> : null}
              {options.branches.map((entry) => (
                <SelectItem key={entry.id} value={entry.id}>
                  {entry.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
          {tSafe("hr.payRuns.cancel", "Cancel")}
        </Button>
        <Button type="submit" disabled={!ready || saving} data-testid="pay-run-create">
          {saving ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
          {tSafe("hr.payRuns.workOut", "Work it out")}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** "Pay": one person (all or part of what is due) or everyone still owed, from cash or a bank. */
export function PayDialog({
  run,
  line,
  options,
  onOpenChange,
  onDone,
}: {
  run: PayRunView;
  /** One person; none pays everyone still owed. */
  line: PayRunLineView | null;
  options: PayRunFormOptions;
  onOpenChange: (open: boolean) => void;
  onDone: (run: PayRunView) => void;
}) {
  const [saving, setSaving] = useState(false);
  return (
    <FormDialog open onOpenChange={onOpenChange} saving={saving} testId="pay-run-pay-dialog">
      <PayForm run={run} line={line} options={options} saving={saving} setSaving={setSaving} onClose={() => onOpenChange(false)} onDone={onDone} />
    </FormDialog>
  );
}

function PayForm({
  run,
  line,
  options,
  saving,
  setSaving,
  onClose,
  onDone,
}: {
  run: PayRunView;
  line: PayRunLineView | null;
  options: PayRunFormOptions;
  saving: boolean;
  setSaving: (saving: boolean) => void;
  onClose: () => void;
  onDone: (run: PayRunView) => void;
}) {
  const { tSafe, money } = usePayRunLabels();
  const guardedPost = useCashGuardedPost();
  const owed = line ? [line] : run.lines.filter((entry) => entry.due > 0);
  const total = owed.reduce((sum, entry) => sum + entry.due, 0);
  const [amount, setAmount] = useState(line ? line.due : total);
  // The pay day once it has come, else today (a payment is never dated ahead).
  const [day, setDay] = useState(run.payDay < options.today ? run.payDay : options.today);
  const [accountId, setAccountId] = useState(options.moneyAccounts.find((entry) => entry.subtype === "bank")?.id ?? options.moneyAccounts[0]?.id ?? "");
  const [reference, setReference] = useState("");
  const [requestKey, setRequestKey] = useState(() => `pay-run-pay-${generateId()}`);
  const inClosed = Boolean(options.closedThrough && day <= options.closedThrough);
  const ready = owed.length > 0 && Boolean(accountId) && Boolean(day) && !inClosed && (!line || (amount > 0 && amount <= line.due + 0.000001));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setSaving(true);
    try {
      const result = await guardedPost(
        (key, allowOverdraw) =>
          apiClient.post<{ payRun: PayRunView }>(
            `/api/hr/pay-runs/${run.id}/payments`,
            {
              lineIds: line ? [line.id] : null,
              amount: line && amount < line.due ? amount : null,
              day,
              accountId,
              reference: reference.trim() || null,
              ...(allowOverdraw ? { allowOverdraw: true } : {}),
            },
            { headers: { "Idempotency-Key": key } },
          ),
        { key: requestKey, renewKey: setRequestKey, onRefused: (message) => toast.error(message) },
      );
      setSaving(false);
      if (!result) return;
      toast.success(line ? tSafe("hr.payRuns.paidOne", "{name} was paid", { name: line.employee.name }) : tSafe("hr.payRuns.paidAll", "Everyone owed was paid"));
      onClose();
      onDone(result.payRun);
    } catch (error) {
      if (isKeptRefusal(error)) setRequestKey(`pay-run-pay-${generateId()}`);
      toast.error(describeApiError(error, tSafe("hr.payRuns.payFailed", "It was not paid")));
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} onKeyDown={preventEnterSubmit} className="space-y-4">
      <DialogHeader>
        <DialogTitle>{line ? tSafe("hr.payRuns.payOneTitle", "Pay {name}", { name: line.employee.name }) : tSafe("hr.payRuns.payAllTitle", "Pay everyone")}</DialogTitle>
        <DialogDescription>
          {line
            ? tSafe("hr.payRuns.payOneHint", "{due} is still owed. Pay part of it now if you need to; the rest stays owed.", { due: money(line.due) })
            : tSafe("hr.payRuns.payAllHint", "{count} people are still owed {total} in all. Each gets their own payment, from the same account.", { count: owed.length, total: money(total) })}
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-3 sm:grid-cols-2">
        {line ? (
          <div className="space-y-1.5">
            <Label htmlFor="pay-amount" required>{tSafe("hr.payRuns.amount", "Amount")}</Label>
            <NumberInput id="pay-amount" inputMode="decimal" value={amount} min={0} step={0.01} whenEmpty={0} disabled={saving} onValueChange={(next) => setAmount(next ?? 0)} />
          </div>
        ) : null}
        <div className="space-y-1.5">
          <Label htmlFor="pay-day" required>{tSafe("hr.payRuns.paidOn", "Paid on")}</Label>
          <DateField id="pay-day" value={day} onChange={setDay} disabled={saving} disableAfter={dayToDate(options.today)} invalid={inClosed} yearPicker />
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="pay-account" required>{tSafe("hr.payRuns.paidFrom", "Paid from")}</Label>
          <AccountSelect id="pay-account" value={accountId} onChange={setAccountId} accounts={options.moneyAccounts} disabled={saving} />
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="pay-reference">{tSafe("hr.payRuns.reference", "Reference (optional)")}</Label>
          <Input id="pay-reference" value={reference} maxLength={120} onChange={(event) => setReference(event.target.value)} disabled={saving} />
        </div>
        <div className="sm:col-span-2">
          <ClosedNote day={day} closedThrough={options.closedThrough} />
        </div>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
          {tSafe("hr.payRuns.cancel", "Cancel")}
        </Button>
        <Button type="submit" disabled={!ready || saving} data-testid="pay-run-pay-confirm">
          {saving ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
          {tSafe("hr.payRuns.pay", "Pay")}
        </Button>
      </DialogFooter>
    </form>
  );
}

export const SECTION_KIND_FALLBACK: Record<PayRunItemKind, string> = {
  basic: "Basic pay",
  unpaid_leave: "Unpaid leave",
  absence: "Absence (taken off)",
  overtime: "Overtime",
  holiday: "Holiday",
  paid_leave: "Paid leave",
  commission: "Commission",
  bonus: "Bonus",
  allowance: "Allowance",
  leave_encash: "Leave paid out",
  other: "Other",
  advance_recovery: "Advance taken back",
  contribution: "Contribution",
  late: "Late arrival",
  early: "Early departure",
  variable: "Variable pay",
  festival_bonus: "Festival bonus",
  tax: "Income tax",
  pf_employee: "Provident fund",
  pf_employer: "Provident fund (business's share)",
  gratuity: "Gratuity",
  gratuity_provision: "Gratuity provision",
  pf_payout: "Provident fund paid out",
  arrears: "Arrears",
  reimbursement: "Expense paid back",
};

/** "Add a line" to one person's draft pay: a bonus, a correction, an absence taken off. */
export function AddLineDialog({
  run,
  line,
  preset,
  onOpenChange,
  onDone,
}: {
  run: PayRunView;
  line: PayRunLineView;
  /** Filled in from a warning (an absence with its amount). */
  preset?: { section: PayItemSection; kind: PayRunItemKind; name: string; amount: number; quantity?: number } | null;
  onOpenChange: (open: boolean) => void;
  onDone: (run: PayRunView) => void;
}) {
  const { tSafe, section: sectionLabel } = usePayRunLabels();
  const [saving, setSaving] = useState(false);
  const [section, setSection] = useState<PayItemSection>(preset?.section ?? "earning");
  const [kind, setKind] = useState<PayRunItemKind>(preset?.kind ?? "bonus");
  const [name, setName] = useState(preset?.name ?? "");
  const [amount, setAmount] = useState<number>(preset?.amount ?? 0);
  const [requestKey] = useState(() => `pay-run-item-${generateId()}`);
  // HRM2 (W1-B): a late or early line offered by a warning keeps its own kind.
  const kinds = preset && preset.section === section && !MANUAL_ITEM_KINDS[section].includes(preset.kind) ? [preset.kind] : MANUAL_ITEM_KINDS[section];
  const takenOff = kind === "absence" || kind === "late" || kind === "early";
  const ready = Boolean(name.trim()) && amount !== 0;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setSaving(true);
    try {
      const result = await apiClient.post<{ payRun: PayRunView }>(
        `/api/hr/pay-runs/${run.id}/lines/${line.id}/items`,
        { section, kind, name: name.trim(), amount, quantity: preset?.quantity ?? null },
        { headers: { "Idempotency-Key": requestKey } },
      );
      toast.success(tSafe("hr.payRuns.lineAdded", "The line was added and the pay worked out again"));
      onOpenChange(false);
      onDone(result.payRun);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.payRuns.saveFailed", "It was not saved")));
      setSaving(false);
    }
  };

  return (
    <FormDialog open onOpenChange={onOpenChange} saving={saving} testId="pay-run-add-line-dialog">
      <form onSubmit={(event) => void submit(event)} onKeyDown={preventEnterSubmit} className="space-y-4">
        <DialogHeader>
          <DialogTitle>{tSafe("hr.payRuns.addLineTitle", "Add a line to {name}'s pay", { name: line.employee.name })}</DialogTitle>
          <DialogDescription>{tSafe("hr.payRuns.addLineHint", "A line you add stays when the draft is worked out again. An earning counts in gross pay.")}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="line-section">{tSafe("hr.payRuns.section", "Part")}</Label>
            <Select
              value={section}
              onValueChange={(value) => {
                const next = value as PayItemSection;
                setSection(next);
                setKind(MANUAL_ITEM_KINDS[next][0]!);
              }}
              disabled={saving}
            >
              <SelectTrigger id="line-section">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PAY_ITEM_SECTIONS.map((value) => (
                  <SelectItem key={value} value={value}>
                    {value === "earning" ? tSafe("hr.payRuns.sections.earning", "Earning") : sectionLabel(value)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="line-kind">{tSafe("hr.payRuns.kind", "Kind")}</Label>
            <Select value={kind} onValueChange={(value) => setKind(value as PayRunItemKind)} disabled={saving || kinds.length === 1}>
              <SelectTrigger id="line-kind">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {kinds.map((value) => (
                  <SelectItem key={value} value={value}>
                    {tSafe(`hr.payRuns.kinds.${value}`, SECTION_KIND_FALLBACK[value])}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="line-name" required>{tSafe("hr.payRuns.lineName", "Name on the payslip")}</Label>
            <Input id="line-name" value={name} maxLength={120} onChange={(event) => setName(event.target.value)} disabled={saving} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="line-amount" required>{tSafe("hr.payRuns.amount", "Amount")}</Label>
            <NumberInput id="line-amount" inputMode="decimal" value={amount} step={0.01} whenEmpty={0} disabled={saving} onValueChange={(next) => setAmount(next ?? 0)} />
            <p className="text-muted-foreground text-xs">
              {takenOff ? tSafe("hr.payRuns.absenceHint", "Taken off the pay.") : tSafe("hr.payRuns.correctionHint", "Below zero takes it off (a correction).")}
            </p>
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            {tSafe("hr.payRuns.cancel", "Cancel")}
          </Button>
          <Button type="submit" disabled={!ready || saving} data-testid="pay-run-add-line-confirm">
            {saving ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
            {tSafe("hr.payRuns.addLine", "Add line")}
          </Button>
        </DialogFooter>
      </form>
    </FormDialog>
  );
}

/** "Pay out deductions": tax, pension or insurance payroll kept back, paid to whom it is owed. */
export function LiabilityPaymentDialog({
  open,
  onOpenChange,
  options,
  owed,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  options: LiabilityFormOptions;
  owed: number | null;
  onDone: () => void;
}) {
  const [saving, setSaving] = useState(false);
  return (
    <FormDialog open={open} onOpenChange={onOpenChange} saving={saving} testId="payroll-liability-dialog">
      <LiabilityForm options={options} owed={owed} saving={saving} setSaving={setSaving} onClose={() => onOpenChange(false)} onDone={onDone} />
    </FormDialog>
  );
}

function LiabilityForm({
  options,
  owed,
  saving,
  setSaving,
  onClose,
  onDone,
}: {
  options: LiabilityFormOptions;
  owed: number | null;
  saving: boolean;
  setSaving: (saving: boolean) => void;
  onClose: () => void;
  onDone: () => void;
}) {
  const { tSafe, money, account } = usePayRunLabels();
  const guardedPost = useCashGuardedPost();
  const [amount, setAmount] = useState(owed && owed > 0 ? owed : 0);
  const [day, setDay] = useState(options.today);
  const [accountId, setAccountId] = useState(options.moneyAccounts.find((entry) => entry.subtype === "bank")?.id ?? options.moneyAccounts[0]?.id ?? "");
  const [liabilityId, setLiabilityId] = useState(options.defaultLiabilityAccountId);
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [requestKey, setRequestKey] = useState(() => `payroll-liability-${generateId()}`);
  const inClosed = Boolean(options.closedThrough && day <= options.closedThrough);
  const ready = amount > 0 && Boolean(accountId) && Boolean(day) && !inClosed;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setSaving(true);
    try {
      const result = await guardedPost(
        (key, allowOverdraw) =>
          apiClient.post<{ payment: LiabilityPaymentView }>(
            "/api/hr/payroll-liabilities",
            {
              amount,
              day: day !== options.today ? day : null,
              accountId,
              liabilityAccountId: liabilityId === options.defaultLiabilityAccountId ? null : liabilityId,
              reference: reference.trim() || null,
              note: note.trim() || null,
              ...(allowOverdraw ? { allowOverdraw: true } : {}),
            },
            { headers: { "Idempotency-Key": key } },
          ),
        { key: requestKey, renewKey: setRequestKey, onRefused: (message) => toast.error(message) },
      );
      setSaving(false);
      if (!result) return;
      toast.success(tSafe("hr.payRuns.liabilityPaid", "{number} was recorded", { number: result.payment.number }));
      onClose();
      onDone();
    } catch (error) {
      if (isKeptRefusal(error)) setRequestKey(`payroll-liability-${generateId()}`);
      toast.error(describeApiError(error, tSafe("hr.payRuns.payFailed", "It was not paid")));
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} onKeyDown={preventEnterSubmit} className="space-y-4">
      <DialogHeader>
        <DialogTitle>{tSafe("hr.payRuns.liabilityTitle", "Pay out deductions")}</DialogTitle>
        <DialogDescription>
          {owed !== null
            ? tSafe("hr.payRuns.liabilityOwed", "Tax, pension or insurance the pay runs kept back, paid to whom it is owed. Payroll deductions payable holds {owed} now.", { owed: money(owed) })
            : tSafe("hr.payRuns.liabilityHint", "Tax, pension or insurance the pay runs kept back, paid to whom it is owed.")}
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="liability-amount" required>{tSafe("hr.payRuns.amount", "Amount")}</Label>
          <NumberInput id="liability-amount" inputMode="decimal" value={amount} min={0} step={0.01} whenEmpty={0} disabled={saving} onValueChange={(next) => setAmount(next ?? 0)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="liability-day" required>{tSafe("hr.payRuns.paidOn", "Paid on")}</Label>
          <DateField id="liability-day" value={day} onChange={setDay} disabled={saving} disableAfter={dayToDate(options.today)} invalid={inClosed} yearPicker />
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="liability-account">{tSafe("hr.payRuns.liabilityAccount", "Held in")}</Label>
          <Select value={liabilityId} onValueChange={setLiabilityId} disabled={saving}>
            <SelectTrigger id="liability-account">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {options.liabilities.map((entry) => (
                <SelectItem key={entry.id} value={entry.id}>
                  {account(entry)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="liability-paid-from" required>{tSafe("hr.payRuns.paidFrom", "Paid from")}</Label>
          <AccountSelect id="liability-paid-from" value={accountId} onChange={setAccountId} accounts={options.moneyAccounts} disabled={saving} />
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="liability-reference">{tSafe("hr.payRuns.reference", "Reference (optional)")}</Label>
          <Input id="liability-reference" value={reference} maxLength={120} onChange={(event) => setReference(event.target.value)} disabled={saving} />
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="liability-note">{tSafe("hr.payRuns.note", "Note (optional)")}</Label>
          <Textarea id="liability-note" value={note} maxLength={1000} rows={2} onChange={(event) => setNote(event.target.value)} disabled={saving} />
        </div>
        <div className="sm:col-span-2">
          <ClosedNote day={day} closedThrough={options.closedThrough} />
        </div>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
          {tSafe("hr.payRuns.cancel", "Cancel")}
        </Button>
        <Button type="submit" disabled={!ready || saving} data-testid="payroll-liability-confirm">
          {saving ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
          {tSafe("hr.payRuns.pay", "Pay")}
        </Button>
      </DialogFooter>
    </form>
  );
}
