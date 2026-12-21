"use client";

import { useMemo, useState, type FormEvent } from "react";
import { ArrowLeft } from "@/components/icons/i/arrow-left";
import { Loader2 } from "@/components/icons/i/loader-2";
import { preventEnterSubmit } from "@/components/common/prevent-enter-submit";
import { TableFrame } from "@/components/common/table-frame";
import { generateId } from "@/components/catalog/option-helpers";
import { employmentTypeLabel } from "@/components/hr/employees/employee-ui";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError, isKeptRefusal } from "@/lib/api/client";
import type { BonusFormOptions, BonusPreview, BonusTemplateView } from "@/lib/hr/bonus";
import type { BonusRules } from "@/lib/hr/bonus-rules";
import { BONUS_BASES, EMPLOYMENT_TYPES, type BonusBasis, type EmploymentType } from "@/lib/hr/hr-values";
import type { PayRunView } from "@/lib/hr/pay-runs";
import { cn } from "@/lib/utils";
import { useBonusLabels } from "./bonus-ui";
import { FormDialog } from "./pay-run-dialogs";

/**
 * HR → Payroll → Bonus's dialogs (docs/HRM2_PLAN.md §4.5): a template, and a
 * new bonus run: its rules (from a template or typed), then the preview of
 * everyone, who is left out and why, each amount to change or leave out,
 * and the draft made from it.
 */

const EVERY_BRANCH = "__all__";
const NO_TEMPLATE = "__none__";

const blankRules = (options: Pick<BonusFormOptions, "bonusDuringProbation">): BonusRules => ({
  basis: "percent_basic",
  value: 100,
  minServiceMonths: 0,
  prorateByService: false,
  includeProbation: options.bonusDuringProbation,
  employmentTypes: [],
  appliesTo: { everyone: true },
});

const rulesOf = (template: BonusTemplateView): BonusRules => ({
  basis: template.basis,
  value: template.value,
  minServiceMonths: template.minServiceMonths,
  prorateByService: template.prorateByService,
  includeProbation: template.includeProbation,
  employmentTypes: template.employmentTypes,
  appliesTo: template.appliesTo,
});

/** The rules a template and a bonus run share: how much, and who qualifies. */
function RulesFields({ rules, onChange, options, disabled, idPrefix }: { rules: BonusRules; onChange: (rules: BonusRules) => void; options: BonusFormOptions; disabled: boolean; idPrefix: string }) {
  const { tSafe, basis: basisLabel } = useBonusLabels();
  const set = (patch: Partial<BonusRules>) => onChange({ ...rules, ...patch });
  const toggle = <T,>(list: readonly T[], value: T, on: boolean) => (on ? [...list, value] : list.filter((entry) => entry !== value));
  const departments = rules.appliesTo.departmentIds ?? [];
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="space-y-1.5">
        <Label htmlFor={`${idPrefix}-basis`}>{tSafe("hr.bonus.basisLabel", "Amount")}</Label>
        <Select value={rules.basis} onValueChange={(value) => set({ basis: value as BonusBasis })} disabled={disabled}>
          <SelectTrigger id={`${idPrefix}-basis`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {BONUS_BASES.map((value) => (
              <SelectItem key={value} value={value}>
                {basisLabel(value)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${idPrefix}-value`} required>{rules.basis === "fixed" ? tSafe("hr.payRuns.amount", "Amount") : tSafe("hr.bonus.percent", "Percent")}</Label>
        <NumberInput id={`${idPrefix}-value`} inputMode="decimal" value={rules.value} min={0} step={0.01} whenEmpty={0} disabled={disabled} onValueChange={(next) => set({ value: next ?? 0 })} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${idPrefix}-months`}>{tSafe("hr.bonus.minServiceMonths", "Least months of service")}</Label>
        <NumberInput id={`${idPrefix}-months`} inputMode="numeric" value={rules.minServiceMonths} min={0} max={600} step={1} whenEmpty={0} disabled={disabled} onValueChange={(next) => set({ minServiceMonths: Math.trunc(next ?? 0) })} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${idPrefix}-who`}>{tSafe("hr.bonus.appliesTo", "Who it is for")}</Label>
        <Select value={rules.appliesTo.everyone ? "everyone" : "departments"} onValueChange={(value) => set({ appliesTo: value === "everyone" ? { everyone: true } : { everyone: false, departmentIds: [] } })} disabled={disabled}>
          <SelectTrigger id={`${idPrefix}-who`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="everyone">{tSafe("hr.bonus.everyone", "Everyone")}</SelectItem>
            <SelectItem value="departments">{tSafe("hr.bonus.someDepartments", "Some departments")}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {!rules.appliesTo.everyone ? (
        <div className="space-y-1.5 sm:col-span-2">
          {options.departments.length === 0 ? <p className="text-muted-foreground text-xs">{tSafe("hr.bonus.noDepartments", "No departments yet: add them in HR → Employees.")}</p> : null}
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {options.departments.map((department) => (
              <label key={department.id} className="flex items-center gap-2 text-sm">
                <Checkbox checked={departments.includes(department.id)} disabled={disabled} onCheckedChange={(on) => set({ appliesTo: { everyone: false, departmentIds: toggle(departments, department.id, on === true) } })} />
                {department.name}
              </label>
            ))}
          </div>
        </div>
      ) : null}
      <div className="space-y-1.5 sm:col-span-2">
        <Label>{tSafe("hr.bonus.employmentTypes", "Employment types (none ticked: every type)")}</Label>
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {EMPLOYMENT_TYPES.map((type) => (
            <label key={type} className="flex items-center gap-2 text-sm">
              <Checkbox checked={rules.employmentTypes.includes(type)} disabled={disabled} onCheckedChange={(on) => set({ employmentTypes: toggle<EmploymentType>(rules.employmentTypes, type, on === true) })} />
              {employmentTypeLabel(tSafe, type)}
            </label>
          ))}
        </div>
      </div>
      <label className="flex items-start gap-2 text-sm sm:col-span-2">
        <Switch checked={rules.prorateByService} disabled={disabled} onCheckedChange={(on) => set({ prorateByService: on })} />
        <span>
          {tSafe("hr.bonus.prorate", "Less for under a year's service")}
          <span className="text-muted-foreground block text-xs">{tSafe("hr.bonus.prorateHint", "The bonus × months of service ÷ 12.")}</span>
        </span>
      </label>
      {options.probationOn ? (
        <label className="flex items-start gap-2 text-sm sm:col-span-2">
          <Switch checked={rules.includeProbation} disabled={disabled} onCheckedChange={(on) => set({ includeProbation: on })} />
          <span>{tSafe("hr.bonus.includeProbation", "Include people still on probation")}</span>
        </label>
      ) : null}
    </div>
  );
}

/** A new template, or one changed. */
export function BonusTemplateDialog({ template, options, onOpenChange, onSaved }: { template: BonusTemplateView | null; options: BonusFormOptions; onOpenChange: (open: boolean) => void; onSaved: () => void }) {
  const { tSafe, account } = useBonusLabels();
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState(template?.name ?? "");
  const [rules, setRules] = useState<BonusRules>(() => (template ? rulesOf(template) : blankRules(options)));
  const [recoverAdvances, setRecoverAdvances] = useState(template?.recoverAdvances ?? false);
  const [taxable, setTaxable] = useState(template?.taxable ?? true);
  const [active, setActive] = useState(template?.isActive ?? true);
  const [accountId, setAccountId] = useState(template?.account?.id ?? "");
  const [requestKey, setRequestKey] = useState(() => `bonus-template-${generateId()}`);
  const ready = Boolean(name.trim()) && rules.value > 0;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setSaving(true);
    const body = { name: name.trim(), ...rules, recoverAdvances, taxable, isActive: active, accountId: accountId || null };
    try {
      if (template) await apiClient.patch(`/api/hr/bonus/templates/${template.id}`, body, { headers: { "Idempotency-Key": requestKey } });
      else await apiClient.post("/api/hr/bonus/templates", body, { headers: { "Idempotency-Key": requestKey } });
      toast.success(tSafe("hr.bonus.templateSaved", "The template was saved"));
      onOpenChange(false);
      onSaved();
    } catch (error) {
      if (isKeptRefusal(error)) setRequestKey(`bonus-template-${generateId()}`);
      toast.error(describeApiError(error, tSafe("hr.payRuns.saveFailed", "It was not saved")));
      setSaving(false);
    }
  };

  return (
    <FormDialog open onOpenChange={onOpenChange} saving={saving} testId="bonus-template-dialog">
      <form onSubmit={(event) => void submit(event)} onKeyDown={preventEnterSubmit} className="space-y-4">
        <DialogHeader>
          <DialogTitle>{template ? tSafe("hr.bonus.editTemplate", "Change the template") : tSafe("hr.bonus.newTemplate", "New template")}</DialogTitle>
          <DialogDescription>{tSafe("hr.bonus.templateHint", "How much the bonus is and who qualifies, kept to use again each festival.")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="bonus-template-name" required>{tSafe("hr.bonus.templateName", "Name")}</Label>
          <Input id="bonus-template-name" value={name} maxLength={80} onChange={(event) => setName(event.target.value)} disabled={saving} placeholder={tSafe("hr.bonus.templateNamePlaceholder", "Eid bonus")} />
        </div>
        <RulesFields rules={rules} onChange={setRules} options={options} disabled={saving} idPrefix="bonus-template" />
        <div className="space-y-1.5">
          <Label htmlFor="bonus-template-account">{tSafe("hr.bonus.account", "Booked to")}</Label>
          <Select value={accountId || "__default__"} onValueChange={(value) => setAccountId(value === "__default__" ? "" : value)} disabled={saving}>
            <SelectTrigger id="bonus-template-account">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__default__">{tSafe("hr.bonus.defaultAccount", "The salary account of Settings → HR")}</SelectItem>
              {options.expenseAccounts.map((entry) => (
                <SelectItem key={entry.id} value={entry.id}>
                  {account(entry)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-3">
          <label className="flex items-start gap-2 text-sm">
            <Switch checked={recoverAdvances} disabled={saving} onCheckedChange={setRecoverAdvances} />
            <span>
              {tSafe("hr.bonus.recoverAdvances", "Take open advances back from the bonus")}
              <span className="text-muted-foreground block text-xs">{tSafe("hr.bonus.recoverHint", "Off: the bonus reaches them whole.")}</span>
            </span>
          </label>
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={taxable} disabled={saving} onCheckedChange={setTaxable} />
            {tSafe("hr.bonus.taxable", "Counts as taxable income")}
          </label>
          {template ? (
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={active} disabled={saving} onCheckedChange={setActive} />
              {tSafe("hr.bonus.inUse", "In use")}
            </label>
          ) : null}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            {tSafe("hr.payRuns.cancel", "Cancel")}
          </Button>
          <Button type="submit" disabled={!ready || saving} data-testid="bonus-template-save">
            {saving ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
            {tSafe("hr.bonus.save", "Save")}
          </Button>
        </DialogFooter>
      </form>
    </FormDialog>
  );
}

interface Choice {
  included: boolean;
  amount: number;
}

/** "New bonus run": its rules, then the preview of everyone, then the draft. */
export function NewBonusRunDialog({ options, onOpenChange }: { options: BonusFormOptions; onOpenChange: (open: boolean) => void }) {
  const { tSafe, money, exclusion } = useBonusLabels();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [templateId, setTemplateId] = useState(NO_TEMPLATE);
  const [title, setTitle] = useState("");
  const [rules, setRules] = useState<BonusRules>(() => blankRules(options));
  const [payDay, setPayDay] = useState(options.today);
  const [branch, setBranch] = useState(options.wholeBusiness ? EVERY_BRANCH : (options.branches[0]?.id ?? ""));
  const [preview, setPreview] = useState<BonusPreview | null>(null);
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [requestKey, setRequestKey] = useState(() => `bonus-run-${generateId()}`);
  const request = { templateId: templateId === NO_TEMPLATE ? null : templateId, title: title.trim(), rules, payDay, locationId: branch === EVERY_BRANCH ? null : branch };
  const ready = Boolean(title.trim()) && Boolean(payDay) && Boolean(branch) && rules.value > 0;

  const chooseTemplate = (id: string) => {
    setTemplateId(id);
    const template = options.templates.find((entry) => entry.id === id);
    if (template) {
      setRules(rulesOf(template));
      if (!title.trim()) setTitle(`${template.name} ${payDay.slice(0, 4)}`);
    }
  };

  const showPreview = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setBusy(true);
    try {
      const answer = await apiClient.post<{ preview: BonusPreview }>("/api/hr/bonus/preview", request);
      setPreview(answer.preview);
      setChoices(Object.fromEntries(answer.preview.rows.map((row) => [row.employee.id, { included: row.eligible, amount: row.amount }])));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.bonus.previewFailed", "The preview could not be worked out")));
    } finally {
      setBusy(false);
    }
  };

  const chosen = useMemo(() => (preview ? preview.rows.filter((row) => choices[row.employee.id]?.included && (choices[row.employee.id]?.amount ?? 0) > 0) : []), [preview, choices]);
  const total = chosen.reduce((sum, row) => sum + (choices[row.employee.id]?.amount ?? 0), 0);

  const make = async () => {
    if (!preview || chosen.length === 0) return;
    setBusy(true);
    const overrides = preview.rows.flatMap((row): Array<{ employeeId: string; amount?: number; excluded?: boolean }> => {
      const choice = choices[row.employee.id];
      if (!choice) return [];
      if (!choice.included) return row.eligible ? [{ employeeId: row.employee.id, excluded: true }] : [];
      return choice.amount !== row.amount || !row.eligible ? [{ employeeId: row.employee.id, amount: choice.amount }] : [];
    });
    try {
      const answer = await apiClient.post<{ payRun: PayRunView }>("/api/hr/bonus/runs", { ...request, overrides }, { headers: { "Idempotency-Key": requestKey } });
      toast.success(tSafe("hr.bonus.made", "{number} was made as a draft for {count} people", { number: answer.payRun.number, count: answer.payRun.people }));
      onOpenChange(false);
      router.push(`/hr/payroll/${answer.payRun.id}`);
    } catch (error) {
      if (isKeptRefusal(error)) setRequestKey(`bonus-run-${generateId()}`);
      toast.error(describeApiError(error, tSafe("hr.payRuns.saveFailed", "It was not saved")));
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(next) => (busy ? undefined : onOpenChange(next))}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl" data-testid="bonus-run-dialog">
        {preview ? (
          <div className="space-y-4">
            <DialogHeader>
              <DialogTitle>{preview.title}</DialogTitle>
              <DialogDescription>
                {tSafe("hr.bonus.previewSummary", "{count} people get {total}, paid on {day}. Change an amount, or untick someone to leave them out.", {
                  count: chosen.length,
                  total: money(total),
                  day: preview.payDay,
                })}
              </DialogDescription>
            </DialogHeader>
            {preview.rows.length === 0 ? (
              <p className="text-muted-foreground text-sm">{tSafe("hr.bonus.previewEmpty", "Nobody works at this branch.")}</p>
            ) : (
              <TableFrame>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-[1%]">
                      <span className="sr-only">{tSafe("hr.bonus.include", "Give it")}</span>
                    </TableHead>
                    <TableHead>{tSafe("hr.payRuns.employee", "Employee")}</TableHead>
                    <TableHead className="hidden sm:table-cell">{tSafe("hr.bonus.basicColumn", "Basic pay")}</TableHead>
                    <TableHead className="w-40 text-right">{tSafe("hr.bonus.amountColumn", "Bonus")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {preview.rows.map((row) => {
                    const choice = choices[row.employee.id] ?? { included: false, amount: 0 };
                    const never = row.reason === "not_started" || row.reason === "ended";
                    const update = (patch: Partial<Choice>) => setChoices((current) => ({ ...current, [row.employee.id]: { ...choice, ...patch } }));
                    return (
                      <TableRow key={row.employee.id} data-testid={`bonus-preview-${row.employee.code}`} className={cn(!choice.included && "text-muted-foreground")}>
                        <TableCell className="align-top">
                          <Checkbox
                            checked={choice.included}
                            disabled={busy || never}
                            aria-label={tSafe("hr.bonus.include", "Give it")}
                            onCheckedChange={(on) => update({ included: on === true })}
                          />
                        </TableCell>
                        <TableCell className="align-top whitespace-normal">
                          <span className="font-medium">{row.employee.name}</span>
                          <span className="block text-xs">
                            {[row.employee.code, row.departmentName, tSafe("hr.bonus.serviceMonths", "{months} months", { months: row.serviceMonths })].filter(Boolean).join(" · ")}
                          </span>
                          {row.reason ? <span className="block text-xs text-amber-700 dark:text-amber-300">{exclusion(row.reason, row.serviceMonths)}</span> : null}
                        </TableCell>
                        <TableCell className="hidden align-top tabular-nums sm:table-cell">{row.payType ? money(row.basic) : "—"}</TableCell>
                        <TableCell className="align-top">
                          <NumberInput
                            inputMode="decimal"
                            className="text-right"
                            aria-label={tSafe("hr.bonus.amountColumn", "Bonus")}
                            value={choice.amount}
                            min={0}
                            step={0.01}
                            whenEmpty={0}
                            disabled={busy || !choice.included}
                            onValueChange={(next) => update({ amount: next ?? 0 })}
                          />
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </TableFrame>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setPreview(null)} disabled={busy}>
                <ArrowLeft className="mr-1.5 h-4 w-4" />
                {tSafe("hr.bonus.back", "Back")}
              </Button>
              <Button type="button" onClick={() => void make()} disabled={busy || chosen.length === 0} data-testid="bonus-run-make">
                {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
                {tSafe("hr.bonus.make", "Make the bonus run")}
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={(event) => void showPreview(event)} onKeyDown={preventEnterSubmit} className="space-y-4">
            <DialogHeader>
              <DialogTitle>{tSafe("hr.bonus.newRun", "New bonus run")}</DialogTitle>
              <DialogDescription>{tSafe("hr.bonus.newRunHint", "A festival bonus paid on its own, with its own payslips and payment. Nothing else is paid on it.")}</DialogDescription>
            </DialogHeader>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="bonus-run-template">{tSafe("hr.bonus.template", "Template")}</Label>
                <Select value={templateId} onValueChange={chooseTemplate} disabled={busy}>
                  <SelectTrigger id="bonus-run-template">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_TEMPLATE}>{tSafe("hr.bonus.noTemplate", "None: type the rules")}</SelectItem>
                    {options.templates.map((template) => (
                      <SelectItem key={template.id} value={template.id}>
                        {template.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="bonus-run-title" required>{tSafe("hr.bonus.title", "Name of the bonus")}</Label>
                <Input id="bonus-run-title" value={title} maxLength={120} onChange={(event) => setTitle(event.target.value)} disabled={busy} placeholder={tSafe("hr.bonus.titlePlaceholder", "Eid-ul-Fitr bonus 2027")} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="bonus-run-pay-day" required>{tSafe("hr.payRuns.payDay", "Pay day")}</Label>
                <DateField id="bonus-run-pay-day" value={payDay} onChange={setPayDay} disabled={busy} yearPicker />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="bonus-run-branch" required>{tSafe("hr.payRuns.branch", "Branch")}</Label>
                <Select value={branch} onValueChange={setBranch} disabled={busy}>
                  <SelectTrigger id="bonus-run-branch">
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
            <RulesFields rules={rules} onChange={setRules} options={options} disabled={busy} idPrefix="bonus-run" />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
                {tSafe("hr.payRuns.cancel", "Cancel")}
              </Button>
              <Button type="submit" disabled={!ready || busy} data-testid="bonus-run-preview">
                {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
                {tSafe("hr.bonus.preview", "Preview")}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
