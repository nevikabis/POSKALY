"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useLocale } from "next-intl";
import { CheckCircle2 } from "@/components/icons/i/check-circle-2";
import { Download } from "@/components/icons/i/download";
import { FileDown } from "@/components/icons/i/file-down";
import { FileUp } from "@/components/icons/i/file-up";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Lock } from "@/components/icons/i/lock";
import { Pencil } from "@/components/icons/i/pencil";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import { X } from "@/components/icons/i/x";
import { TableFrame } from "@/components/common/table-frame";
import { useMoney } from "@/components/accounting/accounting-ui";
import { employmentTypeLabel } from "@/components/hr/employees/employee-ui";
import type { HrContentProps } from "@/components/hr/hr-tab-props";
import { useFileDownload, usePeriodText } from "@/components/hr/payroll/pay-run-ui";
import { DONE_BADGE, MUTED_BADGE, usePayLabels, WARN_BADGE } from "@/components/hr/payroll/pay-ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { useRequestKey } from "@/hooks/use-request-key";
import { dayToDate } from "@/components/accounting/owner-loans-shared";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient, describeApiError } from "@/lib/api/client";
import { EMPLOYMENT_TYPES, type EmploymentType, type TaxYearRules, type TaxYearStatus } from "@/lib/hr/hr-values";
import type { TaxWithheldReport, TaxYearList, TaxYearView } from "@/lib/hr/tax";
import { slabProblems, TAX_LIMITS, type TaxSlab } from "@/lib/hr/tax-rules";

/**
 * HR → Payroll → Tax (docs/HRM2_PLAN.md §4.7, E1, Q17): the owner's tax
 * years, each with its slabs and rules; a year exported to a file and a file
 * imported (always as a draft); one year active at a time. Under them, what
 * the approved pay runs of a year kept back, by person and month, with each
 * person's certificate. posify ships no country's tax: the rules are the
 * owner's. Read with `hr.view_pay`, changed with `hr.manage_statutory`.
 */

const STATUS_FALLBACK: Record<TaxYearStatus, string> = { draft: "Draft", active: "Active", closed: "Closed" };
const STATUS_BADGE: Record<TaxYearStatus, string> = { draft: WARN_BADGE, active: DONE_BADGE, closed: MUTED_BADGE };

export function useTaxStatus() {
  const { tSafe } = usePayLabels();
  // i18n-prefix: hr.tax.status.
  return useCallback((status: TaxYearStatus) => tSafe(`hr.tax.status.${status}`, STATUS_FALLBACK[status]), [tSafe]);
}

export function TaxTab({ permissions }: HrContentProps): ReactNode {
  const { tSafe } = usePayLabels();
  const [list, setList] = useState<TaxYearList | null>(null);
  const [editing, setEditing] = useState<TaxYearView | "new" | null>(null);
  const [reportKey, setReportKey] = useState(0);
  const canManage = hasPermission(permissions, "hr.manage_statutory");

  const load = useCallback(() => {
    apiClient
      .get<TaxYearList>("/api/hr/tax-years")
      .then((answer) => setList(answer))
      .catch((error) => {
        setList({ items: [], currency: "", canManage: false });
        toast.error(describeApiError(error, tSafe("hr.tax.loadFailed", "The tax years could not be loaded")));
      });
  }, [tSafe]);
  useEffect(load, [load]);

  const changed = () => {
    load();
    setReportKey((key) => key + 1);
  };

  return (
    <div className="space-y-4" data-testid="hr-tax-tab">
      <TaxYearsCard list={list} canManage={canManage && Boolean(list?.canManage)} onEdit={setEditing} onChanged={changed} />
      <TaxWithheldCard key={reportKey} />
      {editing ? (
        <TaxYearDialog
          year={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            changed();
          }}
        />
      ) : null}
    </div>
  );
}

function TaxYearsCard({ list, canManage, onEdit, onChanged }: { list: TaxYearList | null; canManage: boolean; onEdit: (year: TaxYearView | "new") => void; onChanged: () => void }) {
  const { tSafe } = usePayLabels();
  const statusLabel = useTaxStatus();
  const periodText = usePeriodText();
  const { confirm } = useConfirmation();
  const { busy, download } = useFileDownload();
  const fileInput = useRef<HTMLInputElement>(null);
  const importKey = useRequestKey("tax-year-import");
  const [working, setWorking] = useState<string | null>(null);

  const act = async (id: string, run: () => Promise<unknown>, done: string) => {
    setWorking(id);
    try {
      await run();
      toast.success(done);
      onChanged();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.tax.saveFailed", "It was not saved")));
    } finally {
      setWorking(null);
    }
  };

  const setStatus = async (year: TaxYearView, status: "active" | "closed") => {
    const ok = await confirm({
      title:
        status === "active"
          ? tSafe("hr.tax.activateTitle", "Make {name} the active tax year?", { name: year.name })
          : tSafe("hr.tax.closeTitle", "Close {name}?", { name: year.name }),
      description:
        status === "active"
          ? tSafe(
              "hr.tax.activateBody",
              "Every pay run worked out from now whose period ends in it keeps income tax back by its slabs and rules. Check them against your country's law first.",
            )
          : tSafe("hr.tax.closeBody", "A closed year changes no more and keeps no tax back. Its pay runs and certificates stay."),
      confirmText: status === "active" ? tSafe("hr.tax.activate", "Make active") : tSafe("hr.tax.close", "Close"),
      cancelText: tSafe("common.cancel", "Cancel"),
    });
    if (!ok) return;
    await act(
      year.id,
      () => apiClient.post(`/api/hr/tax-years/${year.id}/status`, { status }, { headers: { "Idempotency-Key": `tax-year-status-${crypto.randomUUID()}` } }),
      status === "active" ? tSafe("hr.tax.activated", "{name} is the active tax year", { name: year.name }) : tSafe("hr.tax.closed", "{name} was closed", { name: year.name }),
    );
  };

  const remove = async (year: TaxYearView) => {
    const ok = await confirm({
      title: tSafe("hr.tax.removeTitle", "Remove {name}?", { name: year.name }),
      description: tSafe("hr.tax.removeBody", "The draft and its slabs go. Nothing was kept back by it."),
      confirmText: tSafe("hr.tax.remove", "Remove"),
      cancelText: tSafe("common.cancel", "Cancel"),
      variant: "destructive",
    });
    if (!ok) return;
    await act(year.id, () => apiClient.delete(`/api/hr/tax-years/${year.id}`), tSafe("hr.tax.removed", "{name} was removed", { name: year.name }));
  };

  const importFile = async (file: File) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await file.text());
    } catch {
      toast.error(tSafe("hr.tax.importNotJson", "This file is not a tax year file"));
      return;
    }
    setWorking("import");
    try {
      const answer = await apiClient.post<{ year: TaxYearView }>("/api/hr/tax-years/import", { file: parsed }, { headers: { "Idempotency-Key": importKey.current() } });
      importKey.settle();
      toast.success(tSafe("hr.tax.imported", "{name} was imported as a draft: read it, then make it active", { name: answer.year.name }));
      onChanged();
    } catch (error) {
      importKey.settle(error);
      toast.error(describeApiError(error, tSafe("hr.tax.importFailed", "The file could not be imported")));
    } finally {
      setWorking(null);
      importKey.reset();
    }
  };

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2">
        <div>
          <CardTitle>{tSafe("hr.tax.yearsTitle", "Tax years")}</CardTitle>
          <CardDescription>
            {tSafe(
              "hr.tax.yearsDescription",
              "Each year has its own slabs and rules. posify ships no country's tax: you set them, or import a file, and check them against the law. One year is active at a time.",
            )}
          </CardDescription>
        </div>
        {canManage ? (
          <div className="flex flex-wrap gap-2">
            <input
              ref={fileInput}
              type="file"
              accept="application/json,.json"
              className="hidden"
              data-testid="tax-import-input"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void importFile(file);
              }}
            />
            <Button type="button" size="sm" variant="outline" disabled={working === "import"} onClick={() => fileInput.current?.click()}>
              {working === "import" ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <FileUp className="mr-1.5 h-4 w-4" />}
              {tSafe("hr.tax.import", "Import a file")}
            </Button>
            <Button type="button" size="sm" onClick={() => onEdit("new")} data-testid="tax-year-new">
              <Plus className="mr-1.5 h-4 w-4" />
              {tSafe("hr.tax.newYear", "New tax year")}
            </Button>
          </div>
        ) : null}
      </CardHeader>
      <CardContent>
        {!list ? (
          <Loader2 className="text-muted-foreground h-5 w-5 animate-spin" aria-hidden />
        ) : list.items.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {tSafe("hr.tax.noYears", "No tax year yet, so no pay run keeps income tax back. Add one, or import a file.")}
          </p>
        ) : (
          <TableFrame>
            <TableHeader>
              <TableRow>
                <TableHead>{tSafe("hr.tax.year", "Tax year")}</TableHead>
                <TableHead className="hidden md:table-cell">{tSafe("hr.tax.days", "Days")}</TableHead>
                <TableHead>{tSafe("hr.tax.statusColumn", "Status")}</TableHead>
                <TableHead className="hidden text-right lg:table-cell">{tSafe("hr.tax.slabCount", "Slabs")}</TableHead>
                <TableHead className="w-[1%]">
                  <span className="sr-only">{tSafe("common.actions", "Actions")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.items.map((year) => (
                <TableRow key={year.id} data-testid={`tax-year-${year.name}`}>
                  <TableCell className="font-medium">{year.name}</TableCell>
                  <TableCell className="hidden tabular-nums md:table-cell">{periodText(year.fromDay, year.toDay)}</TableCell>
                  <TableCell>
                    <Badge variant="outline" className={STATUS_BADGE[year.status]}>
                      {statusLabel(year.status)}
                    </Badge>
                  </TableCell>
                  <TableCell className="hidden text-right tabular-nums lg:table-cell">{year.slabs.length}</TableCell>
                  <TableCell className="whitespace-nowrap">
                    <Button
                      variant="ghost"
                      size="icon"
                      disabled={busy === year.id}
                      onClick={() => void download(`/api/hr/tax-years/${year.id}/export`, year.id)}
                      aria-label={tSafe("hr.tax.export", "Export {name} to a file", { name: year.name })}
                      title={tSafe("hr.tax.export", "Export {name} to a file", { name: year.name })}
                    >
                      <FileDown className="h-4 w-4" />
                    </Button>
                    {year.can.edit ? (
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => onEdit(year)}
                        aria-label={tSafe("hr.tax.edit", "Change {name}", { name: year.name })}
                        title={tSafe("hr.tax.edit", "Change {name}", { name: year.name })}
                      >
                        <Pencil className="h-4 w-4" />
                      </Button>
                    ) : null}
                    {year.can.activate ? (
                      <Button
                        variant="ghost"
                        size="icon"
                        disabled={working === year.id}
                        onClick={() => void setStatus(year, "active")}
                        aria-label={tSafe("hr.tax.activateNamed", "Make {name} active", { name: year.name })}
                        title={tSafe("hr.tax.activateNamed", "Make {name} active", { name: year.name })}
                      >
                        <CheckCircle2 className="h-4 w-4" />
                      </Button>
                    ) : null}
                    {year.can.close ? (
                      <Button
                        variant="ghost"
                        size="icon"
                        disabled={working === year.id}
                        onClick={() => void setStatus(year, "closed")}
                        aria-label={tSafe("hr.tax.closeNamed", "Close {name}", { name: year.name })}
                        title={tSafe("hr.tax.closeNamed", "Close {name}", { name: year.name })}
                      >
                        <Lock className="h-4 w-4" />
                      </Button>
                    ) : null}
                    {year.can.remove ? (
                      <Button
                        variant="ghost"
                        size="icon"
                        disabled={working === year.id}
                        onClick={() => void remove(year)}
                        aria-label={tSafe("hr.tax.removeNamed", "Remove {name}", { name: year.name })}
                        title={tSafe("hr.tax.removeNamed", "Remove {name}", { name: year.name })}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </TableFrame>
        )}
      </CardContent>
    </Card>
  );
}

interface SlabDraft {
  upTo: number | null;
  rate: number;
}

const emptyRules = (rules?: TaxYearRules) => ({
  exemptionOn: Boolean(rules?.exemption),
  exemptionPercent: rules?.exemption?.percentOfIncome ?? 0,
  exemptionCap: rules?.exemption?.cap ?? null,
  rebateOn: Boolean(rules?.rebate),
  rebatePercent: rules?.rebate?.percentOfInvestment ?? 0,
  rebateCapPercent: rules?.rebate?.capPercentOfTaxable ?? null,
  rebateCapAmount: rules?.rebate?.capAmount ?? null,
  minimumTax: rules?.minimumTax ?? null,
  exemptTypes: rules?.exemptEmploymentTypes ?? ([] as EmploymentType[]),
});

function TaxYearDialog({ year, onClose, onSaved }: { year: TaxYearView | null; onClose: () => void; onSaved: () => void }) {
  const { tSafe } = usePayLabels();
  const saveKey = useRequestKey("tax-year");
  const [name, setName] = useState(year?.name ?? "");
  const [fromDay, setFromDay] = useState(year?.fromDay ?? "");
  const [toDay, setToDay] = useState(year?.toDay ?? "");
  const [slabs, setSlabs] = useState<SlabDraft[]>(year?.slabs.length ? year.slabs.map((slab) => ({ ...slab })) : [{ upTo: null, rate: 0 }]);
  const [rules, setRules] = useState(() => emptyRules(year?.rules));
  const [saving, setSaving] = useState(false);
  const slabIssue = Object.values(slabProblems(slabs))[0] ?? null;
  const ready = name.trim().length > 0 && Boolean(fromDay) && Boolean(toDay) && toDay >= fromDay && !slabIssue;

  const setSlab = (index: number, patch: Partial<SlabDraft>) => setSlabs((current) => current.map((slab, at) => (at === index ? { ...slab, ...patch } : slab)));
  const addSlab = () =>
    setSlabs((current) => {
      // The new slab goes before the open last one, which stays open.
      const before = current.slice(0, -1);
      const last = current.at(-1) ?? { upTo: null, rate: 0 };
      const floor = before.at(-1)?.upTo ?? 0;
      return [...before, { upTo: floor > 0 ? floor * 2 : 100_000, rate: last.rate }, { upTo: null, rate: last.rate }];
    });
  const removeSlab = (index: number) =>
    setSlabs((current) => {
      const next = current.filter((_, at) => at !== index);
      if (next.length) next[next.length - 1] = { ...next[next.length - 1]!, upTo: null };
      return next.length ? next : [{ upTo: null, rate: 0 }];
    });

  const submit = async () => {
    setSaving(true);
    const body = {
      name: name.trim(),
      fromDay,
      toDay,
      slabs: slabs.map((slab, index) => ({ upTo: index === slabs.length - 1 ? null : slab.upTo, rate: slab.rate })),
      rules: {
        exemption: rules.exemptionOn ? { percentOfIncome: rules.exemptionPercent, cap: rules.exemptionCap } : null,
        rebate: rules.rebateOn ? { percentOfInvestment: rules.rebatePercent, capPercentOfTaxable: rules.rebateCapPercent, capAmount: rules.rebateCapAmount } : null,
        minimumTax: rules.minimumTax,
        exemptEmploymentTypes: rules.exemptTypes,
      },
    };
    try {
      const headers = { "Idempotency-Key": saveKey.current() };
      if (year) await apiClient.patch(`/api/hr/tax-years/${year.id}`, body, { headers });
      else await apiClient.post("/api/hr/tax-years", body, { headers });
      saveKey.settle();
      toast.success(tSafe("hr.tax.saved", "{name} was saved", { name: body.name }));
      onSaved();
    } catch (error) {
      saveKey.settle(error);
      toast.error(describeApiError(error, tSafe("hr.tax.saveFailed", "It was not saved")));
    } finally {
      setSaving(false);
    }
  };

  const moneyField = (id: string, value: number | null, onChange: (next: number | null) => void, placeholder?: string) => (
    <NumberInput
      id={id}
      inputMode="decimal"
      className="tabular-nums"
      value={value ?? undefined}
      min={0}
      step={0.01}
      placeholder={placeholder}
      disabled={saving}
      onValueChange={(next) => onChange(next ?? null)}
    />
  );
  const percentField = (id: string, value: number | null, onChange: (next: number | null) => void, placeholder?: string) => (
    <NumberInput
      id={id}
      inputMode="decimal"
      className="tabular-nums"
      value={value ?? undefined}
      min={0}
      max={100}
      step={0.01}
      placeholder={placeholder}
      disabled={saving}
      onValueChange={(next) => onChange(next ?? null)}
    />
  );
  const noCap = tSafe("hr.tax.noCap", "No cap");

  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl" data-testid="tax-year-dialog">
        <DialogHeader>
          <DialogTitle>{year ? tSafe("hr.tax.edit", "Change {name}", { name: year.name }) : tSafe("hr.tax.newYear", "New tax year")}</DialogTitle>
          <DialogDescription>
            {year?.status === "active"
              ? tSafe("hr.tax.activeEditHint", "This year is active: pay runs worked out after you save use the new slabs and rules. Approved ones never change.")
              : tSafe("hr.tax.draftHint", "A new year is a draft: nothing is kept back by it until you make it active.")}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="space-y-1.5 sm:col-span-3">
            <Label htmlFor="tax-year-name">{tSafe("hr.tax.name", "Name")}</Label>
            <Input
              id="tax-year-name"
              value={name}
              maxLength={TAX_LIMITS.name}
              disabled={saving}
              placeholder={tSafe("hr.tax.namePlaceholder", "2026–27")}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="tax-year-from">{tSafe("hr.tax.fromDay", "First day")}</Label>
            <DateField id="tax-year-from" value={fromDay} onChange={setFromDay} disabled={saving} yearPicker />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="tax-year-to">{tSafe("hr.tax.toDay", "Last day")}</Label>
            <DateField id="tax-year-to" value={toDay} onChange={setToDay} disabled={saving} disableBefore={dayToDate(fromDay)} invalid={Boolean(toDay && fromDay && toDay < fromDay)} yearPicker />
          </div>
        </div>

        <div className="space-y-2">
          <p className="text-sm font-medium">{tSafe("hr.tax.slabsTitle", "Slabs")}</p>
          <p className="text-muted-foreground text-xs">
            {tSafe("hr.tax.slabsHint", "Taxable income up to each limit is taxed at its rate, from the limit before it; the last slab has no limit.")}
          </p>
          <div className="space-y-2">
            {slabs.map((slab, index) => {
              const last = index === slabs.length - 1;
              return (
                <div key={index} className="grid grid-cols-[1fr_7rem_auto] items-end gap-2" data-testid={`tax-slab-${index}`}>
                  <div className="space-y-1">
                    <Label htmlFor={`tax-slab-${index}-up-to`} className="text-xs">
                      {tSafe("hr.tax.upTo", "Income up to")}
                    </Label>
                    {last ? (
                      <Input id={`tax-slab-${index}-up-to`} value={tSafe("hr.tax.andAbove", "Everything above")} disabled />
                    ) : (
                      moneyField(`tax-slab-${index}-up-to`, slab.upTo, (next) => setSlab(index, { upTo: next }))
                    )}
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor={`tax-slab-${index}-rate`} className="text-xs">
                      {tSafe("hr.tax.rate", "Rate %")}
                    </Label>
                    {percentField(`tax-slab-${index}-rate`, slab.rate, (next) => setSlab(index, { rate: next ?? 0 }))}
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    disabled={saving || slabs.length === 1}
                    onClick={() => removeSlab(index)}
                    aria-label={tSafe("hr.tax.removeSlab", "Remove this slab")}
                    title={tSafe("hr.tax.removeSlab", "Remove this slab")}
                  >
                    <X className="h-4 w-4" />
                  </Button>
                </div>
              );
            })}
          </div>
          <Button type="button" size="sm" variant="outline" disabled={saving || slabs.length >= TAX_LIMITS.slabs} onClick={addSlab}>
            <Plus className="mr-1.5 h-4 w-4" />
            {tSafe("hr.tax.addSlab", "Add a slab")}
          </Button>
          {slabIssue ? <p className="text-destructive text-xs">{tSafe("hr.tax.slabsInvalid", "Each limit goes higher than the one before, and the last slab has none.")}</p> : null}
        </div>

        <div className="space-y-3">
          <p className="text-sm font-medium">{tSafe("hr.tax.rulesTitle", "Rules")}</p>
          <label htmlFor="tax-exemption-on" className="flex items-start gap-2 text-sm">
            <Checkbox id="tax-exemption-on" checked={rules.exemptionOn} disabled={saving} onCheckedChange={(on) => setRules((current) => ({ ...current, exemptionOn: on === true }))} />
            <span>
              {tSafe("hr.tax.exemption", "Exempt part of the income")}
              <span className="text-muted-foreground block text-xs">{tSafe("hr.tax.exemptionHint", "A percent of the year's income is not taxed, up to a cap.")}</span>
            </span>
          </label>
          {rules.exemptionOn ? (
            <div className="grid gap-3 ps-6 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="tax-exemption-percent" className="text-xs">
                  {tSafe("hr.tax.percentOfIncome", "% of income")}
                </Label>
                {percentField("tax-exemption-percent", rules.exemptionPercent, (next) => setRules((current) => ({ ...current, exemptionPercent: next ?? 0 })))}
              </div>
              <div className="space-y-1">
                <Label htmlFor="tax-exemption-cap" className="text-xs">
                  {tSafe("hr.tax.cap", "At most")}
                </Label>
                {moneyField("tax-exemption-cap", rules.exemptionCap, (next) => setRules((current) => ({ ...current, exemptionCap: next })), noCap)}
              </div>
            </div>
          ) : null}
          <label htmlFor="tax-rebate-on" className="flex items-start gap-2 text-sm">
            <Checkbox id="tax-rebate-on" checked={rules.rebateOn} disabled={saving} onCheckedChange={(on) => setRules((current) => ({ ...current, rebateOn: on === true }))} />
            <span>
              {tSafe("hr.tax.rebate", "Rebate on investments")}
              <span className="text-muted-foreground block text-xs">
                {tSafe("hr.tax.rebateHint", "A percent of what the employee declares as invested comes off the tax, up to a percent of the taxable income and an amount.")}
              </span>
            </span>
          </label>
          {rules.rebateOn ? (
            <div className="grid gap-3 ps-6 sm:grid-cols-3">
              <div className="space-y-1">
                <Label htmlFor="tax-rebate-percent" className="text-xs">
                  {tSafe("hr.tax.percentOfInvestment", "% of the investment")}
                </Label>
                {percentField("tax-rebate-percent", rules.rebatePercent, (next) => setRules((current) => ({ ...current, rebatePercent: next ?? 0 })))}
              </div>
              <div className="space-y-1">
                <Label htmlFor="tax-rebate-cap-percent" className="text-xs">
                  {tSafe("hr.tax.capPercentOfTaxable", "At most % of taxable income")}
                </Label>
                {percentField("tax-rebate-cap-percent", rules.rebateCapPercent, (next) => setRules((current) => ({ ...current, rebateCapPercent: next })), noCap)}
              </div>
              <div className="space-y-1">
                <Label htmlFor="tax-rebate-cap-amount" className="text-xs">
                  {tSafe("hr.tax.cap", "At most")}
                </Label>
                {moneyField("tax-rebate-cap-amount", rules.rebateCapAmount, (next) => setRules((current) => ({ ...current, rebateCapAmount: next })), noCap)}
              </div>
            </div>
          ) : null}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="tax-minimum" className="text-xs">
                {tSafe("hr.tax.minimumTax", "Minimum tax")}
              </Label>
              {moneyField("tax-minimum", rules.minimumTax, (next) => setRules((current) => ({ ...current, minimumTax: next })), tSafe("hr.tax.none", "None"))}
              <p className="text-muted-foreground text-xs">{tSafe("hr.tax.minimumTaxHint", "Once the slabs give any tax, the year's tax is at least this.")}</p>
            </div>
            <div className="space-y-1">
              <p className="text-xs font-medium">{tSafe("hr.tax.exemptTypes", "Not taxed by the payroll")}</p>
              {EMPLOYMENT_TYPES.map((type) => (
                <label key={type} htmlFor={`tax-exempt-${type}`} className="flex items-center gap-2 text-sm">
                  <Checkbox
                    id={`tax-exempt-${type}`}
                    checked={rules.exemptTypes.includes(type)}
                    disabled={saving}
                    onCheckedChange={(on) =>
                      setRules((current) => ({ ...current, exemptTypes: on === true ? [...current.exemptTypes, type] : current.exemptTypes.filter((entry) => entry !== type) }))
                    }
                  />
                  {employmentTypeLabel(tSafe, type)}
                </label>
              ))}
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button type="button" onClick={() => void submit()} disabled={saving || !ready} data-testid="tax-year-save">
            {saving ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
            {tSafe("hr.tax.save", "Save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** "Jul 2026" in the reader's language. */
function useMonthText() {
  const locale = useLocale();
  return useCallback(
    (month: string) => {
      try {
        return new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${month}-01T00:00:00Z`));
      } catch {
        return month;
      }
    },
    [locale],
  );
}

function TaxWithheldCard() {
  const { tSafe } = usePayLabels();
  const money = useMoney();
  const monthText = useMonthText();
  const locale = useLocale();
  const statusLabel = useTaxStatus();
  const { busy, download } = useFileDownload();
  const [yearId, setYearId] = useState<string | null>(null);
  const [report, setReport] = useState<TaxWithheldReport | null>(null);

  useEffect(() => {
    let live = true;
    apiClient
      .get<{ report: TaxWithheldReport }>(`/api/hr/tax-years/withheld${yearId ? `?yearId=${yearId}` : ""}`)
      .then((answer) => live && setReport(answer.report))
      .catch((error) => {
        if (!live) return;
        toast.error(describeApiError(error, tSafe("hr.tax.withheldFailed", "The tax kept back could not be loaded")));
      });
    return () => {
      live = false;
    };
  }, [yearId, tSafe]);

  if (!report) return null;
  if (!report.year) return null;
  const certificateOk = report.year.status !== "draft";

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2">
        <div>
          <CardTitle>{tSafe("hr.tax.withheldTitle", "Income tax kept back")}</CardTitle>
          <CardDescription>
            {tSafe("hr.tax.withheldDescription", "By person and month, from the approved pay runs of the year. Pay it on with Pay runs → Pay out deductions, from Income tax withheld.")}
          </CardDescription>
        </div>
        <Select value={report.year.id} onValueChange={setYearId}>
          <SelectTrigger className="w-56" aria-label={tSafe("hr.tax.year", "Tax year")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {report.years.map((year) => (
              <SelectItem key={year.id} value={year.id}>
                {year.name} · {statusLabel(year.status)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </CardHeader>
      <CardContent>
        {report.rows.length === 0 ? (
          <p className="text-muted-foreground text-sm">{tSafe("hr.tax.nothingWithheld", "No approved pay run kept income tax back in this year yet.")}</p>
        ) : (
          <TableFrame>
            <TableHeader>
              <TableRow>
                <TableHead>{tSafe("hr.tax.employee", "Employee")}</TableHead>
                {report.months.map((month) => (
                  <TableHead key={month} className="text-right whitespace-nowrap">
                    {monthText(month)}
                  </TableHead>
                ))}
                <TableHead className="text-right">{tSafe("hr.tax.total", "Total")}</TableHead>
                <TableHead className="w-[1%]">
                  <span className="sr-only">{tSafe("hr.tax.certificateColumn", "Certificate")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {report.rows.map((row) => (
                <TableRow key={row.employeeId}>
                  <TableCell className="whitespace-nowrap">
                    <span className="font-medium">{row.name}</span>
                    <span className="text-muted-foreground block text-xs">{row.code}</span>
                  </TableCell>
                  {report.months.map((month) => (
                    <TableCell key={month} className="text-right tabular-nums">
                      {money(row.byMonth[month] ?? 0, { blankZero: true })}
                    </TableCell>
                  ))}
                  <TableCell className="text-right font-medium tabular-nums">{money(row.total)}</TableCell>
                  <TableCell>
                    {certificateOk ? (
                      <Button
                        variant="ghost"
                        size="icon"
                        disabled={busy === row.employeeId}
                        onClick={() => void download(`/api/hr/employees/${row.employeeId}/tax/certificate`, row.employeeId, { yearId: report.year!.id, locale })}
                        aria-label={tSafe("hr.tax.certificateFor", "Tax certificate of {name}", { name: row.name })}
                        title={tSafe("hr.tax.certificateFor", "Tax certificate of {name}", { name: row.name })}
                      >
                        {busy === row.employeeId ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
              <TableRow className="font-medium">
                <TableCell>{tSafe("hr.tax.total", "Total")}</TableCell>
                {report.months.map((month) => (
                  <TableCell key={month} className="text-right tabular-nums">
                    {money(report.totals.byMonth[month] ?? 0, { blankZero: true })}
                  </TableCell>
                ))}
                <TableCell className="text-right tabular-nums">{money(report.totals.total)}</TableCell>
                <TableCell />
              </TableRow>
            </TableBody>
          </TableFrame>
        )}
      </CardContent>
    </Card>
  );
}
