"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { CashCountPanel, cashCountCheck, type CashCountDraft } from "@/components/pos/cash-count-panel";
import type { CarryOverView, POSRegisterState } from "@/hooks/use-pos-register";
import { quantizeToCurrency } from "@/lib/intl/money";
import type { CashCountLine } from "@/lib/pos/denominations";

/**
 * Opening a shift, as the shift gate and the drawer dialog both ask it: the
 * float (shift R2: counted note by note if the cashier likes), what the last
 * shift left in the drawer (shift R3, G4), and a note (G5), which a float
 * that differs from what was left needs. The float starts from what was
 * left, or from the count once one is typed, until the cashier types it.
 */
export function useShiftOpenForm(params: {
  idPrefix: string;
  label: string;
  denominations: number[];
  currency: string;
  carryOver?: CarryOverView | null;
  /** Shift R6 (G9): Settings → POS's default float (when nothing was left) and the most a drawer opens with without a note; 0 is none. */
  floatLimits?: { defaultFloat: number; maxFloat: number };
  fp: (amount: number) => string;
  disabled?: boolean;
  autoFocus?: boolean;
}) {
  const { idPrefix, label, denominations, currency, carryOver, floatLimits, fp, disabled, autoFocus } = params;
  const t = useTranslations("pos.shiftOpen");
  const tc = useTranslations("pos.cashCount");
  const [typed, setTyped] = React.useState<number | undefined>(undefined);
  const [draft, setDraft] = React.useState<CashCountDraft>({});
  const [note, setNote] = React.useState("");

  const drafted = cashCountCheck(draft, 0, currency);
  const defaultFloat = floatLimits && floatLimits.defaultFloat > 0 ? floatLimits.defaultFloat : undefined;
  const float = typed ?? (drafted.lines ? drafted.total : (carryOver?.cashLeft ?? defaultFloat));
  const count = cashCountCheck(draft, float ?? 0, currency);
  const difference = carryOver ? quantizeToCurrency((float ?? 0) - carryOver.cashLeft, currency) : 0;
  const maxFloat = floatLimits?.maxFloat ?? 0;
  const overMax = maxFloat > 0 && (float ?? 0) > maxFloat;
  const needsNote = (difference !== 0 || overMax) && !note.trim();

  const fields = (
    <>
      <div className="space-y-1.5">
        <label className="text-small font-medium text-muted-foreground" htmlFor={`${idPrefix}-float`}>
          {label}
        </label>
        <NumberInput
          id={`${idPrefix}-float`}
          min={0}
          step={0.01}
          value={float ?? 0}
          whenEmpty={0}
          onValueChange={(next) => setTyped(next)}
          className="h-11 rounded-xl text-base tabular-nums"
          disabled={disabled}
          autoFocus={autoFocus}
        />
        {carryOver ? <p className="text-xs text-muted-foreground">{t("carryOver", { amount: fp(carryOver.cashLeft) })}</p> : null}
      </div>
      <CashCountPanel
        idPrefix={idPrefix}
        denominations={denominations}
        currency={currency}
        draft={draft}
        onDraftChange={setDraft}
        onUseTotal={(total) => setTyped(total)}
        fp={fp}
        disabled={disabled}
      />
      {count.mismatch ? <p className="text-xs text-destructive">{tc("mismatch", { total: fp(count.total) })}</p> : null}
      {difference !== 0 ? (
        <p className="rounded-lg bg-status-warning/10 px-3 py-2 text-xs text-status-warning-ink">
          {difference > 0 ? t("more", { amount: fp(difference) }) : t("less", { amount: fp(-difference) })}
        </p>
      ) : null}
      {overMax ? <p className="rounded-lg bg-status-warning/10 px-3 py-2 text-xs text-status-warning-ink">{t("overMax", { amount: fp(maxFloat) })}</p> : null}
      <div className="space-y-1.5">
        <label className="text-small font-medium text-muted-foreground" htmlFor={`${idPrefix}-note`}>
          {t("note")}
        </label>
        <Input
          id={`${idPrefix}-note`}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          placeholder={t("notePlaceholder")}
          className="h-11 rounded-xl"
          maxLength={1000}
          disabled={disabled}
          aria-invalid={needsNote || undefined}
        />
      </div>
    </>
  );

  return {
    fields,
    /** The float agrees with its count, and a difference from what was left has its reason. */
    ready: !count.mismatch && !needsNote,
    reset: () => {
      setTyped(undefined);
      setDraft({});
      setNote("");
    },
    /** Opens the drawer with what was entered; the count and the note go only when there are some. */
    submit: (open: POSRegisterState["open"]) => openShift(open, float ?? 0, count.lines, note.trim()),
  };
}

function openShift(open: POSRegisterState["open"], float: number, lines: CashCountLine[] | null, note: string) {
  if (note) return open(float, lines, note);
  if (lines) return open(float, lines);
  return open(float);
}
