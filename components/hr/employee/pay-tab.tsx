"use client";

import { useCallback, useEffect, useState } from "react";
import { Banknote } from "@/components/icons/i/banknote";
import { CalendarClock } from "@/components/icons/i/calendar-clock";
import { LayoutTemplate } from "@/components/icons/i/layout-template";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Lock } from "@/components/icons/i/lock";
import { Pencil } from "@/components/icons/i/pencil";
import { Plus } from "@/components/icons/i/plus";
import { Settings2 } from "@/components/icons/i/settings-2";
import { Trash2 } from "@/components/icons/i/trash-2";
import { TableFrame } from "@/components/common/table-frame";
import { StatStrip, StatStripCell, StatStripSkeleton } from "@/components/common/stat-strip";
import { Fact, useMoney } from "@/components/accounting/accounting-ui";
import type { EmployeeTabProps } from "@/components/hr/hr-tab-props";
import { EmployeeGratuityCard } from "@/components/hr/employee/gratuity-card";
import { DetailsDialog, ItemDialog, RateDialog, TemplateApplyDialog } from "@/components/hr/employee/pay-dialogs";
import { EmployeePayChangeCard } from "@/components/hr/employee/pay-change-card";
import { EmployeePfCard } from "@/components/hr/employee/pf-card";
import { EmployeeTaxCard } from "@/components/hr/employee/tax-card";
import { ProposePayChangeDialog } from "@/components/hr/payroll/pay-change-ui";
import { PayTemplatesDialog } from "@/components/hr/payroll/pay-templates-dialog";
import { itemValueText, MUTED_BADGE, OPEN_BADGE, usePayLabels } from "@/components/hr/payroll/pay-ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { PayAccountOptions } from "@/lib/hr/pay-accounts";
import type { EmployeePayView, PayItemView } from "@/lib/hr/pay-rates";
import { itemActiveOn } from "@/lib/hr/pay-rules";
import type { PayTemplateView } from "@/lib/hr/pay-templates";
import { cn } from "@/lib/utils";

/**
 * An employee's pay (docs/HRM_PLAN.md P23, hr.view_pay): their rate from a
 * day on and its history, their recurring pay lines, the bank account and tax
 * ID pay is sent with, and a pay template to fill them in from. Nothing a pay
 * run already approved paid is changed (P16): a new rate or line starts after
 * it, and a line already paid is ended instead.
 */
export function EmployeePayTab({ employeeId, permissions, features = [] }: EmployeeTabProps) {
  const { tSafe, payType, payPer, section: sectionLabel, calc: calcLabel, account } = usePayLabels();
  const money = useMoney();
  const [pay, setPay] = useState<EmployeePayView | null>(null);
  const [accounts, setAccounts] = useState<PayAccountOptions | null>(null);
  const [templates, setTemplates] = useState<PayTemplateView[]>([]);
  const [failed, setFailed] = useState(false);
  const [rateOpen, setRateOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<PayItemView | "new" | null>(null);
  const [removingItem, setRemovingItem] = useState<PayItemView | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [applyOpen, setApplyOpen] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [proposeOpen, setProposeOpen] = useState(false);
  const [reload, setReload] = useState(0);

  const loadTemplates = useCallback(() => {
    apiClient
      .get<{ templates: PayTemplateView[] }>("/api/hr/pay-templates")
      .then((answer) => setTemplates(answer.templates))
      .catch(() => setTemplates([]));
  }, []);

  useEffect(() => {
    let live = true;
    apiClient
      .get<{ pay: EmployeePayView }>(`/api/hr/employees/${employeeId}/pay`)
      .then((answer) => live && setPay(answer.pay))
      .catch((error) => {
        if (!live) return;
        setFailed(true);
        toast.error(describeApiError(error, tSafe("hr.pay.loadFailed", "The pay could not be loaded")));
      });
    apiClient
      .get<{ accounts: PayAccountOptions }>("/api/hr/pay-templates/options")
      .then((answer) => live && setAccounts(answer.accounts))
      .catch(() => undefined);
    loadTemplates();
    return () => {
      live = false;
    };
  }, [employeeId, loadTemplates, reload, tSafe]);

  const removeItem = async () => {
    if (!removingItem) return;
    try {
      const answer = await apiClient.delete<{ pay: EmployeePayView }>(`/api/hr/employees/${employeeId}/pay/items/${removingItem.id}`);
      setPay(answer.pay);
      toast.success(tSafe("hr.pay.itemRemoved", "{name} was removed", { name: removingItem.name }));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.pay.saveFailed", "It was not saved")));
    } finally {
      setRemovingItem(null);
    }
  };

  if (failed) return <p className="text-muted-foreground text-sm">{tSafe("hr.pay.loadFailed", "The pay could not be loaded")}</p>;
  if (!pay) return <StatStripSkeleton items={4} />;

  const canEdit = pay.can.edit;
  const current = pay.current;
  // HRM2 §4.11: while pay changes are on, a rate replacing one is proposed; whoever approves pay changes sets it at once.
  const payChangesOn = features.includes("payChanges");
  const setsAtOnce = payChangesOn && hasPermission(permissions, "hr.approve_pay_change");
  const proposesRate = payChangesOn && pay.rates.length > 0 && !setsAtOnce && hasPermission(permissions, "hr.propose_pay_change");
  const canChangeRate = canEdit || setsAtOnce;
  const activeItems = pay.items.filter((item) => itemActiveOn(item, pay.today));
  const sum = (section: PayItemView["section"]) => activeItems.filter((item) => item.section === section && item.calc === "fixed").reduce((total, item) => total + item.value, 0);
  const detailValue = (value: string | null) => value || "—";

  return (
    <div className="space-y-4" data-testid="hr-pay-tab">
      <StatStrip>
        <StatStripCell
          label={tSafe("hr.pay.currentRate", "Rate now")}
          value={current ? `${money(current.amount)} ${payPer(current.payType)}` : tSafe("hr.pay.noRate", "No rate")}
          hint={current ? tSafe("hr.pay.since", "Since {day}", { day: current.effectiveFrom }) : tSafe("hr.pay.noRateHint", "Not in any pay run until a rate is set")}
          strong
        />
        <StatStripCell label={tSafe("hr.pay.allowancesNow", "Fixed allowances now")} value={money(sum("earning"))} />
        <StatStripCell label={tSafe("hr.pay.deductionsNow", "Fixed deductions now")} value={money(sum("deduction"))} />
        <StatStripCell
          label={tSafe("hr.pay.lockedThrough", "Paid through")}
          value={pay.lockedThrough ?? "—"}
          hint={pay.lockedThrough ? tSafe("hr.pay.lockedHint", "Nothing on or before it changes") : tSafe("hr.pay.notPaidYet", "No pay run approved yet")}
        />
      </StatStrip>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle>{tSafe("hr.pay.rateTitle", "Pay rate")}</CardTitle>
            <CardDescription>
              {tSafe("hr.pay.rateDescription", "Each rate holds from its day until the next one. Old rates stay, so a past pay run worked out again pays the same.")}
            </CardDescription>
          </div>
          {canChangeRate ? (
            <div className="flex flex-wrap gap-2">
              {canEdit ? (
                <>
              <Button type="button" size="sm" variant="outline" onClick={() => setApplyOpen(true)} disabled={templates.filter((template) => template.isActive).length === 0}>
                <LayoutTemplate className="mr-1.5 h-4 w-4" />
                {tSafe("hr.pay.applyTemplate", "Fill from a template")}
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={() => setTemplatesOpen(true)}>
                <Settings2 className="mr-1.5 h-4 w-4" />
                {tSafe("hr.pay.templates", "Templates")}
              </Button>
                </>
              ) : null}
              <Button type="button" size="sm" onClick={() => (proposesRate ? setProposeOpen(true) : setRateOpen(true))} data-testid="pay-set-rate">
                <CalendarClock className="mr-1.5 h-4 w-4" />
                {tSafe("hr.pay.setRate", "Change rate")}
              </Button>
            </div>
          ) : null}
        </CardHeader>
        <CardContent>
          {pay.rates.length === 0 ? (
            <p className="text-muted-foreground text-sm">{tSafe("hr.pay.noRates", "No rate yet. Without one, {name} is in no pay run.", { name: pay.employee.name })}</p>
          ) : (
            <TableFrame>
              <TableHeader>
                <TableRow>
                  <TableHead>{tSafe("hr.pay.from", "From")}</TableHead>
                  <TableHead>{tSafe("hr.pay.payType", "Paid")}</TableHead>
                  <TableHead className="text-right">{tSafe("hr.pay.amount", "Rate")}</TableHead>
                  <TableHead className="hidden text-right md:table-cell">{tSafe("hr.pay.overtimeRate", "One hour of overtime")}</TableHead>
                  <TableHead className="hidden lg:table-cell">{tSafe("hr.pay.setBy", "Set by")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pay.rates.map((rate) => (
                  <TableRow key={rate.id} className={cn(current?.id === rate.id && "bg-primary/5")}>
                    <TableCell className="tabular-nums">
                      {rate.effectiveFrom}
                      {rate.locked ? <Lock className="text-muted-foreground ml-1.5 inline h-3 w-3" aria-label={tSafe("hr.pay.lockedRow", "Paid: never changed")} /> : null}
                      {current?.id === rate.id ? (
                        <Badge variant="outline" className={cn("ml-1.5", OPEN_BADGE)}>
                          {tSafe("hr.pay.now", "Now")}
                        </Badge>
                      ) : null}
                      {rate.note ? <p className="text-muted-foreground text-xs">{rate.note}</p> : null}
                    </TableCell>
                    <TableCell>{payType(rate.payType)}</TableCell>
                    <TableCell className="text-right tabular-nums">{money(rate.amount)}</TableCell>
                    <TableCell className="hidden text-right tabular-nums md:table-cell">
                      {rate.overtimeHourlyRate === null ? tSafe("hr.pay.overtimeFromRate", "From the rate") : money(rate.overtimeHourlyRate)}
                    </TableCell>
                    <TableCell className="text-muted-foreground hidden text-xs lg:table-cell">{rate.setBy ?? "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </TableFrame>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle>{tSafe("hr.pay.itemsTitle", "Allowances, deductions and contributions")}</CardTitle>
            <CardDescription>
              {tSafe(
                "hr.pay.itemsDescription",
                "Lines every pay run adds while they hold: a fixed amount, or a percent of basic or gross pay. Taxes and pensions are lines you set; posify works out no country's tax.",
              )}
            </CardDescription>
          </div>
          {canEdit ? (
            <Button type="button" size="sm" onClick={() => setEditingItem("new")} data-testid="pay-add-item">
              <Plus className="mr-1.5 h-4 w-4" />
              {tSafe("hr.pay.addItem", "Add a line")}
            </Button>
          ) : null}
        </CardHeader>
        <CardContent>
          {pay.items.length === 0 ? (
            <p className="text-muted-foreground text-sm">{tSafe("hr.pay.noItems", "No lines: pay is the rate alone.")}</p>
          ) : (
            <TableFrame>
              <TableHeader>
                <TableRow>
                  <TableHead>{tSafe("hr.pay.itemName", "Line")}</TableHead>
                  <TableHead className="text-right">{tSafe("hr.pay.itemValue", "Amount")}</TableHead>
                  <TableHead className="hidden md:table-cell">{tSafe("hr.pay.period", "Holds")}</TableHead>
                  <TableHead className="hidden lg:table-cell">{tSafe("hr.pay.account", "Account")}</TableHead>
                  <TableHead className="w-[1%]">
                    <span className="sr-only">{tSafe("common.actions", "Actions")}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pay.items.map((item) => {
                  const active = itemActiveOn(item, pay.today);
                  return (
                    <TableRow key={item.id} data-testid={`pay-item-${item.name}`}>
                      <TableCell className="whitespace-normal">
                        <span className={cn("font-medium", !active && "text-muted-foreground")}>{item.name}</span>
                        <span className="text-muted-foreground flex flex-wrap items-center gap-1.5 text-xs">
                          <Badge variant="outline" className={active ? OPEN_BADGE : MUTED_BADGE}>
                            {sectionLabel(item.section)}
                          </Badge>
                          {item.prorate ? <span>{tSafe("hr.pay.prorated", "by the days worked")}</span> : null}
                          {features.includes("tax") && item.section === "earning" && !item.taxable ? <span>{tSafe("hr.tax.notTaxable", "not taxable")}</span> : null}
                          {item.locked ? <Lock className="h-3 w-3" aria-label={tSafe("hr.pay.lockedRow", "Paid: never changed")} /> : null}
                        </span>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{itemValueText(item, money, calcLabel)}</TableCell>
                      <TableCell className="hidden tabular-nums md:table-cell">
                        {item.effectiveTo ? `${item.effectiveFrom} – ${item.effectiveTo}` : tSafe("hr.pay.fromOn", "From {day}", { day: item.effectiveFrom })}
                      </TableCell>
                      <TableCell className="text-muted-foreground hidden text-xs lg:table-cell">
                        {item.account ? account(item.account) : tSafe("hr.pay.defaultAccount", "The default")}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        {canEdit ? (
                          <>
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() => setEditingItem(item)}
                              aria-label={tSafe("hr.pay.editItem", "Change {name}", { name: item.name })}
                              title={tSafe("hr.pay.editItem", "Change {name}", { name: item.name })}
                            >
                              <Pencil className="h-4 w-4" />
                            </Button>
                            {item.locked ? null : (
                              <Button
                                variant="ghost"
                                size="icon"
                                onClick={() => setRemovingItem(item)}
                                aria-label={tSafe("hr.pay.removeItem", "Remove {name}", { name: item.name })}
                                title={tSafe("hr.pay.removeItem", "Remove {name}", { name: item.name })}
                              >
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            )}
                          </>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </TableFrame>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle>{tSafe("hr.pay.detailsTitle", "Bank and tax")}</CardTitle>
            <CardDescription>{tSafe("hr.pay.detailsDescription", "Where pay is sent, for the bank file. The activity log keeps only the last four digits.")}</CardDescription>
          </div>
          {canEdit ? (
            <Button type="button" size="sm" variant="outline" onClick={() => setDetailsOpen(true)} data-testid="pay-edit-details">
              <Banknote className="mr-1.5 h-4 w-4" />
              {tSafe("hr.pay.editDetails", "Change")}
            </Button>
          ) : null}
        </CardHeader>
        <CardContent className="grid gap-3 text-sm sm:grid-cols-3">
          <Fact label={tSafe("hr.pay.bankAccountName", "Account name")} value={detailValue(pay.details.bankAccountName)} />
          <Fact label={tSafe("hr.pay.bankName", "Bank")} value={detailValue(pay.details.bankName)} />
          <Fact label={tSafe("hr.pay.bankAccountNumber", "Account number or IBAN")} value={detailValue(pay.details.bankAccountNumber)} />
          <Fact label={tSafe("hr.pay.bankRouting", "Routing, sort code or SWIFT")} value={detailValue(pay.details.bankRouting)} />
          <Fact label={tSafe("hr.pay.taxId", "Tax ID")} value={detailValue(pay.details.taxId)} />
        </CardContent>
      </Card>

      {/* HRM2 (docs/HRM2_PLAN.md §6.2): each card only while its feature is switched on; built by W2-A, W1-D and W1-E. */}
      {features.includes("payChanges") ? (
        <EmployeePayChangeCard key={reload} employeeId={employeeId} permissions={permissions} features={features} onChanged={() => setReload((value) => value + 1)} />
      ) : null}
      {features.includes("tax") ? <EmployeeTaxCard employeeId={employeeId} permissions={permissions} features={features} /> : null}
      {features.includes("pf") ? <EmployeePfCard employeeId={employeeId} permissions={permissions} features={features} /> : null}
      {features.includes("gratuity") ? <EmployeeGratuityCard employeeId={employeeId} permissions={permissions} features={features} /> : null}

      {rateOpen ? <RateDialog pay={pay} onClose={() => setRateOpen(false)} onSaved={setPay} /> : null}
      {proposeOpen && current ? (
        <ProposePayChangeDialog
          employeeId={employeeId}
          employeeName={pay.employee.name}
          current={current}
          currency={pay.currency}
          today={pay.today}
          lockedThrough={pay.lockedThrough}
          open={proposeOpen}
          onOpenChange={setProposeOpen}
          onDone={() => setReload((value) => value + 1)}
        />
      ) : null}
      {editingItem && accounts ? (
        <ItemDialog
          pay={pay}
          item={editingItem === "new" ? null : editingItem}
          accounts={accounts}
          showTaxable={features.includes("tax")}
          onClose={() => setEditingItem(null)}
          onSaved={setPay}
        />
      ) : null}
      {editingItem && !accounts ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
      {detailsOpen ? <DetailsDialog pay={pay} onClose={() => setDetailsOpen(false)} onSaved={setPay} /> : null}
      {applyOpen ? <TemplateApplyDialog pay={pay} templates={templates.filter((template) => template.isActive)} onClose={() => setApplyOpen(false)} onSaved={setPay} /> : null}
      {templatesOpen && accounts ? (
        <PayTemplatesDialog
          templates={templates}
          accounts={accounts}
          onClose={() => {
            setTemplatesOpen(false);
            loadTemplates();
          }}
          onChanged={loadTemplates}
        />
      ) : null}
      <ConfirmDialog
        open={removingItem !== null}
        onOpenChange={(open) => (open ? null : setRemovingItem(null))}
        title={tSafe("hr.pay.removeItemTitle", "Remove {name}?", { name: removingItem?.name ?? "" })}
        description={tSafe("hr.pay.removeItemBody", "No pay run has paid this line yet. It goes from every pay run still to come.")}
        confirmText={tSafe("hr.pay.remove", "Remove")}
        cancelText={tSafe("hr.pay.cancel", "Cancel")}
        type="danger"
        onConfirm={() => void removeItem()}
      />
    </div>
  );
}
