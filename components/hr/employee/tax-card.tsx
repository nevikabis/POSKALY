"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useLocale } from "next-intl";
import { Download } from "@/components/icons/i/download";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Pencil } from "@/components/icons/i/pencil";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import { TableFrame } from "@/components/common/table-frame";
import { StatStrip, StatStripCell, StatStripSkeleton } from "@/components/common/stat-strip";
import { useMoney } from "@/components/accounting/accounting-ui";
import type { EmployeeTabProps } from "@/components/hr/hr-tab-props";
import { useFileDownload, usePeriodText } from "@/components/hr/payroll/pay-run-ui";
import { usePayLabels } from "@/components/hr/payroll/pay-ui";
import { useTaxStatus } from "@/components/hr/payroll/tax-tab";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { useRequestKey } from "@/hooks/use-request-key";
import { apiClient, describeApiError } from "@/lib/api/client";
import { TAX_DECLARATION_KINDS, type TaxDeclarationKind } from "@/lib/hr/hr-values";
import type { EmployeeTaxView, TaxDeclarationView } from "@/lib/hr/tax";
import { TAX_LIMITS } from "@/lib/hr/tax-rules";

/**
 * On the Pay tab (docs/HRM2_PLAN.md §4.7): the employee's tax year — the
 * taxable pay and the tax kept back so far, the year's tax as it stands and
 * what is still to be kept, what they declared (an investment for the
 * rebate, other income, an exemption), and their certificate. Shown while
 * Settings → HR → Income tax is on; declarations change with
 * `hr.manage_statutory`.
 */

const KIND_FALLBACK: Record<TaxDeclarationKind, string> = { investment: "Investment", other_income: "Other income", exemption: "Exemption" };
const KIND_HINT: Record<TaxDeclarationKind, string> = {
  investment: "Counts towards the rebate.",
  other_income: "Added to the year's income.",
  exemption: "Taken off the year's income.",
};

function useKindLabel() {
  const { tSafe } = usePayLabels();
  // i18n-prefix: hr.tax.declarationKinds.
  return useCallback((kind: TaxDeclarationKind) => tSafe(`hr.tax.declarationKinds.${kind}`, KIND_FALLBACK[kind]), [tSafe]);
}

export function EmployeeTaxCard({ employeeId }: EmployeeTabProps): ReactNode {
  const { tSafe } = usePayLabels();
  const money = useMoney();
  const locale = useLocale();
  const kindLabel = useKindLabel();
  const statusLabel = useTaxStatus();
  const periodText = usePeriodText();
  const { confirm } = useConfirmation();
  const { busy, download } = useFileDownload();
  const [yearId, setYearId] = useState<string | null>(null);
  const [tax, setTax] = useState<EmployeeTaxView | null>(null);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState<TaxDeclarationView | "new" | null>(null);

  useEffect(() => {
    let live = true;
    apiClient
      .get<{ tax: EmployeeTaxView }>(`/api/hr/employees/${employeeId}/tax${yearId ? `?yearId=${yearId}` : ""}`)
      .then((answer) => live && setTax(answer.tax))
      .catch((error) => {
        if (!live) return;
        setFailed(true);
        toast.error(describeApiError(error, tSafe("hr.tax.employeeLoadFailed", "The income tax could not be loaded")));
      });
    return () => {
      live = false;
    };
  }, [employeeId, yearId, tSafe]);

  const remove = async (declaration: TaxDeclarationView) => {
    const ok = await confirm({
      title: tSafe("hr.tax.removeDeclarationTitle", "Remove {name}?", { name: declaration.name }),
      description: tSafe("hr.tax.removeDeclarationBody", "The next pay run worked out counts the year's tax without it."),
      confirmText: tSafe("hr.tax.remove", "Remove"),
      cancelText: tSafe("common.cancel", "Cancel"),
      variant: "destructive",
    });
    if (!ok) return;
    try {
      const answer = await apiClient.delete<{ tax: EmployeeTaxView }>(`/api/hr/employees/${employeeId}/tax/declarations/${declaration.id}`);
      setTax(answer.tax);
      toast.success(tSafe("hr.tax.declarationRemoved", "{name} was removed", { name: declaration.name }));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.tax.saveFailed", "It was not saved")));
    }
  };

  if (failed) return null;
  if (!tax) return <StatStripSkeleton items={4} />;

  const year = tax.year;
  return (
    <Card data-testid="hr-employee-tax-card">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2">
        <div>
          <CardTitle>{tSafe("hr.tax.cardTitle", "Income tax")}</CardTitle>
          <CardDescription>
            {tSafe("hr.tax.cardDescription", "Kept back by each pay run, from the year's slabs and rules and what {name} declared.", { name: tax.employee.name })}
          </CardDescription>
        </div>
        {year ? (
          <div className="flex flex-wrap gap-2">
            {tax.years.length > 1 ? (
              <Select value={year.id} onValueChange={setYearId}>
                <SelectTrigger className="w-48" aria-label={tSafe("hr.tax.year", "Tax year")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {tax.years.map((entry) => (
                    <SelectItem key={entry.id} value={entry.id}>
                      {entry.name} · {statusLabel(entry.status)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}
            {year.status !== "draft" ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy === "certificate"}
                onClick={() => void download(`/api/hr/employees/${employeeId}/tax/certificate`, "certificate", { yearId: year.id, locale })}
                data-testid="tax-certificate"
              >
                {busy === "certificate" ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Download className="mr-1.5 h-4 w-4" />}
                {tSafe("hr.tax.certificateButton", "Certificate")}
              </Button>
            ) : null}
          </div>
        ) : null}
      </CardHeader>
      <CardContent className="space-y-4">
        {!year ? (
          <p className="text-muted-foreground text-sm">{tSafe("hr.tax.noYearYet", "No tax year is set up yet: HR → Payroll → Tax.")}</p>
        ) : (
          <>
            <StatStrip>
              <StatStripCell label={tSafe("hr.tax.taxableSoFar", "Taxable pay so far")} value={money(tax.soFar.taxable)} hint={`${year.name} · ${statusLabel(year.status)}`} />
              <StatStripCell label={tSafe("hr.tax.keptSoFar", "Tax kept so far")} value={money(tax.soFar.withheld)} strong />
              <StatStripCell
                label={tSafe("hr.tax.yearTax", "The year's tax, as it stands")}
                value={tax.estimate ? money(tax.estimate.annual.tax) : "—"}
                hint={tax.estimate?.annual.minimumApplied ? tSafe("hr.tax.minimumApplied", "The minimum tax") : undefined}
              />
              <StatStripCell
                label={tSafe("hr.tax.stillToKeep", "Still to keep")}
                value={tax.estimate ? money(tax.estimate.toKeep) : "—"}
                hint={tax.estimate ? tSafe("hr.tax.overRuns", "{count, plural, one {Over # pay run} other {Over # pay runs}}", { count: tax.estimate.periodsLeft }) : undefined}
              />
            </StatStrip>

            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium">{tSafe("hr.tax.declarationsTitle", "Declared")}</p>
                {tax.can.edit ? (
                  <Button type="button" size="sm" variant="outline" onClick={() => setEditing("new")} data-testid="tax-declaration-add">
                    <Plus className="mr-1.5 h-4 w-4" />
                    {tSafe("hr.tax.addDeclaration", "Add")}
                  </Button>
                ) : null}
              </div>
              {tax.declarations.length === 0 ? (
                <p className="text-muted-foreground text-sm">{tSafe("hr.tax.noDeclarations", "Nothing declared for this year.")}</p>
              ) : (
                <TableFrame>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{tSafe("hr.tax.declarationName", "What")}</TableHead>
                      <TableHead>{tSafe("hr.tax.declarationKind", "Kind")}</TableHead>
                      <TableHead className="text-right">{tSafe("hr.tax.amount", "Amount")}</TableHead>
                      <TableHead className="w-[1%]">
                        <span className="sr-only">{tSafe("common.actions", "Actions")}</span>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {tax.declarations.map((declaration) => (
                      <TableRow key={declaration.id}>
                        <TableCell className="whitespace-normal">{declaration.name}</TableCell>
                        <TableCell>{kindLabel(declaration.kind)}</TableCell>
                        <TableCell className="text-right tabular-nums">{money(declaration.amount)}</TableCell>
                        <TableCell className="whitespace-nowrap">
                          {tax.can.edit ? (
                            <>
                              <Button
                                variant="ghost"
                                size="icon"
                                onClick={() => setEditing(declaration)}
                                aria-label={tSafe("hr.tax.edit", "Change {name}", { name: declaration.name })}
                                title={tSafe("hr.tax.edit", "Change {name}", { name: declaration.name })}
                              >
                                <Pencil className="h-4 w-4" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                onClick={() => void remove(declaration)}
                                aria-label={tSafe("hr.tax.removeNamed", "Remove {name}", { name: declaration.name })}
                                title={tSafe("hr.tax.removeNamed", "Remove {name}", { name: declaration.name })}
                              >
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </>
                          ) : null}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </TableFrame>
              )}
            </div>

            {tax.runs.length ? (
              <div className="space-y-2">
                <p className="text-sm font-medium">{tSafe("hr.tax.runsTitle", "Kept by pay run")}</p>
                <TableFrame>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{tSafe("hr.tax.certificate.run", "Pay run")}</TableHead>
                      <TableHead className="hidden md:table-cell">{tSafe("hr.tax.certificate.period", "Period")}</TableHead>
                      <TableHead className="text-right">{tSafe("hr.tax.certificate.taxable", "Taxable pay")}</TableHead>
                      <TableHead className="text-right">{tSafe("hr.tax.certificate.withheld", "Income tax kept back")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {tax.runs.map((run) => (
                      <TableRow key={run.runId}>
                        <TableCell className="whitespace-nowrap">
                          {run.number}
                          {run.kind === "bonus" ? <span className="text-muted-foreground ms-1.5 text-xs">{tSafe("hr.tax.certificate.bonus", "Bonus")}</span> : null}
                        </TableCell>
                        <TableCell className="hidden tabular-nums md:table-cell">{periodText(run.periodStart, run.periodEnd)}</TableCell>
                        <TableCell className="text-right tabular-nums">{money(run.taxable)}</TableCell>
                        <TableCell className="text-right tabular-nums">{money(run.withheld)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </TableFrame>
              </div>
            ) : null}
          </>
        )}
      </CardContent>
      {editing && year ? (
        <DeclarationDialog
          employeeId={employeeId}
          taxYearId={year.id}
          declaration={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(next) => {
            setTax(next);
            setEditing(null);
          }}
        />
      ) : null}
    </Card>
  );
}

function DeclarationDialog({
  employeeId,
  taxYearId,
  declaration,
  onClose,
  onSaved,
}: {
  employeeId: string;
  taxYearId: string;
  declaration: TaxDeclarationView | null;
  onClose: () => void;
  onSaved: (tax: EmployeeTaxView) => void;
}) {
  const { tSafe } = usePayLabels();
  const kindLabel = useKindLabel();
  const saveKey = useRequestKey("tax-declaration");
  const [kind, setKind] = useState<TaxDeclarationKind>(declaration?.kind ?? "investment");
  const [name, setName] = useState(declaration?.name ?? "");
  const [amount, setAmount] = useState<number>(declaration?.amount ?? 0);
  const [saving, setSaving] = useState(false);
  const ready = name.trim().length > 0 && amount >= 0;

  const submit = async () => {
    setSaving(true);
    try {
      const headers = { "Idempotency-Key": saveKey.current() };
      const answer = declaration
        ? await apiClient.patch<{ tax: EmployeeTaxView }>(`/api/hr/employees/${employeeId}/tax/declarations/${declaration.id}`, { kind, name: name.trim(), amount }, { headers })
        : await apiClient.post<{ tax: EmployeeTaxView }>(`/api/hr/employees/${employeeId}/tax/declarations`, { taxYearId, kind, name: name.trim(), amount }, { headers });
      saveKey.settle();
      toast.success(tSafe("hr.tax.declarationSaved", "{name} was saved", { name: name.trim() }));
      onSaved(answer.tax);
    } catch (error) {
      saveKey.settle(error);
      toast.error(describeApiError(error, tSafe("hr.tax.saveFailed", "It was not saved")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{declaration ? tSafe("hr.tax.edit", "Change {name}", { name: declaration.name }) : tSafe("hr.tax.newDeclaration", "Declare for the tax year")}</DialogTitle>
          <DialogDescription>{tSafe("hr.tax.declarationHint", "Counted from the next pay run worked out. Keep the papers that prove it in the Documents tab.")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="tax-declaration-kind">{tSafe("hr.tax.declarationKind", "Kind")}</Label>
            <Select value={kind} onValueChange={(next) => setKind(next as TaxDeclarationKind)} disabled={saving}>
              <SelectTrigger id="tax-declaration-kind">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TAX_DECLARATION_KINDS.map((entry) => (
                  <SelectItem key={entry} value={entry}>
                    {kindLabel(entry)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {/* i18n-prefix: hr.tax.declarationKindHints. */}
            <p className="text-muted-foreground text-xs">{tSafe(`hr.tax.declarationKindHints.${kind}`, KIND_HINT[kind])}</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="tax-declaration-name" required>{tSafe("hr.tax.declarationName", "What")}</Label>
            <Input
              id="tax-declaration-name"
              value={name}
              maxLength={TAX_LIMITS.declarationName}
              disabled={saving}
              placeholder={tSafe("hr.tax.declarationPlaceholder", "Life insurance premium, savings certificate…")}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="tax-declaration-amount">{tSafe("hr.tax.amount", "Amount")}</Label>
            <NumberInput id="tax-declaration-amount" inputMode="decimal" value={amount} min={0} step={0.01} whenEmpty={0} disabled={saving} onValueChange={(next) => setAmount(next ?? 0)} />
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button type="button" onClick={() => void submit()} disabled={saving || !ready} data-testid="tax-declaration-save">
            {saving ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
            {tSafe("hr.tax.save", "Save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
