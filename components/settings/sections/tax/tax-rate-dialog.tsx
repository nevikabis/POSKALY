"use client";

import { useState } from "react";
import { useAppSettings } from "@/providers/app-settings-provider";
import { useLocale, useTranslations } from "next-intl";
import { Checkbox } from "@/components/ui/checkbox";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { MAX_TAX_PERCENT, type TaxRateKind } from "@/lib/tax/tax-constants";
import { EditDialogFooter, EditDialogHeader, Field, SwitchRow } from "./dialog-parts";
import { RATE_DECIMALS, formatAmount, formatDay, formatPercent, roundRate, type TaxRateItem } from "./tax-types";

interface Draft {
  name: string;
  code: string;
  kind: TaxRateKind;
  rate: number;
  /** A fixed rate's amount per unit (G4). */
  amount: number;
  /** A change set ahead (G5): the new rate (or amount) from the start of `scheduledDay`. */
  schedule: boolean;
  scheduledRate: number;
  scheduledAmount: number;
  scheduledDay: string;
  /** G20: a temporary change, until the end of `scheduledUntilDay`. */
  temporary: boolean;
  scheduledUntilDay: string;
  description: string;
  isActive: boolean;
  /** G9: switching it off also takes it out of the groups that charge it. */
  detachFromGroups: boolean;
}

/** Tomorrow's first instant on this device: the earliest day a change can be set for. */
function tomorrow(): Date {
  const day = new Date();
  day.setHours(0, 0, 0, 0);
  day.setDate(day.getDate() + 1);
  return day;
}

/** Today's first instant on this device: the earliest last day a running change can be given. */
function today(): Date {
  const day = new Date();
  day.setHours(0, 0, 0, 0);
  return day;
}

const roundAmount = (value: number) => Math.round(value * 10_000) / 10_000;

/**
 * Add or edit one tax rate; saves straight to `/api/tax/rates`. Mount it with
 * a `key` per opening so each starts from that rate. A rate charges a percent,
 * a fixed amount per unit (G4: a bag levy, a sugar tax per litre), or is a
 * withholding rate held back from a supplier's payment (G16). It may carry one
 * change set ahead — a new rate from a coming day (a budget's new VAT rate
 * from 1 July), charged from that day's start where the business is — for
 * good, or until a last day (G20, a tax holiday).
 */
export function TaxRateDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The rate being edited; null adds one. */
  rate: TaxRateItem | null;
  onSaved: () => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const bangladesh = useAppSettings().country === "BD";
  const { rate } = props;
  const [draft, setDraft] = useState<Draft>(() => ({
    name: rate?.name ?? "",
    code: rate?.code ?? "",
    kind: rate?.kind ?? "percent",
    rate: rate?.rate ?? 0,
    amount: rate?.amount ?? 0,
    schedule: Boolean(rate?.scheduledDay),
    scheduledRate: rate?.scheduledRate ?? rate?.rate ?? 0,
    scheduledAmount: rate?.scheduledAmount ?? rate?.amount ?? 0,
    scheduledDay: rate?.scheduledDay ?? "",
    temporary: Boolean(rate?.scheduledUntilDay),
    scheduledUntilDay: rate?.scheduledUntilDay ?? "",
    description: rate?.description ?? "",
    isActive: rate?.isActive ?? true,
    detachFromGroups: false,
  }));
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }));
  const fixed = draft.kind === "fixed";
  const withholding = draft.kind === "withholding";
  const running = Boolean(rate?.scheduledActive);
  const value = (percent: number, amount: number) => (fixed ? formatAmount(roundAmount(amount), locale) : formatPercent(roundRate(percent), locale));
  const rateChanged = Boolean(rate) && (fixed ? roundAmount(draft.amount) !== (rate?.amount ?? 0) : roundRate(draft.rate) !== rate?.rate);
  const switchingOff = Boolean(rate?.isActive) && !draft.isActive && (rate?.groupCount ?? 0) > 0;

  const save = async () => {
    const name = draft.name.trim();
    if (!name) {
      toast.error(tSafe("settings.tax.rateNameRequired", "Give the rate a name"));
      return;
    }
    if (draft.schedule && !running && !draft.scheduledDay) {
      toast.error(tSafe("settings.tax.scheduleDayRequired", "Choose the day the new rate starts"));
      return;
    }
    if (draft.schedule && draft.temporary && !draft.scheduledUntilDay) {
      toast.error(tSafe("settings.tax.scheduleUntilRequired", "Choose the last day of the temporary rate"));
      return;
    }
    const same = fixed ? roundAmount(draft.scheduledAmount) === roundAmount(draft.amount) : roundRate(draft.scheduledRate) === roundRate(draft.rate);
    if (draft.schedule && !running && same) {
      toast.error(tSafe("settings.tax.scheduleSameRate", "The new rate is the same as the rate now"));
      return;
    }
    const schedule = running
      ? // G20: a temporary rate already charged: only its last day moves (none: it stays for good).
        { scheduledUntil: draft.schedule && draft.temporary ? draft.scheduledUntilDay : null }
      : draft.schedule
        ? {
            ...(fixed ? { scheduledAmount: roundAmount(draft.scheduledAmount) } : { scheduledRate: roundRate(draft.scheduledRate) }),
            scheduledFrom: draft.scheduledDay,
            scheduledUntil: draft.temporary ? draft.scheduledUntilDay : null,
          }
        : { scheduledRate: null, scheduledAmount: null, scheduledFrom: null, scheduledUntil: null };
    const body = {
      name,
      code: draft.code.trim(),
      kind: draft.kind,
      ...(fixed ? { amount: roundAmount(draft.amount) } : { rate: roundRate(draft.rate) }),
      ...(withholding ? { scheduledRate: null, scheduledAmount: null, scheduledFrom: null, scheduledUntil: null } : schedule),
      description: draft.description.trim(),
      isActive: draft.isActive,
      ...(switchingOff && draft.detachFromGroups ? { detachFromGroups: true } : {}),
    };
    setSaving(true);
    try {
      if (rate) await apiClient.put(`/api/tax/rates/${rate._id}`, body);
      else await apiClient.post("/api/tax/rates", body);
      toast.success(
        rate ? tSafe("settings.tax.rateUpdated", "Tax rate updated") : tSafe("settings.tax.rateCreated", "Tax rate added"),
      );
      props.onSaved();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("settings.tax.rateSaveFailed", "The tax rate was not saved")));
    } finally {
      setSaving(false);
    }
  };

  const kinds: Array<{ value: TaxRateKind; label: string; hint: string }> = [
    {
      value: "percent",
      label: tSafe("settings.tax.kindPercent", "Percentage of the price"),
      hint: tSafe("settings.tax.kindPercentHint", "VAT, GST, sales tax: a share of what the customer pays."),
    },
    {
      value: "fixed",
      label: tSafe("settings.tax.kindFixed", "Fixed amount per unit"),
      hint: tSafe("settings.tax.kindFixedHint", "A bag levy, a sugar tax per litre, a duty per pack: the same amount on each unit sold, whatever the price."),
    },
    {
      value: "withholding",
      label: tSafe("settings.tax.kindWithholding", "Withholding tax"),
      hint: tSafe(
        "settings.tax.kindWithholdingHint",
        "Held back from a supplier's payment and paid to the tax office instead. Offered when paying a supplier; never charged on a sale.",
      ),
    },
  ];

  return (
    <Dialog open={props.open} onOpenChange={(open) => (saving ? undefined : props.onOpenChange(open))}>
      <DialogContent className="grid-cols-1 gap-0 p-0 sm:max-w-lg">
        <EditDialogHeader>
          <DialogTitle>
            {rate ? tSafe("settings.tax.rateDialogTitleEdit", "Edit tax rate") : tSafe("settings.tax.rateDialogTitleNew", "Add tax rate")}
          </DialogTitle>
          <DialogDescription>
            {tSafe("settings.tax.rateDialogHint", "One tax, like VAT or a city levy. Put it in a tax group to charge it.")}
          </DialogDescription>
        </EditDialogHeader>

        <form
          id="tax-rate-form"
          className="max-h-[70vh] min-w-0 space-y-5 overflow-y-auto px-6 py-5"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_9rem]">
            <Field label={tSafe("settings.tax.rateName", "Name")} htmlFor="tax-rate-name" required>
              <Input
                id="tax-rate-name"
                value={draft.name}
                maxLength={60}
                autoFocus
                placeholder={tSafe("settings.tax.rateNamePlaceholder", "e.g. VAT")}
                onChange={(event) => set({ name: event.target.value })}
              />
            </Field>
            <Field label={tSafe("settings.tax.code", "Code")} htmlFor="tax-rate-code">
              <Input
                id="tax-rate-code"
                value={draft.code}
                maxLength={20}
                placeholder={tSafe("settings.tax.optional", "Optional")}
                className="uppercase placeholder:normal-case"
                onChange={(event) => set({ code: event.target.value.toUpperCase() })}
              />
            </Field>
          </div>

          <Field
            label={tSafe("settings.tax.kind", "Kind")}
            htmlFor="tax-rate-kind"
            hint={kinds.find((kind) => kind.value === draft.kind)?.hint}
          >
            <Select value={draft.kind} onValueChange={(next) => set({ kind: next as TaxRateKind, schedule: next === "withholding" ? false : draft.schedule })}>
              <SelectTrigger id="tax-rate-kind" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {kinds.filter((kind) => !bangladesh || kind.value !== "withholding" || withholding).map((kind) => (
                  <SelectItem key={kind.value} value={kind.value} disabled={kind.value === "withholding" && (rate?.groupCount ?? 0) > 0}>
                    {kind.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>

          {fixed ? (
            <Field
              label={tSafe("settings.tax.amountPerUnit", "Amount per unit")}
              htmlFor="tax-rate-amount"
              hint={tSafe(
                "settings.tax.amountPerUnitHint",
                "In the business currency, on each unit sold (each piece, or each kg of an item sold by weight). A discount does not lower it.",
              )}
            >
              <NumberInput
                id="tax-rate-amount"
                className="w-40"
                min={0}
                step={0.0001}
                normalize={roundAmount}
                whenEmpty={0}
                value={draft.amount}
                onValueChange={(next) => set({ amount: next ?? 0 })}
              />
            </Field>
          ) : (
            <Field
              label={tSafe("settings.tax.rate", "Rate")}
              htmlFor="tax-rate-percent"
              hint={tSafe("settings.tax.rateHintMax", "A percentage, from 0 to {max}, with up to {count} decimals. Some duties are above 100%.", {
                count: RATE_DECIMALS,
                max: MAX_TAX_PERCENT,
              })}
            >
              <div className="flex items-center gap-2">
                <NumberInput
                  id="tax-rate-percent"
                  className="w-32"
                  min={0}
                  max={MAX_TAX_PERCENT}
                  step={0.0001}
                  normalize={roundRate}
                  whenEmpty={0}
                  value={draft.rate}
                  onValueChange={(next) => set({ rate: next ?? 0 })}
                />
                <span className="text-muted-foreground text-sm">%</span>
              </div>
            </Field>
          )}

          {rate && rate.kind !== "withholding" && !withholding ? (
            <p
              className={
                rateChanged
                  ? "rounded-lg border border-status-warning-line bg-status-warning-soft p-3 text-xs text-status-warning-ink"
                  : "text-muted-foreground text-xs"
              }
            >
              {rateChanged
                ? tSafe(
                    "settings.tax.rateChangeNote",
                    "From {from} to {to}: new sales and purchases charge the new rate. Sales already made keep the rate they were charged.",
                    {
                      from: fixed ? formatAmount(rate.amount ?? 0, locale) : formatPercent(rate.rate, locale),
                      to: value(draft.rate, draft.amount),
                    },
                  )
                : tSafe(
                    "settings.tax.rateNewSalesOnly",
                    "A changed rate applies to new sales only; sales already made keep the rate they were charged.",
                  )}
            </p>
          ) : null}

          {withholding ? null : (
            <div className="space-y-3 rounded-lg border p-3">
              <SwitchRow
                title={running ? tSafe("settings.tax.scheduleRunningTitle", "A temporary rate is being charged") : tSafe("settings.tax.scheduleTitle", "Change the rate on a date")}
                hint={
                  running
                    ? tSafe("settings.tax.scheduleRunningHint", "{to} until the end of {day}; then {from} again. Move the last day, or switch this off to keep {to} for good.", {
                        to: value(draft.scheduledRate, draft.scheduledAmount),
                        from: value(draft.rate, draft.amount),
                        day: rate?.scheduledUntilDay ? formatDay(rate.scheduledUntilDay, locale) : "",
                      })
                    : tSafe(
                        "settings.tax.scheduleHint",
                        "Set a new rate ahead, like a budget's new VAT rate. It starts on its own at midnight of that day, no need to be awake to change it.",
                      )
                }
                checked={draft.schedule}
                onCheckedChange={(checked) => set({ schedule: checked, ...(running ? { temporary: checked } : {}) })}
              />
              {draft.schedule ? (
                <>
                  {running ? null : (
                    <div className="grid gap-4 sm:grid-cols-2">
                      <Field label={tSafe("settings.tax.scheduleRate", "New rate")} htmlFor="tax-rate-scheduled-percent">
                        {fixed ? (
                          <NumberInput
                            id="tax-rate-scheduled-percent"
                            className="w-32"
                            min={0}
                            step={0.0001}
                            normalize={roundAmount}
                            whenEmpty={0}
                            value={draft.scheduledAmount}
                            onValueChange={(next) => set({ scheduledAmount: next ?? 0 })}
                          />
                        ) : (
                          <div className="flex items-center gap-2">
                            <NumberInput
                              id="tax-rate-scheduled-percent"
                              className="w-32"
                              min={0}
                              max={MAX_TAX_PERCENT}
                              step={0.0001}
                              normalize={roundRate}
                              whenEmpty={0}
                              value={draft.scheduledRate}
                              onValueChange={(next) => set({ scheduledRate: next ?? 0 })}
                            />
                            <span className="text-muted-foreground text-sm">%</span>
                          </div>
                        )}
                      </Field>
                      <Field label={tSafe("settings.tax.scheduleDay", "Starts on")} htmlFor="tax-rate-scheduled-day" required>
                        <DateField
                          id="tax-rate-scheduled-day"
                          value={draft.scheduledDay}
                          onChange={(day) => set({ scheduledDay: day })}
                          disableBefore={tomorrow()}
                          placeholder={tSafe("settings.tax.scheduleDayPlaceholder", "Pick a day")}
                        />
                      </Field>
                    </div>
                  )}
                  {/* G20: a tax holiday — the new rate until a last day, then the rate's own again. */}
                  <label className="flex items-start gap-2 text-sm">
                    <Checkbox
                      checked={draft.temporary}
                      disabled={running}
                      onCheckedChange={(checked) => set({ temporary: checked === true })}
                      aria-label={tSafe("settings.tax.scheduleTemporary", "Only for a while (a tax holiday, a cut for some months)")}
                    />
                    <span>{tSafe("settings.tax.scheduleTemporary", "Only for a while (a tax holiday, a cut for some months)")}</span>
                  </label>
                  {draft.temporary ? (
                    <Field label={tSafe("settings.tax.scheduleUntil", "Last day")} htmlFor="tax-rate-scheduled-until" required>
                      <DateField
                        id="tax-rate-scheduled-until"
                        value={draft.scheduledUntilDay}
                        onChange={(day) => set({ scheduledUntilDay: day })}
                        disableBefore={running ? today() : tomorrow()}
                        placeholder={tSafe("settings.tax.scheduleDayPlaceholder", "Pick a day")}
                      />
                    </Field>
                  ) : null}
                  {!running && draft.scheduledDay ? (
                    <p className="rounded-lg border border-status-info-line bg-status-info-soft p-3 text-xs text-status-info-ink">
                      {draft.temporary && draft.scheduledUntilDay
                        ? tSafe(
                            "settings.tax.scheduleTemporaryNote",
                            "From the start of {day} to the end of {until} (the business's time zone), sales charge {to}; before and after, {from}. Tills switch on their own, offline too.",
                            {
                              day: formatDay(draft.scheduledDay, locale),
                              until: formatDay(draft.scheduledUntilDay, locale),
                              from: value(draft.rate, draft.amount),
                              to: value(draft.scheduledRate, draft.scheduledAmount),
                            },
                          )
                        : tSafe(
                            "settings.tax.scheduleNote",
                            "Until {day}, sales charge {from}. From the start of {day} (the business's time zone), they charge {to}. Tills switch on their own, offline too. Sales made before keep the rate they were charged.",
                            {
                              day: formatDay(draft.scheduledDay, locale),
                              from: value(draft.rate, draft.amount),
                              to: value(draft.scheduledRate, draft.scheduledAmount),
                            },
                          )}
                    </p>
                  ) : null}
                </>
              ) : rate?.scheduledDay && !running ? (
                <p className="text-xs text-status-warning-ink">
                  {tSafe("settings.tax.scheduleWillCancel", "Saving cancels the change set for {day}.", {
                    day: formatDay(rate.scheduledDay, locale),
                  })}
                </p>
              ) : null}
            </div>
          )}

          <Field label={tSafe("settings.tax.descriptionLabel", "Description")} htmlFor="tax-rate-description">
            <Textarea
              id="tax-rate-description"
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
              "settings.tax.rateActiveHint",
              "An inactive rate is not offered for new groups. Groups that already charge it keep charging it.",
            )}
            checked={draft.isActive}
            onCheckedChange={(checked) => set({ isActive: checked })}
          />

          {/* G9: switching off does not stop a group charging it — say so, and offer to take it out. */}
          {switchingOff ? (
            <div className="space-y-2 rounded-lg border border-status-warning-line bg-status-warning-soft p-3 text-xs text-status-warning-ink">
              <p>
                {tSafe(
                  "settings.tax.rateOffWarning",
                  "{count, plural, one {# tax group still charges this rate} other {# tax groups still charge this rate}}. Switching it off only hides it from the pickers: sales keep charging it.",
                  { count: rate?.groupCount ?? 0 },
                )}
              </p>
              <label className="flex items-start gap-2">
                <Checkbox
                  checked={draft.detachFromGroups}
                  onCheckedChange={(checked) => set({ detachFromGroups: checked === true })}
                  aria-label={tSafe("settings.tax.rateOffDetach", "Also take it out of those groups, so sales stop charging it")}
                />
                <span>{tSafe("settings.tax.rateOffDetach", "Also take it out of those groups, so sales stop charging it")}</span>
              </label>
            </div>
          ) : null}
        </form>

        <EditDialogFooter formId="tax-rate-form" saving={saving} onCancel={() => props.onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}
