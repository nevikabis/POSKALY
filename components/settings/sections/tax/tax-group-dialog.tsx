"use client";

import { useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ArrowDown } from "@/components/icons/i/arrow-down";
import { ArrowUp } from "@/components/icons/i/arrow-up";
import { Plus } from "@/components/icons/i/plus";
import { X } from "@/components/icons/i/x";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { TAX_TREATMENTS, type TaxTreatment } from "@/lib/tax/tax-constants";
import { EditDialogFooter, EditDialogHeader, Field, SwitchRow } from "./dialog-parts";
import {
  MAX_GROUP_RATES,
  formatAmount,
  formatPercent,
  portionPercents,
  totalPercent,
  totalPerUnit,
  type TaxGroupItem,
  type TaxRateItem,
} from "./tax-types";
import { useTreatmentLabels } from "./treatment-labels";

interface DraftComponent {
  key: string;
  rateId: string;
  compound: boolean;
}

interface Draft {
  name: string;
  code: string;
  description: string;
  /** G8: how its sales are reported. */
  treatment: TaxTreatment;
  isActive: boolean;
  components: DraftComponent[];
}

let keyCounter = 0;
function nextKey() {
  keyCounter += 1;
  return `tc-${keyCounter}`;
}

/**
 * Add or edit one tax group: up to five rates in the order they are charged,
 * each simple (on the price) or compound (on the price plus the taxes above
 * it), with the total the engine will charge shown live. Saves straight to
 * `/api/tax/groups`. Mount it with a `key` per opening.
 */
export function TaxGroupDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The group being edited; null adds one. */
  group: TaxGroupItem | null;
  rates: TaxRateItem[];
  onSaved: () => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const { group, rates } = props;
  const [draft, setDraft] = useState<Draft>(() => ({
    name: group?.name ?? "",
    code: group?.code ?? "",
    description: group?.description ?? "",
    treatment: group?.treatment ?? "standard",
    isActive: group?.isActive ?? true,
    components: (group?.components ?? []).map((component) => ({
      key: nextKey(),
      rateId: component.rateId,
      compound: component.compound,
    })),
  }));
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }));

  const treatments = useTreatmentLabels();
  const rateById = useMemo(() => new Map(rates.map((rate) => [rate._id, rate])), [rates]);
  // Offered: the active rates, plus any inactive one the group already charges; never a withholding rate (G16).
  const offered = useMemo(() => {
    const kept = new Set(group?.components.map((component) => component.rateId) ?? []);
    return rates.filter((rate) => rate.kind !== "withholding" && (rate.isActive || kept.has(rate._id)));
  }, [group, rates]);

  const picked = draft.components.map((component) => {
    const rate = rateById.get(component.rateId);
    return { rate: rate?.rate ?? 0, compound: component.compound, kind: rate?.kind, amount: rate?.amount };
  });
  const total = totalPercent(picked);
  // G4: what the fixed rates take per unit, whatever the price.
  const perUnit = totalPerUnit(picked);
  const portions = portionPercents(picked);
  const pickedIds = new Set(draft.components.map((component) => component.rateId));
  const available = offered.filter((rate) => !pickedIds.has(rate._id));
  const canAdd = draft.components.length < MAX_GROUP_RATES && available.length > 0;

  const setComponent = (key: string, patch: Partial<DraftComponent>) =>
    set({
      components: draft.components.map((component) =>
        component.key === key ? { ...component, ...patch } : component,
      ),
    });

  const move = (index: number, by: -1 | 1) => {
    const target = index + by;
    if (target < 0 || target >= draft.components.length) return;
    const next = [...draft.components];
    [next[index], next[target]] = [next[target]!, next[index]!];
    set({ components: next });
  };

  const addRate = () => {
    const first = available[0];
    if (!first || draft.components.length >= MAX_GROUP_RATES) return;
    set({ components: [...draft.components, { key: nextKey(), rateId: first._id, compound: false }] });
  };

  const rateLabel = (rate: TaxRateItem) =>
    `${rate.name} · ${
      rate.kind === "fixed"
        ? tSafe("settings.tax.perUnitValue", "{amount} per unit", { amount: formatAmount(rate.amount ?? 0, locale) })
        : formatPercent(rate.rate, locale)
    }${rate.isActive ? "" : ` (${tSafe("settings.tax.inactive", "Inactive")})`}`;

  const save = async () => {
    const name = draft.name.trim();
    if (!name) {
      toast.error(tSafe("settings.tax.groupNameRequired", "Give the group a name"));
      return;
    }
    const body = {
      name,
      code: draft.code.trim(),
      description: draft.description.trim(),
      treatment: draft.treatment,
      isActive: draft.isActive,
      // The first rate has nothing before it to compound on.
      components: draft.components.map((component, index) => ({
        rateId: component.rateId,
        compound: index > 0 && component.compound,
      })),
    };
    setSaving(true);
    try {
      if (group) await apiClient.put(`/api/tax/groups/${group._id}`, body);
      else await apiClient.post("/api/tax/groups", body);
      toast.success(
        group ? tSafe("settings.tax.groupUpdated", "Tax group updated") : tSafe("settings.tax.groupCreated", "Tax group added"),
      );
      props.onSaved();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("settings.tax.groupSaveFailed", "The tax group was not saved")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={props.open} onOpenChange={(open) => (saving ? undefined : props.onOpenChange(open))}>
      <DialogContent className="grid-cols-1 gap-0 p-0 sm:max-w-xl">
        <EditDialogHeader>
          <DialogTitle>
            {group ? tSafe("settings.tax.groupDialogTitleEdit", "Edit tax group") : tSafe("settings.tax.groupDialogTitleNew", "Add tax group")}
          </DialogTitle>
          <DialogDescription>
            {tSafe(
              "settings.tax.groupDialogHint",
              "What a product or category is taxed at: the rates below, charged together in this order.",
            )}
          </DialogDescription>
        </EditDialogHeader>

        <form
          id="tax-group-form"
          className="max-h-[70vh] min-w-0 space-y-5 overflow-y-auto px-6 py-5"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_9rem]">
            <Field label={tSafe("settings.tax.groupName", "Name")} htmlFor="tax-group-name" required>
              <Input
                id="tax-group-name"
                value={draft.name}
                maxLength={60}
                autoFocus
                placeholder={tSafe("settings.tax.groupNamePlaceholder", "e.g. Standard rate")}
                onChange={(event) => set({ name: event.target.value })}
              />
            </Field>
            <Field label={tSafe("settings.tax.code", "Code")} htmlFor="tax-group-code">
              <Input
                id="tax-group-code"
                value={draft.code}
                maxLength={20}
                placeholder={tSafe("settings.tax.optional", "Optional")}
                className="uppercase placeholder:normal-case"
                onChange={(event) => set({ code: event.target.value.toUpperCase() })}
              />
            </Field>
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="text-sm font-medium">{tSafe("settings.tax.groupRates", "Rates, in the order they are charged")}</p>
              <span className="text-muted-foreground text-xs">
                {tSafe("settings.tax.groupRatesCount", "{count} of {max}", {
                  count: draft.components.length,
                  max: MAX_GROUP_RATES,
                })}
              </span>
            </div>

            {draft.components.length === 0 ? (
              <p className="text-muted-foreground rounded-lg border border-dashed p-4 text-center text-sm">
                {offered.length === 0
                  ? tSafe("settings.tax.groupNoRatesYet", "Add a tax rate first, then pick it here.")
                  : tSafe("settings.tax.groupNoRates", "No rates: products in this group are tax-free.")}
              </p>
            ) : (
              <ol className="space-y-2">
                {draft.components.map((component, index) => {
                  const current = rateById.get(component.rateId);
                  const choices = offered.filter(
                    (rate) => rate._id === component.rateId || !pickedIds.has(rate._id),
                  );
                  const compoundId = `tax-group-compound-${component.key}`;
                  const isCompound = index > 0 && component.compound;
                  return (
                    <li key={component.key} className="space-y-2 rounded-xl border p-3">
                      <div className="flex items-center gap-2">
                        <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold">
                          {index + 1}
                        </span>
                        <Select
                          value={component.rateId}
                          onValueChange={(rateId) => setComponent(component.key, { rateId })}
                        >
                          <SelectTrigger
                            className="h-9 min-w-0 flex-1"
                            aria-label={tSafe("settings.tax.groupRateN", "Rate {n}", { n: index + 1 })}
                          >
                            <SelectValue placeholder={tSafe("settings.tax.pickRate", "Pick a rate")} />
                          </SelectTrigger>
                          <SelectContent>
                            {current && !choices.includes(current) ? (
                              <SelectItem value={current._id}>{rateLabel(current)}</SelectItem>
                            ) : null}
                            {choices.map((rate) => (
                              <SelectItem key={rate._id} value={rate._id}>
                                {rateLabel(rate)}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          disabled={index === 0}
                          aria-label={tSafe("settings.tax.moveUp", "Move up")}
                          onClick={() => move(index, -1)}
                        >
                          <ArrowUp />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          disabled={index === draft.components.length - 1}
                          aria-label={tSafe("settings.tax.moveDown", "Move down")}
                          onClick={() => move(index, 1)}
                        >
                          <ArrowDown />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          className="text-muted-foreground hover:text-destructive"
                          aria-label={tSafe("settings.tax.removeRate", "Remove rate")}
                          onClick={() =>
                            set({ components: draft.components.filter((entry) => entry.key !== component.key) })
                          }
                        >
                          <X />
                        </Button>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 ps-8">
                        <label
                          htmlFor={compoundId}
                          className="flex items-center gap-2 text-sm has-[button:disabled]:cursor-default has-[button:disabled]:opacity-60"
                        >
                          <Checkbox
                            id={compoundId}
                            checked={isCompound}
                            disabled={index === 0}
                            onCheckedChange={(checked) => setComponent(component.key, { compound: Boolean(checked) })}
                          />
                          {tSafe("settings.tax.compound", "Compound")}
                        </label>
                        <span className="text-muted-foreground text-xs">
                          {index === 0
                            ? tSafe("settings.tax.firstRateHint", "Charged on the price")
                            : isCompound
                              ? tSafe("settings.tax.compoundPortion", "Charged on the price plus the taxes above: adds {percent}", {
                                  percent: formatPercent(portions[index] ?? 0, locale),
                                })
                              : tSafe("settings.tax.simplePortion", "Charged on the price")}
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3">
              <Button type="button" variant="outline" size="sm" disabled={!canAdd} onClick={addRate}>
                <Plus />
                {tSafe("settings.tax.addRateToGroup", "Add a rate")}
              </Button>
              <p className="text-sm font-medium" aria-live="polite">
                {perUnit > 0
                  ? tSafe("settings.tax.totalRateWithFixed", "Total rate: {percent} + {amount} per unit", {
                      percent: formatPercent(total, locale),
                      amount: formatAmount(perUnit, locale),
                    })
                  : tSafe("settings.tax.totalRate", "Total rate: {percent}", { percent: formatPercent(total, locale) })}
              </p>
            </div>
            <p className="text-muted-foreground text-xs">
              {tSafe(
                "settings.tax.compoundExplainer",
                "A compound rate is charged on the price plus the taxes before it: 10% then 5% compound comes to 15.5%, not 15%.",
              )}
            </p>
          </div>

          {/* G8: a label for the tax report (a VAT return asks for each apart); what it charges is its rates. */}
          <Field
            label={tSafe("settings.tax.treatment", "Reported as")}
            htmlFor="tax-group-treatment"
            hint={treatments.hint(draft.treatment)}
          >
            <Select value={draft.treatment} onValueChange={(value) => set({ treatment: value as TaxTreatment })}>
              <SelectTrigger id="tax-group-treatment" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TAX_TREATMENTS.map((treatment) => (
                  <SelectItem key={treatment} value={treatment}>
                    {treatments.label(treatment)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>

          <Field label={tSafe("settings.tax.descriptionLabel", "Description")} htmlFor="tax-group-description">
            <Textarea
              id="tax-group-description"
              value={draft.description}
              maxLength={300}
              rows={2}
              placeholder={tSafe("settings.tax.optional", "Optional")}
              onChange={(event) => set({ description: event.target.value })}
            />
          </Field>

          <SwitchRow
            title={tSafe("settings.tax.active", "Active")}
            hint={tSafe(
              "settings.tax.groupActiveHint",
              "An inactive group is not offered for products and categories. Those already taxed at it keep it.",
            )}
            checked={draft.isActive}
            onCheckedChange={(checked) => set({ isActive: checked })}
          />

          {group ? (
            <p className="text-muted-foreground text-xs">
              {tSafe(
                "settings.tax.groupNewSalesOnly",
                "Changes apply to new sales only; sales already made keep the tax they were charged.",
              )}
            </p>
          ) : null}
        </form>

        <EditDialogFooter formId="tax-group-form" saving={saving} onCancel={() => props.onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}
