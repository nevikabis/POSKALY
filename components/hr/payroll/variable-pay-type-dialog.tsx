"use client";

import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRequestKey } from "@/hooks/use-request-key";
import { apiClient, describeApiError } from "@/lib/api/client";
import { VARIABLE_PAY_BASES, type VariablePayBasis } from "@/lib/hr/hr-values";
import type { VariablePayOptions, VariablePayTypeView } from "@/lib/hr/variable-pay";
import { VARIABLE_PAY_LIMITS } from "@/lib/hr/variable-pay-rules";
import { BASIS_FALLBACK } from "./variable-pay-ui";

type Audience = "everyone" | "departments" | "people";
const DEFAULT_ACCOUNT = "default";

/** A variable pay type, new or changed (docs/HRM2_PLAN.md §4.6, Q16, Q18). */
export function VariablePayTypeDialog({
  type,
  options,
  onOpenChange,
  onSaved,
}: {
  type: VariablePayTypeView | null;
  options: VariablePayOptions | null;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const requestKey = useRequestKey("hr-variable-pay-type");
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState(type?.name ?? "");
  const [section, setSection] = useState<"earning" | "deduction">(type?.section ?? "earning");
  const [basis, setBasis] = useState<VariablePayBasis>(type?.basis ?? "per_day_present");
  const [rate, setRate] = useState<number | undefined>(type?.rate ?? undefined);
  const [shiftLabel, setShiftLabel] = useState(type?.shiftLabel ?? "");
  const [accountId, setAccountId] = useState(type?.accountId ?? DEFAULT_ACCOUNT);
  const [taxable, setTaxable] = useState(type?.taxable ?? true);
  const [pfBase, setPfBase] = useState(type?.pfBase ?? false);
  const [active, setActive] = useState(type?.active ?? true);
  const [audience, setAudience] = useState<Audience>(
    !type || type.appliesTo.everyone ? "everyone" : type.appliesTo.employeeIds?.length ? "people" : "departments",
  );
  const [departmentIds, setDepartmentIds] = useState<string[]>(type?.appliesTo.departmentIds ?? []);
  const [employeeIds, setEmployeeIds] = useState<string[]>(type?.appliesTo.employeeIds ?? []);
  const [search, setSearch] = useState("");

  const accounts = section === "deduction" ? (options?.accounts.liability ?? []) : (options?.accounts.expense ?? []);
  const people = useMemo(() => {
    const query = search.trim().toLowerCase();
    const all = options?.people ?? [];
    return query ? all.filter((person) => person.name.toLowerCase().includes(query) || person.code.toLowerCase().includes(query)) : all;
  }, [options, search]);
  const auto = basis !== "manual";
  const ready = Boolean(name.trim()) && (!auto || (rate ?? 0) > 0) && (basis !== "per_shift_label" || Boolean(shiftLabel.trim()));
  const toggle = (list: string[], id: string, on: boolean) => (on ? [...new Set([...list, id])] : list.filter((entry) => entry !== id));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setSaving(true);
    const body = {
      name: name.trim(),
      section,
      basis,
      rate: rate ?? null,
      shiftLabel: basis === "per_shift_label" ? shiftLabel.trim() : null,
      accountId: accountId === DEFAULT_ACCOUNT ? null : accountId,
      taxable,
      pfBase,
      active,
      appliesTo:
        audience === "everyone"
          ? { everyone: true }
          : audience === "departments"
            ? { everyone: false, departmentIds }
            : { everyone: false, employeeIds },
    };
    try {
      if (type) await apiClient.patch(`/api/hr/variable-pay/types/${type.id}`, body, { headers: { "Idempotency-Key": requestKey.current() } });
      else await apiClient.post("/api/hr/variable-pay/types", body, { headers: { "Idempotency-Key": requestKey.current() } });
      requestKey.settle();
      toast.success(tSafe("hr.variablePay.typeSaved", "The type was saved"));
      onSaved();
    } catch (error) {
      requestKey.settle(error);
      toast.error(describeApiError(error, tSafe("hr.variablePay.saveFailed", "It was not saved")));
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (saving ? undefined : onOpenChange(open))}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg" data-testid="variable-pay-type-dialog">
        <form onSubmit={(event) => void submit(event)} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{type ? tSafe("hr.variablePay.editType", "Change {name}", { name: type.name }) : tSafe("hr.variablePay.newType", "New type")}</DialogTitle>
            <DialogDescription>{tSafe("hr.variablePay.typeHint", "Its name is the line's name on the payslip.")}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="vp-name" required>{tSafe("common.name", "Name")}</Label>
              <Input id="vp-name" value={name} maxLength={VARIABLE_PAY_LIMITS.name} onChange={(event) => setName(event.target.value)} disabled={saving} data-testid="variable-pay-type-name" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="vp-basis">{tSafe("hr.variablePay.basisLabel", "Worked out by")}</Label>
              <Select value={basis} onValueChange={(value) => setBasis(value as VariablePayBasis)} disabled={saving || (type !== null && type.pending > 0)}>
                <SelectTrigger id="vp-basis" data-testid="variable-pay-type-basis">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {VARIABLE_PAY_BASES.map((value) => (
                    <SelectItem key={value} value={value}>
                      {tSafe(`hr.variablePay.basis.${value}`, BASIS_FALLBACK[value])}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="vp-section">{tSafe("hr.variablePay.section", "Part")}</Label>
              <Select
                value={section}
                onValueChange={(value) => {
                  setSection(value as "earning" | "deduction");
                  setAccountId(DEFAULT_ACCOUNT);
                }}
                disabled={saving}
              >
                <SelectTrigger id="vp-section">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="earning">{tSafe("hr.payRuns.sections.earning", "Earning")}</SelectItem>
                  <SelectItem value="deduction">{tSafe("hr.variablePay.deduction", "Deduction")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="vp-rate" required={auto}>{auto ? tSafe("hr.variablePay.rate", "Amount each") : tSafe("hr.variablePay.rateOptional", "Amount each (optional)")}</Label>
              <NumberInput id="vp-rate" inputMode="decimal" min={0} step={0.01} value={rate}  onValueChange={setRate} disabled={saving} data-testid="variable-pay-type-rate" />
              {!auto ? <p className="text-muted-foreground text-xs">{tSafe("hr.variablePay.rateManualHint", "With an amount each, the grid and the file take how many; without, the amount itself.")}</p> : null}
            </div>
            {basis === "per_shift_label" ? (
              <div className="space-y-1.5">
                <Label htmlFor="vp-label" required>{tSafe("hr.variablePay.shiftLabel", "Shift label")}</Label>
                <Input id="vp-label" value={shiftLabel} maxLength={VARIABLE_PAY_LIMITS.shiftLabel} placeholder="Night" onChange={(event) => setShiftLabel(event.target.value)} disabled={saving} />
              </div>
            ) : null}
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="vp-account">{tSafe("hr.variablePay.account", "Account")}</Label>
              <Select value={accountId} onValueChange={setAccountId} disabled={saving}>
                <SelectTrigger id="vp-account">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={DEFAULT_ACCOUNT}>
                    {section === "deduction" ? tSafe("hr.variablePay.defaultLiability", "Payroll deductions payable") : tSafe("hr.variablePay.defaultExpense", "The salary expense account")}
                  </SelectItem>
                  {accounts.map((account) => (
                    <SelectItem key={account.id} value={account.id}>
                      {account.code} · {account.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="vp-audience">{tSafe("hr.variablePay.appliesTo", "For")}</Label>
              <Select value={audience} onValueChange={(value) => setAudience(value as Audience)} disabled={saving}>
                <SelectTrigger id="vp-audience">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="everyone">{tSafe("hr.variablePay.everyone", "Everyone")}</SelectItem>
                  <SelectItem value="departments">{tSafe("hr.variablePay.someDepartments", "Some departments")}</SelectItem>
                  <SelectItem value="people">{tSafe("hr.variablePay.somePeople", "Some people")}</SelectItem>
                </SelectContent>
              </Select>
              {!auto && audience !== "everyone" ? <p className="text-muted-foreground text-xs">{tSafe("hr.variablePay.appliesToManual", "Amounts given by hand are paid to whoever they were given to.")}</p> : null}
              {audience === "departments" ? (
                <div className="flex flex-wrap gap-x-4 gap-y-2 pt-1">
                  {(options?.departments ?? []).map((department) => (
                    <label key={department.id} className="flex items-center gap-2 text-sm">
                      <Checkbox checked={departmentIds.includes(department.id)} onCheckedChange={(on) => setDepartmentIds(toggle(departmentIds, department.id, on === true))} disabled={saving} />
                      {department.name}
                    </label>
                  ))}
                </div>
              ) : null}
              {audience === "people" ? (
                <div className="space-y-2 pt-1">
                  <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder={tSafe("hr.variablePay.searchPeople", "Search by name or number")} disabled={saving} />
                  <div className="max-h-48 space-y-1 overflow-y-auto rounded-md border p-2">
                    {people.map((person) => (
                      <label key={person.id} className="flex items-center gap-2 text-sm">
                        <Checkbox checked={employeeIds.includes(person.id)} onCheckedChange={(on) => setEmployeeIds(toggle(employeeIds, person.id, on === true))} disabled={saving} />
                        {person.name} <span className="text-muted-foreground font-mono text-xs">{person.code}</span>
                      </label>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
            <label className="flex items-center justify-between gap-3 text-sm sm:col-span-2">
              <span>
                {tSafe("hr.variablePay.taxable", "Taxable")}
                <span className="text-muted-foreground block text-xs">{tSafe("hr.variablePay.taxableHint", "Counts as income for income tax, when tax is switched on.")}</span>
              </span>
              <Switch checked={taxable} onCheckedChange={setTaxable} disabled={saving || section === "deduction"} />
            </label>
            <label className="flex items-center justify-between gap-3 text-sm sm:col-span-2">
              <span>
                {tSafe("hr.variablePay.pfBase", "Counts for the provident fund")}
                <span className="text-muted-foreground block text-xs">{tSafe("hr.variablePay.pfBaseHint", "Part of the pay the provident fund is worked out on, when it is on gross pay.")}</span>
              </span>
              <Switch checked={pfBase} onCheckedChange={setPfBase} disabled={saving || section === "deduction"} />
            </label>
            {type ? (
              <label className="flex items-center justify-between gap-3 text-sm sm:col-span-2">
                <span>
                  {tSafe("hr.variablePay.active", "In use")}
                  <span className="text-muted-foreground block text-xs">{tSafe("hr.variablePay.activeHint", "Off: pay runs stop working it out and the grid hides it. Amounts already given are still paid.")}</span>
                </span>
                <Switch checked={active} onCheckedChange={setActive} disabled={saving} />
              </label>
            ) : null}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
              {tSafe("common.cancel", "Cancel")}
            </Button>
            <Button type="submit" disabled={!ready || saving} data-testid="variable-pay-type-save">
              {saving ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null}
              {tSafe("common.save", "Save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
