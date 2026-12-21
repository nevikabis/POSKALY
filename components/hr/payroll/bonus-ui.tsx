"use client";

import { useCallback, useState, type FormEvent } from "react";
import { Gift } from "@/components/icons/i/gift";
import { Loader2 } from "@/components/icons/i/loader-2";
import { preventEnterSubmit } from "@/components/common/prevent-enter-submit";
import { generateId } from "@/components/catalog/option-helpers";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/components/ui/toast-notification";
import { apiClient, describeApiError, isKeptRefusal } from "@/lib/api/client";
import type { BonusExclusion, BulkLineBasis } from "@/lib/hr/bonus-rules";
import { PAY_ITEM_SECTIONS, type BonusBasis, type PayItemSection, type PayRunItemKind } from "@/lib/hr/hr-values";
import { MANUAL_ITEM_KINDS } from "@/lib/hr/pay-calc";
import type { PayRunLineView, PayRunView } from "@/lib/hr/pay-runs";
import { FormDialog, SECTION_KIND_FALLBACK } from "./pay-run-dialogs";
import { usePayRunLabels } from "./pay-run-ui";
import { WARN_BADGE } from "./pay-ui";

/**
 * Festival bonuses on the pay run screens (docs/HRM2_PLAN.md §4.5): their
 * words, the "Bonus" mark of a bonus run, one person's bonus changed or taken
 * off a bonus draft, and one line given to the chosen people of a monthly draft.
 */

// i18n-prefix: hr.bonus.basis.
export const BASIS_FALLBACK: Record<BonusBasis, string> = { percent_basic: "% of basic pay", percent_gross: "% of gross pay", fixed: "Fixed amount" };
// i18n-prefix: hr.bonus.reasons.
export const EXCLUSION_FALLBACK: Record<BonusExclusion, string> = {
  not_started: "Not hired yet on the pay day",
  ended: "Left before the pay day",
  not_in_group: "Not in the group it is for",
  employment_type: "Another employment type",
  probation: "On probation",
  service: "{months} months of service, fewer than asked",
  no_rate: "No pay rate on the pay day",
  zero: "Comes to nothing",
};

/** The bonus screens' words, on top of the pay run screens'. */
export function useBonusLabels() {
  const labels = usePayRunLabels();
  const { tSafe } = labels;
  const basis = useCallback((value: BonusBasis) => tSafe(`hr.bonus.basis.${value}`, BASIS_FALLBACK[value]), [tSafe]);
  const exclusion = useCallback(
    (reason: BonusExclusion, months: number) => tSafe(`hr.bonus.reasons.${reason}`, EXCLUSION_FALLBACK[reason], { months }),
    [tSafe],
  );
  return { ...labels, basis, exclusion };
}

/** The mark a bonus run carries in lists and on its page. */
export function BonusBadge() {
  const { tSafe } = usePayRunLabels();
  return (
    <Badge variant="outline" className={WARN_BADGE} data-testid="pay-run-bonus-badge">
      <Gift className="mr-1 h-3 w-3" aria-hidden />
      {tSafe("hr.bonus.badge", "Bonus")}
    </Badge>
  );
}

/** On a bonus draft: change one person's bonus, or take them off it. */
export function BonusLineActions({ run, line, onDone, disabled }: { run: PayRunView; line: PayRunLineView; onDone: (run: PayRunView) => void; disabled: boolean }) {
  const { tSafe } = usePayRunLabels();
  const bonusItem = line.items.find((item) => item.kind === "festival_bonus" && item.source === "auto");
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!bonusItem) return null;
  const remove = async () => {
    setBusy(true);
    try {
      const answer = await apiClient.delete<{ payRun: PayRunView }>(`/api/hr/pay-runs/${run.id}/bonus-lines/${line.id}`);
      toast.success(tSafe("hr.bonus.takenOff", "{name} was taken off the bonus run", { name: line.employee.name }));
      setRemoving(false);
      onDone(answer.payRun);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.payRuns.saveFailed", "It was not saved")));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button type="button" size="sm" variant="outline" onClick={() => setEditing(true)} disabled={disabled || busy} data-testid="bonus-line-change">
        {tSafe("hr.bonus.changeBonus", "Change bonus")}
      </Button>
      <Button type="button" size="sm" variant="outline" onClick={() => setRemoving(true)} disabled={disabled || busy} data-testid="bonus-line-remove">
        {tSafe("hr.bonus.takeOff", "Take off this bonus run")}
      </Button>
      {editing ? <BonusAmountDialog run={run} line={line} amount={bonusItem.amount} onOpenChange={setEditing} onDone={onDone} /> : null}
      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        type="warning"
        title={tSafe("hr.bonus.takeOffTitle", "Take {name} off {number}?", { name: line.employee.name, number: run.number })}
        description={tSafe("hr.bonus.takeOffBody", "They get no bonus from this run. To give it again, make a new bonus run for them.")}
        confirmText={tSafe("hr.bonus.takeOff", "Take off this bonus run")}
        cancelText={tSafe("hr.payRuns.cancel", "Cancel")}
        loading={busy}
        onConfirm={() => void remove()}
      />
    </>
  );
}

function BonusAmountDialog({ run, line, amount: initial, onOpenChange, onDone }: { run: PayRunView; line: PayRunLineView; amount: number; onOpenChange: (open: boolean) => void; onDone: (run: PayRunView) => void }) {
  const { tSafe } = usePayRunLabels();
  const [saving, setSaving] = useState(false);
  const [amount, setAmount] = useState(initial);
  const [requestKey, setRequestKey] = useState(() => `bonus-line-${generateId()}`);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (amount <= 0) return;
    setSaving(true);
    try {
      const answer = await apiClient.patch<{ payRun: PayRunView }>(`/api/hr/pay-runs/${run.id}/bonus-lines/${line.id}`, { amount, version: run.version }, { headers: { "Idempotency-Key": requestKey } });
      toast.success(tSafe("hr.bonus.changed", "The bonus was changed and the pay worked out again"));
      onOpenChange(false);
      onDone(answer.payRun);
    } catch (error) {
      if (isKeptRefusal(error)) setRequestKey(`bonus-line-${generateId()}`);
      toast.error(describeApiError(error, tSafe("hr.payRuns.saveFailed", "It was not saved")));
      setSaving(false);
    }
  };
  return (
    <FormDialog open onOpenChange={onOpenChange} saving={saving} testId="bonus-line-dialog">
      <form onSubmit={(event) => void submit(event)} onKeyDown={preventEnterSubmit} className="space-y-4">
        <DialogHeader>
          <DialogTitle>{tSafe("hr.bonus.changeTitle", "Change {name}'s bonus", { name: line.employee.name })}</DialogTitle>
          <DialogDescription>{tSafe("hr.bonus.changeHint", "Tax and the provident fund are worked out again from the new amount.")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="bonus-line-amount">{tSafe("hr.bonus.amountColumn", "Bonus")}</Label>
          <NumberInput id="bonus-line-amount" inputMode="decimal" value={amount} min={0} step={0.01} whenEmpty={0} disabled={saving} onValueChange={(next) => setAmount(next ?? 0)} />
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            {tSafe("hr.payRuns.cancel", "Cancel")}
          </Button>
          <Button type="submit" disabled={amount <= 0 || saving}>
            {saving ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
            {tSafe("hr.bonus.save", "Save")}
          </Button>
        </DialogFooter>
      </form>
    </FormDialog>
  );
}

/** "Give a line to the chosen people" on a monthly draft (§4.5): one name, kind, and the same money each or a percent of each one's basic pay. */
export function BulkLineDialog({ run, lines, onOpenChange, onDone }: { run: PayRunView; lines: PayRunLineView[]; onOpenChange: (open: boolean) => void; onDone: (run: PayRunView) => void }) {
  const { tSafe, section: sectionLabel } = usePayRunLabels();
  const [saving, setSaving] = useState(false);
  const [section, setSection] = useState<PayItemSection>("earning");
  const [kind, setKind] = useState<PayRunItemKind>("bonus");
  const [name, setName] = useState("");
  const [basis, setBasis] = useState<BulkLineBasis>("fixed");
  const [value, setValue] = useState(0);
  const [requestKey, setRequestKey] = useState(() => `pay-run-items-${generateId()}`);
  const kinds = MANUAL_ITEM_KINDS[section];
  const ready = Boolean(name.trim()) && value !== 0 && (basis === "fixed" || value > 0);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setSaving(true);
    try {
      const answer = await apiClient.post<{ payRun: PayRunView & { added: number; skipped: number } }>(
        `/api/hr/pay-runs/${run.id}/lines/bulk`,
        { lineIds: lines.map((line) => line.id), section, kind, name: name.trim(), basis, value, version: run.version },
        { headers: { "Idempotency-Key": requestKey } },
      );
      toast.success(tSafe("hr.bonus.bulkDone", "The line was added to {count} people and the pay worked out again", { count: answer.payRun.added }));
      if (answer.payRun.skipped > 0) toast.info(tSafe("hr.bonus.bulkSkipped", "{count} had no basic pay on this draft and were left out", { count: answer.payRun.skipped }));
      onOpenChange(false);
      onDone(answer.payRun);
    } catch (error) {
      if (isKeptRefusal(error)) setRequestKey(`pay-run-items-${generateId()}`);
      toast.error(describeApiError(error, tSafe("hr.payRuns.saveFailed", "It was not saved")));
      setSaving(false);
    }
  };

  return (
    <FormDialog open onOpenChange={onOpenChange} saving={saving} testId="pay-run-bulk-line-dialog">
      <form onSubmit={(event) => void submit(event)} onKeyDown={preventEnterSubmit} className="space-y-4">
        <DialogHeader>
          <DialogTitle>{tSafe("hr.bonus.bulkTitle", "A line for {count} people", { count: lines.length })}</DialogTitle>
          <DialogDescription>{tSafe("hr.bonus.bulkHint", "Each chosen person gets the line on their pay, typed in as if added by hand: it stays when the draft is worked out again.")}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="bulk-line-section">{tSafe("hr.payRuns.section", "Part")}</Label>
            <Select
              value={section}
              onValueChange={(next) => {
                const chosen = next as PayItemSection;
                setSection(chosen);
                setKind(MANUAL_ITEM_KINDS[chosen][0]!);
              }}
              disabled={saving}
            >
              <SelectTrigger id="bulk-line-section">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PAY_ITEM_SECTIONS.map((entry) => (
                  <SelectItem key={entry} value={entry}>
                    {entry === "earning" ? tSafe("hr.payRuns.sections.earning", "Earning") : sectionLabel(entry)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="bulk-line-kind">{tSafe("hr.payRuns.kind", "Kind")}</Label>
            <Select value={kind} onValueChange={(next) => setKind(next as PayRunItemKind)} disabled={saving || kinds.length === 1}>
              <SelectTrigger id="bulk-line-kind">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {kinds.map((entry) => (
                  <SelectItem key={entry} value={entry}>
                    {tSafe(`hr.payRuns.kinds.${entry}`, SECTION_KIND_FALLBACK[entry])}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="bulk-line-name" required>{tSafe("hr.payRuns.lineName", "Name on the payslip")}</Label>
            <Input id="bulk-line-name" value={name} maxLength={120} onChange={(event) => setName(event.target.value)} disabled={saving} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="bulk-line-basis">{tSafe("hr.bonus.bulkBasis", "How much")}</Label>
            <Select value={basis} onValueChange={(next) => setBasis(next as BulkLineBasis)} disabled={saving}>
              <SelectTrigger id="bulk-line-basis">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="fixed">{tSafe("hr.bonus.bulkFixed", "The same amount each")}</SelectItem>
                <SelectItem value="percent_basic">{tSafe("hr.bonus.bulkPercent", "% of each one's basic pay")}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="bulk-line-value" required>{basis === "fixed" ? tSafe("hr.payRuns.amount", "Amount") : tSafe("hr.bonus.percent", "Percent")}</Label>
            <NumberInput id="bulk-line-value" inputMode="decimal" value={value} step={0.01} whenEmpty={0} disabled={saving} onValueChange={(next) => setValue(next ?? 0)} />
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            {tSafe("hr.payRuns.cancel", "Cancel")}
          </Button>
          <Button type="submit" disabled={!ready || saving} data-testid="pay-run-bulk-line-confirm">
            {saving ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
            {tSafe("hr.payRuns.addLine", "Add line")}
          </Button>
        </DialogFooter>
      </form>
    </FormDialog>
  );
}
