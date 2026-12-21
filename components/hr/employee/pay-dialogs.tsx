"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { preventEnterSubmit } from "@/components/common/prevent-enter-submit";
import { useMoney } from "@/components/accounting/accounting-ui";
import { dayToDate } from "@/components/accounting/owner-loans-shared";
import { generateId } from "@/components/catalog/option-helpers";
import { laterDay, usePayLabels } from "@/components/hr/payroll/pay-ui";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { apiClient, describeApiError, isKeptRefusal } from "@/lib/api/client";
import { addDays } from "@/lib/dates/business-time";
import { PAY_ITEM_CALCS, PAY_ITEM_SECTIONS, PAY_TYPES, type PayItemCalc, type PayItemSection, type PayType } from "@/lib/hr/hr-values";
import type { PayAccountOptions } from "@/lib/hr/pay-accounts";
import type { EmployeePayView, PayItemView } from "@/lib/hr/pay-rates";
import { defaultProrate, editableFrom } from "@/lib/hr/pay-rules";
import type { PayTemplateView } from "@/lib/hr/pay-templates";

/** The calendar of a pay day: from the employee's joining, up to five years ahead. */
const FAR = (today: string) => dayToDate(addDays(today, 365 * 5));

/** The first day a new rate or line may start: the joining day, after the last paid day, today by default. */
function firstOpenDay(pay: EmployeePayView): string {
  return laterDay(pay.employee.hireDate, editableFrom(pay.lockedThrough));
}

function PayDialog({ title, description, saving, onClose, onSubmit, ready, submitLabel, children }: {
  title: string;
  description?: ReactNode;
  saving: boolean;
  onClose: () => void;
  onSubmit: () => Promise<void>;
  ready: boolean;
  submitLabel: string;
  children: ReactNode;
}) {
  const { t } = usePayLabels();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (ready && !saving) void onSubmit();
  };
  return (
    <Dialog open onOpenChange={(open) => (open || saving ? undefined : onClose())}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <form onSubmit={submit} onKeyDown={preventEnterSubmit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {description ? <DialogDescription>{description}</DialogDescription> : null}
          </DialogHeader>
          {children}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={saving || !ready}>
              {saving ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Sends a write with its Idempotency-Key, renewing the key when the server keeps a refusal; the new pay view on success. */
function useSave(prefix: string, onSaved: (pay: EmployeePayView) => void, onClose: () => void) {
  const { tSafe } = usePayLabels();
  const [saving, setSaving] = useState(false);
  const [key, setKey] = useState(() => `${prefix}-${generateId()}`);
  const save = async (send: (key: string) => Promise<{ pay: EmployeePayView }>, done: string) => {
    setSaving(true);
    try {
      const answer = await send(key);
      onSaved(answer.pay);
      toast.success(done);
      onClose();
    } catch (error) {
      if (isKeptRefusal(error)) setKey(`${prefix}-${generateId()}`);
      toast.error(describeApiError(error, tSafe("hr.pay.saveFailed", "It was not saved")));
    } finally {
      setSaving(false);
    }
  };
  return { saving, save };
}

function LockedNote({ pay }: { pay: EmployeePayView }) {
  const { tSafe } = usePayLabels();
  if (!pay.lockedThrough) return null;
  return (
    <p className="text-muted-foreground text-xs">
      {tSafe("hr.pay.lockedNote", "A pay run already paid through {day}: what changes starts on {next} or later.", {
        day: pay.lockedThrough,
        next: editableFrom(pay.lockedThrough) ?? "",
      })}
    </p>
  );
}

/** "Change rate": a rate from a day on; the day before it, the old rate still holds. */
export function RateDialog({ pay, onClose, onSaved }: { pay: EmployeePayView; onClose: () => void; onSaved: (pay: EmployeePayView) => void }) {
  const { tSafe, payType: payTypeLabel } = usePayLabels();
  const money = useMoney();
  const first = firstOpenDay(pay);
  const [effectiveFrom, setEffectiveFrom] = useState(laterDay(first, pay.today));
  const [payType, setPayType] = useState<PayType>(pay.current?.payType ?? "monthly");
  const [amount, setAmount] = useState(pay.current?.amount ?? 0);
  const [overtime, setOvertime] = useState<number | undefined>(pay.current?.overtimeHourlyRate ?? undefined);
  const [note, setNote] = useState("");
  const { saving, save } = useSave("pay-rate", onSaved, onClose);
  const tooEarly = Boolean(first) && effectiveFrom < first;
  const replaces = pay.rates.some((rate) => rate.effectiveFrom === effectiveFrom);
  const ready = Boolean(effectiveFrom) && amount >= 0 && !tooEarly;
  return (
    <PayDialog
      title={tSafe("hr.pay.setRateTitle", "Change {name}'s rate", { name: pay.employee.name })}
      description={tSafe("hr.pay.setRateHint", "The new rate holds from the day you choose. Pay before that day keeps the old one.")}
      saving={saving}
      onClose={onClose}
      ready={ready}
      submitLabel={tSafe("hr.pay.saveRate", "Save rate")}
      onSubmit={() =>
        save(
          (key) =>
            apiClient.post<{ pay: EmployeePayView }>(
              `/api/hr/employees/${pay.employee.id}/pay/rates`,
              { effectiveFrom, payType, amount, overtimeHourlyRate: overtime ?? null, note: note.trim() || null },
              { headers: { "Idempotency-Key": key } },
            ),
          tSafe("hr.pay.rateSaved", "The rate from {day} was saved", { day: effectiveFrom }),
        )
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="rate-from" required>{tSafe("hr.pay.from", "From")}</Label>
          <DateField id="rate-from" value={effectiveFrom} onChange={setEffectiveFrom} disabled={saving} disableBefore={dayToDate(first)} endMonth={FAR(pay.today)} invalid={tooEarly} yearPicker />
          {replaces ? <p className="text-xs text-amber-700 dark:text-amber-400">{tSafe("hr.pay.replacesRate", "A rate from this day exists: it is replaced.")}</p> : null}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="rate-type">{tSafe("hr.pay.payType", "Paid")}</Label>
          <Select value={payType} onValueChange={(value) => setPayType(value as PayType)} disabled={saving}>
            <SelectTrigger id="rate-type">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PAY_TYPES.map((type) => (
                <SelectItem key={type} value={type}>
                  {payTypeLabel(type)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="rate-amount">{tSafe("hr.pay.amount", "Rate")}</Label>
          <NumberInput id="rate-amount" inputMode="decimal" value={amount} min={0} step={0.01} whenEmpty={0} disabled={saving} onValueChange={(next) => setAmount(next ?? 0)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="rate-overtime">{tSafe("hr.pay.overtimeRateOptional", "One hour of overtime (optional)")}</Label>
          <NumberInput id="rate-overtime" inputMode="decimal" value={overtime} min={0} step={0.01} whenEmpty="keep" disabled={saving} onValueChange={setOvertime} />
          <p className="text-muted-foreground text-xs">{tSafe("hr.pay.overtimeRateHint", "Empty: an ordinary hour × the overtime multiplier of Settings → HR.")}</p>
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="rate-note">{tSafe("hr.pay.note", "Note")}</Label>
          <Textarea id="rate-note" rows={2} maxLength={500} value={note} disabled={saving} onChange={(event) => setNote(event.target.value)} />
        </div>
      </div>
      <LockedNote pay={pay} />
      {amount > 0 ? <p className="text-muted-foreground text-xs">{tSafe("hr.pay.rateSummary", "{amount}, {type}", { amount: money(amount), type: payTypeLabel(payType) })}</p> : null}
    </PayDialog>
  );
}

const DEFAULT = "default";

/** "Add a line" or "Change": an allowance, a deduction or a contribution, from one day to another. */
export function ItemDialog({
  pay,
  item,
  accounts,
  showTaxable = false,
  onClose,
  onSaved,
}: {
  pay: EmployeePayView;
  item: PayItemView | null;
  accounts: PayAccountOptions;
  /** HRM2 Q18: Settings → HR → Income tax is on, so an earning says whether it is taxable income. */
  showTaxable?: boolean;
  onClose: () => void;
  onSaved: (pay: EmployeePayView) => void;
}) {
  const { tSafe, section: sectionLabel, calc: calcLabel, account } = usePayLabels();
  const first = firstOpenDay(pay);
  const locked = Boolean(item?.locked);
  const [section, setSection] = useState<PayItemSection>(item?.section ?? "earning");
  const [name, setName] = useState(item?.name ?? "");
  const [calc, setCalc] = useState<PayItemCalc>(item?.calc ?? "fixed");
  const [value, setValue] = useState(item?.value ?? 0);
  const [prorate, setProrate] = useState(item?.prorate ?? defaultProrate("earning"));
  const [taxable, setTaxable] = useState(item?.taxable ?? true);
  const [accountId, setAccountId] = useState(item?.account?.id ?? DEFAULT);
  const [effectiveFrom, setEffectiveFrom] = useState(item?.effectiveFrom ?? laterDay(first, pay.today));
  const [effectiveTo, setEffectiveTo] = useState(item?.effectiveTo ?? "");
  const { saving, save } = useSave("pay-item", onSaved, onClose);
  const list = section === "deduction" ? accounts.liability : accounts.expense;
  const defaultId = section === "deduction" ? accounts.defaultLiabilityAccountId : accounts.defaultExpenseAccountId;
  const defaultAccount = list.find((entry) => entry.id === defaultId);
  const tooEarly = !locked && Boolean(first) && effectiveFrom < first;
  const endTooEarly = Boolean(effectiveTo) && (effectiveTo < effectiveFrom || (locked && pay.lockedThrough !== null && effectiveTo < pay.lockedThrough));
  const ready = name.trim().length > 0 && value >= 0 && Boolean(effectiveFrom) && !tooEarly && !endTooEarly && (calc === "fixed" || value <= 1000);

  const chooseSection = (next: PayItemSection) => {
    setSection(next);
    setAccountId(DEFAULT);
    if (!item) setProrate(defaultProrate(next));
  };

  const body = {
    section,
    name: name.trim(),
    calc,
    value,
    prorate,
    // Sent only while the tax is on, so the line keeps what it had (taxable when new) while it is off.
    ...(showTaxable && section === "earning" ? { taxable } : {}),
    accountId: accountId === DEFAULT ? null : accountId,
    effectiveFrom,
    effectiveTo: effectiveTo || null,
  };
  const url = item ? `/api/hr/employees/${pay.employee.id}/pay/items/${item.id}` : `/api/hr/employees/${pay.employee.id}/pay/items`;

  return (
    <PayDialog
      title={item ? tSafe("hr.pay.editItem", "Change {name}", { name: item.name }) : tSafe("hr.pay.addItem", "Add a line")}
      description={
        locked
          ? tSafe("hr.pay.itemLockedHint", "A pay run already paid this line, so only its last day can change. To change the amount, end it and add a new line.")
          : tSafe("hr.pay.itemHint", "An allowance adds to pay; a deduction (a tax, a pension, a loan) is kept back and owed to someone else; an employer contribution is paid by the business on top.")
      }
      saving={saving}
      onClose={onClose}
      ready={ready}
      submitLabel={tSafe("hr.pay.saveItem", "Save line")}
      onSubmit={() =>
        save(
          (key) =>
            item
              ? apiClient.patch<{ pay: EmployeePayView }>(url, locked ? { effectiveTo: effectiveTo || null } : body, { headers: { "Idempotency-Key": key } })
              : apiClient.post<{ pay: EmployeePayView }>(url, body, { headers: { "Idempotency-Key": key } }),
          tSafe("hr.pay.itemSaved", "{name} was saved", { name: name.trim() }),
        )
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="item-section">{tSafe("hr.pay.section", "Kind")}</Label>
          <Select value={section} onValueChange={(next) => chooseSection(next as PayItemSection)} disabled={saving || locked}>
            <SelectTrigger id="item-section">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PAY_ITEM_SECTIONS.map((entry) => (
                <SelectItem key={entry} value={entry}>
                  {sectionLabel(entry)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="item-name" required>{tSafe("hr.pay.itemName", "Line")}</Label>
          <Input
            id="item-name"
            value={name}
            maxLength={80}
            disabled={saving || locked}
            placeholder={tSafe("hr.pay.itemNamePlaceholder", "Transport, pension, income tax…")}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="item-calc">{tSafe("hr.pay.calc", "Worked out as")}</Label>
          <Select value={calc} onValueChange={(next) => setCalc(next as PayItemCalc)} disabled={saving || locked}>
            <SelectTrigger id="item-calc">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PAY_ITEM_CALCS.map((entry) => (
                <SelectItem key={entry} value={entry}>
                  {calcLabel(entry)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="item-value">{calc === "fixed" ? tSafe("hr.pay.itemValue", "Amount") : tSafe("hr.pay.percent", "Percent")}</Label>
          <NumberInput id="item-value" inputMode="decimal" value={value} min={0} max={calc === "fixed" ? undefined : 1000} step={0.01} whenEmpty={0} disabled={saving || locked} onValueChange={(next) => setValue(next ?? 0)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="item-from" required>{tSafe("hr.pay.from", "From")}</Label>
          <DateField id="item-from" value={effectiveFrom} onChange={setEffectiveFrom} disabled={saving || locked} disableBefore={dayToDate(first)} endMonth={FAR(pay.today)} invalid={tooEarly} yearPicker />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="item-to">{tSafe("hr.pay.toOptional", "Last day (optional)")}</Label>
          <DateField
            id="item-to"
            value={effectiveTo}
            onChange={setEffectiveTo}
            disabled={saving}
            disableBefore={dayToDate(laterDay(effectiveFrom, locked ? pay.lockedThrough : null))}
            endMonth={FAR(pay.today)}
            invalid={endTooEarly}
            placeholder={tSafe("hr.pay.noEnd", "No end")}
            yearPicker
          />
          {effectiveTo ? (
            <button type="button" className="text-muted-foreground text-xs underline" disabled={saving} onClick={() => setEffectiveTo("")}>
              {tSafe("hr.pay.clearEnd", "No end")}
            </button>
          ) : null}
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="item-account">{section === "deduction" ? tSafe("hr.pay.heldIn", "Held in") : tSafe("hr.pay.bookedTo", "Booked to")}</Label>
          <Select value={accountId} onValueChange={setAccountId} disabled={saving || locked}>
            <SelectTrigger id="item-account">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={DEFAULT}>
                {defaultAccount ? tSafe("hr.pay.defaultAccountNamed", "The default ({account})", { account: account(defaultAccount) }) : tSafe("hr.pay.defaultAccount", "The default")}
              </SelectItem>
              {list.map((entry) => (
                <SelectItem key={entry.id} value={entry.id}>
                  {account(entry)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {calc === "fixed" ? (
          <label htmlFor="item-prorate" className="flex items-start gap-2 text-sm sm:col-span-2">
            <Checkbox id="item-prorate" checked={prorate} disabled={saving || locked} onCheckedChange={(on) => setProrate(on === true)} />
            <span>
              {tSafe("hr.pay.prorate", "Pay it by the days worked")}
              <span className="text-muted-foreground block text-xs">
                {tSafe("hr.pay.prorateHint", "Someone who joins or leaves mid-month gets a share of it.")}
              </span>
            </span>
          </label>
        ) : null}
        {showTaxable && section === "earning" ? (
          <label htmlFor="item-taxable" className="flex items-start gap-2 text-sm sm:col-span-2">
            <Checkbox id="item-taxable" checked={taxable} disabled={saving || locked} onCheckedChange={(on) => setTaxable(on === true)} data-testid="pay-item-taxable" />
            <span>
              {tSafe("hr.tax.taxableLine", "Taxable income")}
              <span className="text-muted-foreground block text-xs">
                {tSafe("hr.tax.taxableLineHint", "Counted when income tax is worked out. Switch it off for an allowance the tax rules leave out.")}
              </span>
            </span>
          </label>
        ) : null}
      </div>
      <LockedNote pay={pay} />
    </PayDialog>
  );
}

/** "Bank and tax": where pay is sent. */
export function DetailsDialog({ pay, onClose, onSaved }: { pay: EmployeePayView; onClose: () => void; onSaved: (pay: EmployeePayView) => void }) {
  const { tSafe } = usePayLabels();
  const [details, setDetails] = useState(pay.details);
  const { saving, save } = useSave("pay-details", onSaved, onClose);
  const field = (key: keyof typeof details, label: string, max: number) => (
    <div className="space-y-1.5">
      <Label htmlFor={`pay-${key}`}>{label}</Label>
      <Input
        id={`pay-${key}`}
        value={details[key] ?? ""}
        maxLength={max}
        autoComplete="off"
        disabled={saving}
        onChange={(event) => setDetails((current) => ({ ...current, [key]: event.target.value }))}
      />
    </div>
  );
  return (
    <PayDialog
      title={tSafe("hr.pay.detailsTitle", "Bank and tax")}
      description={tSafe("hr.pay.detailsHint", "Used for the bank file of each pay run. Leave a box empty when it does not apply.")}
      saving={saving}
      onClose={onClose}
      ready
      submitLabel={tSafe("hr.pay.saveDetails", "Save")}
      onSubmit={() =>
        save(
          (key) =>
            apiClient.patch<{ pay: EmployeePayView }>(
              `/api/hr/employees/${pay.employee.id}/pay`,
              Object.fromEntries(Object.entries(details).map(([name, value]) => [name, value?.trim() || null])),
              { headers: { "Idempotency-Key": key } },
            ),
          tSafe("hr.pay.detailsSaved", "Bank and tax details were saved"),
        )
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        {field("bankAccountName", tSafe("hr.pay.bankAccountName", "Account name"), 120)}
        {field("bankName", tSafe("hr.pay.bankName", "Bank"), 120)}
        {field("bankAccountNumber", tSafe("hr.pay.bankAccountNumber", "Account number or IBAN"), 60)}
        {field("bankRouting", tSafe("hr.pay.bankRouting", "Routing, sort code or SWIFT"), 60)}
        {field("taxId", tSafe("hr.pay.taxId", "Tax ID"), 60)}
      </div>
    </PayDialog>
  );
}

/** "Fill from a template": the template's rate and lines from a day on. */
export function TemplateApplyDialog({ pay, templates, onClose, onSaved }: { pay: EmployeePayView; templates: PayTemplateView[]; onClose: () => void; onSaved: (pay: EmployeePayView) => void }) {
  const { tSafe, payPer } = usePayLabels();
  const money = useMoney();
  const first = firstOpenDay(pay);
  const [templateId, setTemplateId] = useState(templates[0]?.id ?? "");
  const [effectiveFrom, setEffectiveFrom] = useState(laterDay(first, pay.today));
  const { saving, save } = useSave("pay-template", onSaved, onClose);
  const template = templates.find((entry) => entry.id === templateId);
  const tooEarly = Boolean(first) && effectiveFrom < first;
  return (
    <PayDialog
      title={tSafe("hr.pay.applyTemplate", "Fill from a template")}
      description={tSafe("hr.pay.applyTemplateHint", "Sets the template's rate and adds its lines from the day you choose. Changing the template later changes nobody's pay.")}
      saving={saving}
      onClose={onClose}
      ready={Boolean(template) && Boolean(effectiveFrom) && !tooEarly}
      submitLabel={tSafe("hr.pay.apply", "Fill in")}
      onSubmit={() =>
        save(
          (key) => apiClient.post<{ pay: EmployeePayView }>(`/api/hr/employees/${pay.employee.id}/pay/template`, { templateId, effectiveFrom }, { headers: { "Idempotency-Key": key } }),
          tSafe("hr.pay.templateApplied", "{template} was applied from {day}", { template: template?.name ?? "", day: effectiveFrom }),
        )
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="apply-template" required>{tSafe("hr.pay.template", "Template")}</Label>
          <Select value={templateId} onValueChange={setTemplateId} disabled={saving}>
            <SelectTrigger id="apply-template">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {templates.map((entry) => (
                <SelectItem key={entry.id} value={entry.id}>
                  {entry.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {template ? (
            <p className="text-muted-foreground text-xs">
              {tSafe("hr.pay.templateSummary", "{amount} {per}, {count} lines", { amount: money(template.amount), per: payPer(template.payType), count: template.items.length })}
            </p>
          ) : null}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="apply-from" required>{tSafe("hr.pay.from", "From")}</Label>
          <DateField id="apply-from" value={effectiveFrom} onChange={setEffectiveFrom} disabled={saving} disableBefore={dayToDate(first)} endMonth={FAR(pay.today)} invalid={tooEarly} yearPicker />
        </div>
      </div>
      <LockedNote pay={pay} />
    </PayDialog>
  );
}
