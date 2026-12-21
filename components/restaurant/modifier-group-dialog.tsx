"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowDown } from "@/components/icons/i/arrow-down";
import { ArrowUp } from "@/components/icons/i/arrow-up";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { CurrencyInput } from "@/components/ui/currency-input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { Switch } from "@/components/ui/switch";
import { useCurrency } from "@/providers/currency-provider";
import { describeApiError } from "@/lib/api/client";
import { restaurantApi } from "@/lib/restaurant/restaurant-client";
import { RESTAURANT_LIMITS } from "@/lib/restaurant/restaurant-values";
import { draftOfGroup, emptyOption, groupBodyOf, groupProblems, moveOption, offeredCount, type GroupDraft, type OptionDraft } from "@/lib/restaurant/modifier-draft";
import type { ModifierGroup } from "@/lib/restaurant/restaurant-view";
import { cn } from "@/lib/utils";

/**
 * RST5 (D-330): making a modifier group or changing one: its name, how many options a line takes (the
 * fewest, 1 or more making it required, and the most, or no limit), and its options in order with what each
 * adds to a unit's price (negative takes off; empty is no change). An option the group has is switched off
 * rather than removed (a sale may name it); a new one may be removed before saving. The rules are said
 * while typing; the server's refusal (a name another group has) is said here too.
 */
export function ModifierGroupDialog({
  open,
  onOpenChange,
  group,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The group to change; null to make one. */
  group: ModifierGroup | null;
  onSaved: (group: ModifierGroup) => void;
}) {
  const t = useTranslations("restaurant.modifiers.dialog");
  const tProblem = useTranslations("restaurant.modifiers.problems");
  const tc = useTranslations("common");
  const { currency } = useCurrency();
  const [draft, setDraft] = useState<GroupDraft>(() => draftOfGroup(group));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /** Problems are said once the person tried to save, or for a field they left. */
  const [tried, setTried] = useState(false);

  useEffect(() => {
    if (!open) return;
    setDraft(draftOfGroup(group));
    setBusy(false);
    setProblem(null);
    setTried(false);
  }, [open, group]);

  const problems = useMemo(() => groupProblems(draft), [draft]);
  const valid = Object.keys(problems).length === 0;
  const shown = (field: string) => (tried && problems[field] ? tProblem(problems[field]!, { max: RESTAURANT_LIMITS.optionsPerGroup, offered: offeredCount(draft) }) : null);

  const set = (change: Partial<GroupDraft>) => setDraft((current) => ({ ...current, ...change }));
  const setOption = (key: string, change: Partial<OptionDraft>) => setDraft((current) => ({ ...current, options: current.options.map((option) => (option.key === key ? { ...option, ...change } : option)) }));

  async function submit() {
    setTried(true);
    if (busy || !valid) return;
    setBusy(true);
    setProblem(null);
    try {
      const body = groupBodyOf(draft);
      const saved = group
        ? await restaurantApi.updateModifierGroup(group.id, body)
        : await restaurantApi.createModifierGroup(body);
      onOpenChange(false);
      onSaved(saved);
    } catch (error) {
      setBusy(false);
      setProblem(describeApiError(error, t("failed")));
    }
  }

  const noLimit = draft.maxSelect === null;

  return (
    <Dialog open={open} onOpenChange={(next) => (busy ? undefined : onOpenChange(next))}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl" data-modifier-dialog={group ? "edit" : "add"}>
        <DialogHeader>
          <DialogTitle>{group ? t("editTitle", { name: group.name }) : t("addTitle")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-5"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="group-name" required>{t("name")}</Label>
            <Input id="group-name" value={draft.name} maxLength={RESTAURANT_LIMITS.groupName} placeholder={t("namePlaceholder")} onChange={(event) => set({ name: event.target.value })} disabled={busy} autoComplete="off" aria-invalid={Boolean(shown("name"))} />
            <FieldProblem text={shown("name")} />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="group-min">{t("minSelect")}</Label>
              <NumberInput id="group-min" min={0} max={RESTAURANT_LIMITS.select} whenEmpty={0} normalize={Math.trunc} value={draft.minSelect} onValueChange={(value) => set({ minSelect: value ?? 0 })} disabled={busy} aria-invalid={Boolean(shown("minSelect"))} />
              <p className="text-caption text-ink-3">{draft.minSelect > 0 ? t("required") : t("optional")}</p>
              <FieldProblem text={shown("minSelect")} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="group-max">{t("maxSelect")}</Label>
              <NumberInput id="group-max" min={1} max={RESTAURANT_LIMITS.select} whenEmpty="keep" normalize={Math.trunc} value={draft.maxSelect ?? undefined} onValueChange={(value) => value !== undefined && set({ maxSelect: value })} disabled={busy || noLimit} aria-invalid={Boolean(shown("maxSelect"))} />
              <label className="flex items-center gap-2 text-caption text-ink-3">
                <Checkbox checked={noLimit} onCheckedChange={(checked) => set({ maxSelect: checked === true ? null : Math.max(1, draft.minSelect) })} disabled={busy} />
                {t("noLimit")}
              </label>
              <FieldProblem text={shown("maxSelect")} />
            </div>
          </div>

          <fieldset className="space-y-2">
            <legend className="text-small font-medium">{t("options")}</legend>
            <p className="text-caption text-ink-3">{t("optionsHint")}</p>
            <ul className="space-y-2">
              {draft.options.map((option, index) => {
                const nameProblem = shown(`options.${option.key}.name`);
                const priceProblem = shown(`options.${option.key}.priceDelta`);
                return (
                  <li key={option.key} className={cn("rounded-control border p-2", option.isActive ? null : "bg-subtle")} data-option-row={option.name || index}>
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="flex flex-col">
                        <Button type="button" size="icon" variant="quiet" className="size-6" aria-label={t("moveUp")} disabled={busy || index === 0} onClick={() => set({ options: moveOption(draft.options, index, index - 1) })}>
                          <ArrowUp className="size-3.5" />
                        </Button>
                        <Button type="button" size="icon" variant="quiet" className="size-6" aria-label={t("moveDown")} disabled={busy || index === draft.options.length - 1} onClick={() => set({ options: moveOption(draft.options, index, index + 1) })}>
                          <ArrowDown className="size-3.5" />
                        </Button>
                      </div>
                      <Input
                        className="min-w-36 flex-1"
                        value={option.name}
                        maxLength={RESTAURANT_LIMITS.optionName}
                        placeholder={t("optionName")}
                        aria-label={t("optionName")}
                        aria-invalid={Boolean(nameProblem)}
                        onChange={(event) => setOption(option.key, { name: event.target.value })}
                        disabled={busy}
                      />
                      <CurrencyInput
                        className="w-36"
                        type="text"
                        inputMode="decimal"
                        currencySymbol={currency.symbol}
                        value={option.priceDelta}
                        placeholder="0"
                        aria-label={t("priceDelta")}
                        aria-invalid={Boolean(priceProblem)}
                        onChange={(event) => setOption(option.key, { priceDelta: event.target.value.replace(/[^\d.-]/g, "") })}
                        disabled={busy}
                      />
                      {option.id ? (
                        <label className="flex items-center gap-2 text-caption">
                          <Switch checked={option.isActive} onCheckedChange={(value) => setOption(option.key, { isActive: value })} disabled={busy} aria-label={t("optionActive")} />
                          <span className="text-ink-3">{option.isActive ? t("on") : t("off")}</span>
                        </label>
                      ) : (
                        <Button type="button" size="icon" variant="quiet" aria-label={t("removeOption")} disabled={busy} onClick={() => set({ options: draft.options.filter((each) => each.key !== option.key) })}>
                          <Trash2 className="size-4" />
                        </Button>
                      )}
                    </div>
                    <FieldProblem text={nameProblem ?? priceProblem} />
                  </li>
                );
              })}
            </ul>
            <FieldProblem text={shown("options")} />
            <Button type="button" size="sm" variant="secondary" onClick={() => set({ options: [...draft.options, emptyOption()] })} disabled={busy || draft.options.length >= RESTAURANT_LIMITS.optionsPerGroup}>
              <Plus className="size-4" />
              {t("addOption")}
            </Button>
          </fieldset>

          {group ? (
            <div className="flex items-start justify-between gap-4 rounded-control border p-3">
              <div>
                <Label htmlFor="group-active">{t("active")}</Label>
                <p className="mt-1 text-caption text-ink-3">{t("activeHint")}</p>
              </div>
              <Switch id="group-active" checked={draft.isActive} onCheckedChange={(value) => set({ isActive: value })} disabled={busy} />
            </div>
          ) : null}

          {problem ? (
            <p role="alert" className="rounded-control border border-status-danger-line bg-status-danger-soft px-3 py-2 text-small text-status-danger-ink" data-modifier-problem="">
              {problem}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)} disabled={busy}>
              {tc("cancel")}
            </Button>
            <Button type="submit" disabled={busy || (tried && !valid)}>
              {busy ? <Loader2 className="size-4 animate-spin" /> : null}
              {group ? tc("save") : t("create")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function FieldProblem({ text }: { text: string | null }) {
  return text ? <p className="text-caption text-status-danger-ink">{text}</p> : null;
}
