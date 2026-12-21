"use client";

import { useState, type FormEvent } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Pencil } from "@/components/icons/i/pencil";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import { X } from "@/components/icons/i/x";
import { preventEnterSubmit } from "@/components/common/prevent-enter-submit";
import { TableFrame } from "@/components/common/table-frame";
import { useMoney } from "@/components/accounting/accounting-ui";
import { generateId } from "@/components/catalog/option-helpers";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { apiClient, describeApiError, isKeptRefusal } from "@/lib/api/client";
import { PAY_ITEM_CALCS, PAY_ITEM_SECTIONS, PAY_TYPES, type PayItemCalc, type PayItemSection, type PayTemplateItem, type PayType } from "@/lib/hr/hr-values";
import type { PayAccountOptions } from "@/lib/hr/pay-accounts";
import { defaultProrate, PAY_LIMITS } from "@/lib/hr/pay-rules";
import type { PayTemplateView } from "@/lib/hr/pay-templates";
import { itemValueText, MUTED_BADGE, usePayLabels } from "./pay-ui";

const DEFAULT = "default";

/**
 * Pay templates (grades, P23): a rate and the usual lines, kept once and used
 * to fill in an employee's pay. Changing or removing one changes nobody's pay.
 */
export function PayTemplatesDialog({
  templates,
  accounts,
  onClose,
  onChanged,
}: {
  templates: PayTemplateView[];
  accounts: PayAccountOptions;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { tSafe, payPer } = usePayLabels();
  const money = useMoney();
  const [editing, setEditing] = useState<PayTemplateView | "new" | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  const remove = async (template: PayTemplateView) => {
    setRemoving(template.id);
    try {
      await apiClient.delete(`/api/hr/pay-templates/${template.id}`);
      toast.success(tSafe("hr.pay.templateRemoved", "{name} was removed", { name: template.name }));
      onChanged();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.pay.saveFailed", "It was not saved")));
    } finally {
      setRemoving(null);
    }
  };

  if (editing) {
    return (
      <TemplateEditor
        template={editing === "new" ? null : editing}
        accounts={accounts}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          onChanged();
        }}
      />
    );
  }

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl" data-testid="pay-templates-dialog">
        <DialogHeader>
          <DialogTitle>{tSafe("hr.pay.templates", "Templates")}</DialogTitle>
          <DialogDescription>
            {tSafe("hr.pay.templatesHint", "A template is a rate and the usual lines for a kind of job. Filling someone's pay from one copies it; changing it later changes nobody's pay.")}
          </DialogDescription>
        </DialogHeader>
        {templates.length === 0 ? (
          <p className="text-muted-foreground text-sm">{tSafe("hr.pay.noTemplates", "No templates yet.")}</p>
        ) : (
          <TableFrame>
            <TableHeader>
              <TableRow>
                <TableHead>{tSafe("hr.pay.templateName", "Name")}</TableHead>
                <TableHead className="text-right">{tSafe("hr.pay.amount", "Rate")}</TableHead>
                <TableHead className="hidden sm:table-cell">{tSafe("hr.pay.lines", "Lines")}</TableHead>
                <TableHead className="w-[1%]">
                  <span className="sr-only">{tSafe("common.actions", "Actions")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {templates.map((template) => (
                <TableRow key={template.id}>
                  <TableCell>
                    <span className="font-medium">{template.name}</span>
                    {template.isActive ? null : (
                      <Badge variant="outline" className={`ml-1.5 ${MUTED_BADGE}`}>
                        {tSafe("hr.pay.templateOff", "Off")}
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {money(template.amount)} {payPer(template.payType)}
                  </TableCell>
                  <TableCell className="text-muted-foreground hidden text-xs sm:table-cell">{template.items.map((item) => item.name).join(", ") || "—"}</TableCell>
                  <TableCell className="whitespace-nowrap">
                    <Button variant="ghost" size="icon" onClick={() => setEditing(template)} aria-label={tSafe("hr.pay.editTemplate", "Change {name}", { name: template.name })}>
                      <Pencil className="h-4 w-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      disabled={removing === template.id}
                      onClick={() => void remove(template)}
                      aria-label={tSafe("hr.pay.removeTemplate", "Remove {name}", { name: template.name })}
                    >
                      {removing === template.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </TableFrame>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            {tSafe("hr.pay.close", "Close")}
          </Button>
          <Button type="button" onClick={() => setEditing("new")}>
            <Plus className="mr-1.5 h-4 w-4" />
            {tSafe("hr.pay.newTemplate", "New template")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type DraftLine = PayTemplateItem & { key: string };

function TemplateEditor({ template, accounts, onClose, onSaved }: { template: PayTemplateView | null; accounts: PayAccountOptions; onClose: () => void; onSaved: () => void }) {
  const { t, tSafe, payType: payTypeLabel, section: sectionLabel, calc: calcLabel, account } = usePayLabels();
  const money = useMoney();
  const [name, setName] = useState(template?.name ?? "");
  const [payType, setPayType] = useState<PayType>(template?.payType ?? "monthly");
  const [amount, setAmount] = useState(template?.amount ?? 0);
  const [isActive, setIsActive] = useState(template?.isActive ?? true);
  const [lines, setLines] = useState<DraftLine[]>(() => (template?.items ?? []).map((item) => ({ ...item, key: generateId() })));
  const [saving, setSaving] = useState(false);
  const [requestKey, setRequestKey] = useState(() => `pay-template-${generateId()}`);
  const ready = name.trim().length > 0 && amount >= 0 && lines.every((line) => line.name.trim().length > 0 && line.value >= 0);

  const change = (key: string, patch: Partial<PayTemplateItem>) => setLines((current) => current.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  const addLine = () =>
    setLines((current) => [...current, { key: generateId(), section: "earning", name: "", calc: "fixed", value: 0, prorate: defaultProrate("earning"), accountId: null }]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setSaving(true);
    const body = {
      name: name.trim(),
      payType,
      amount,
      isActive,
      items: lines.map(({ key: _key, ...line }) => ({ ...line, name: line.name.trim(), accountId: line.accountId || null })),
    };
    try {
      if (template) await apiClient.patch(`/api/hr/pay-templates/${template.id}`, body, { headers: { "Idempotency-Key": requestKey } });
      else await apiClient.post("/api/hr/pay-templates", body, { headers: { "Idempotency-Key": requestKey } });
      toast.success(tSafe("hr.pay.templateSaved", "{name} was saved", { name: body.name }));
      onSaved();
    } catch (error) {
      if (isKeptRefusal(error)) setRequestKey(`pay-template-${generateId()}`);
      toast.error(describeApiError(error, tSafe("hr.pay.saveFailed", "It was not saved")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (open || saving ? undefined : onClose())}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl" data-testid="pay-template-editor">
        <form onSubmit={(event) => void submit(event)} onKeyDown={preventEnterSubmit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{template ? tSafe("hr.pay.editTemplate", "Change {name}", { name: template.name }) : tSafe("hr.pay.newTemplate", "New template")}</DialogTitle>
          </DialogHeader>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1.5 sm:col-span-3">
              <Label htmlFor="template-name" required>{tSafe("hr.pay.templateName", "Name")}</Label>
              <Input
                id="template-name"
                value={name}
                maxLength={PAY_LIMITS.templateName}
                disabled={saving}
                placeholder={tSafe("hr.pay.templateNamePlaceholder", "Cashier, Grade 2…")}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="template-type">{tSafe("hr.pay.payType", "Paid")}</Label>
              <Select value={payType} onValueChange={(value) => setPayType(value as PayType)} disabled={saving}>
                <SelectTrigger id="template-type">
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
              <Label htmlFor="template-amount">{tSafe("hr.pay.amount", "Rate")}</Label>
              <NumberInput id="template-amount" inputMode="decimal" value={amount} min={0} step={0.01} whenEmpty={0} disabled={saving} onValueChange={(next) => setAmount(next ?? 0)} />
            </div>
            <label htmlFor="template-active" className="flex items-center gap-2 self-end pb-2 text-sm">
              <Checkbox id="template-active" checked={isActive} disabled={saving} onCheckedChange={(on) => setIsActive(on === true)} />
              {tSafe("hr.pay.templateActive", "In use")}
            </label>
          </div>

          <div className="space-y-2">
            <p className="text-muted-foreground text-xs font-medium uppercase">{tSafe("hr.pay.lines", "Lines")}</p>
            {lines.length === 0 ? <p className="text-muted-foreground text-sm">{tSafe("hr.pay.noItems", "No lines: pay is the rate alone.")}</p> : null}
            {lines.map((line) => {
              const list = line.section === "deduction" ? accounts.liability : accounts.expense;
              return (
                <div key={line.key} className="grid gap-2 rounded-md border p-2 sm:grid-cols-[9rem_1fr_9rem_7rem_auto] sm:items-end">
                  <Select
                    value={line.section}
                    onValueChange={(value) => change(line.key, { section: value as PayItemSection, accountId: null, prorate: defaultProrate(value as PayItemSection) })}
                    disabled={saving}
                  >
                    <SelectTrigger aria-label={tSafe("hr.pay.section", "Kind")}>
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
                  <Input
                    value={line.name}
                    maxLength={PAY_LIMITS.itemName}
                    disabled={saving}
                    aria-label={tSafe("hr.pay.itemName", "Line")}
                    placeholder={tSafe("hr.pay.itemNamePlaceholder", "Transport, pension, income tax…")}
                    onChange={(event) => change(line.key, { name: event.target.value })}
                  />
                  <Select value={line.calc} onValueChange={(value) => change(line.key, { calc: value as PayItemCalc })} disabled={saving}>
                    <SelectTrigger aria-label={tSafe("hr.pay.calc", "Worked out as")}>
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
                  <NumberInput
                    inputMode="decimal"
                    value={line.value}
                    min={0}
                    step={0.01}
                    whenEmpty={0}
                    disabled={saving}
                    aria-label={tSafe("hr.pay.itemValue", "Amount")}
                    onValueChange={(next) => change(line.key, { value: next ?? 0 })}
                  />
                  <Button type="button" variant="ghost" size="icon" disabled={saving} onClick={() => setLines((current) => current.filter((entry) => entry.key !== line.key))} aria-label={tSafe("hr.pay.removeLine", "Remove line")}>
                    <X className="h-4 w-4" />
                  </Button>
                  <Select value={line.accountId ?? DEFAULT} onValueChange={(value) => change(line.key, { accountId: value === DEFAULT ? null : value })} disabled={saving}>
                    <SelectTrigger className="sm:col-span-3" aria-label={line.section === "deduction" ? tSafe("hr.pay.heldIn", "Held in") : tSafe("hr.pay.bookedTo", "Booked to")}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={DEFAULT}>{tSafe("hr.pay.defaultAccount", "The default")}</SelectItem>
                      {list.map((entry) => (
                        <SelectItem key={entry.id} value={entry.id}>
                          {account(entry)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {line.calc === "fixed" ? (
                    <label className="flex items-center gap-2 text-xs sm:col-span-2">
                      <Checkbox checked={line.prorate} disabled={saving} onCheckedChange={(on) => change(line.key, { prorate: on === true })} />
                      {tSafe("hr.pay.prorate", "Pay it by the days worked")}
                    </label>
                  ) : (
                    <span className="text-muted-foreground text-xs sm:col-span-2">{itemValueText(line, money, calcLabel)}</span>
                  )}
                </div>
              );
            })}
            {lines.length < PAY_LIMITS.templateItems ? (
              <Button type="button" size="sm" variant="outline" disabled={saving} onClick={addLine}>
                <Plus className="mr-1.5 h-4 w-4" />
                {tSafe("hr.pay.addItem", "Add a line")}
              </Button>
            ) : null}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={saving || !ready}>
              {saving ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
              {tSafe("hr.pay.saveTemplate", "Save template")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
