"use client";

import { useEffect, useState } from "react";
import { Minus } from "@/components/icons/i/minus";
import { Plus } from "@/components/icons/i/plus";
import { Printer } from "@/components/icons/i/printer";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { lineDetail, lineStageOf, leavesSomething, type PickedQty, type TillTabLine as TabLine } from "@/lib/pos/restaurant/tab-order";
import { cn } from "@/lib/utils";

/** Dialogs are sheets on a phone: pinned to the bottom edge, with a handle. */
const PHONE_SHEET = "max-sm:top-auto max-sm:bottom-0 max-sm:max-w-full max-sm:translate-y-0 max-sm:rounded-b-none";

/** D4.23: the reasons offered, in the order shown; `other` opens a text. */
export const VOID_REASONS = ["changedMind", "mistake", "kitchen", "other"] as const;
export type VoidReason = (typeof VOID_REASONS)[number];

/** The reason chosen and, for Other, what was typed. */
export interface ReasonState {
  chip: VoidReason | null;
  text: string;
}

export const NO_REASON: ReasonState = { chip: null, text: "" };

/** The words of a reason as they go to the server (the chip's words, or the Other text); null while none is given. */
export function reasonWords(state: ReasonState, word: (chip: Exclude<VoidReason, "other">) => string): string | null {
  if (!state.chip) return null;
  if (state.chip === "other") return state.text.trim() || null;
  return word(state.chip);
}

/**
 * D4.23: four toggles, one choice (the filter-chip look), and for Other a text to say why. Used by the void list and by
 * Cancel order (D4.33).
 */
export function ReasonChips({ state, onChange, disabled, idPrefix }: { state: ReasonState; onChange: (next: ReasonState) => void; disabled?: boolean; idPrefix: string }) {
  const rt = useTranslations("restaurant.till.rt");
  return (
    <div className="space-y-2">
      <p id={`${idPrefix}-reason`} className="text-small font-medium text-ink-2">
        {rt("void.reason")}
      </p>
      <div className="flex flex-wrap gap-2" role="group" aria-labelledby={`${idPrefix}-reason`}>
        {VOID_REASONS.map((chip) => {
          const on = state.chip === chip;
          return (
            <Button
              key={chip}
              type="button"
              variant="secondary"
              size="lg"
              disabled={disabled}
              aria-pressed={on}
              className={cn("px-4 text-small", on && "border-2 border-action-ink bg-action-soft")}
              onClick={() => onChange({ ...state, chip })}
              data-rt-void-reason={chip}
            >
              {rt(`void.${chip}`)}
            </Button>
          );
        })}
      </div>
      {state.chip === "other" ? (
        <Textarea
          aria-label={rt("void.sayWhy")}
          placeholder={rt("void.sayWhy")}
          value={state.text}
          maxLength={500}
          rows={2}
          disabled={disabled}
          autoFocus
          onChange={(event) => onChange({ ...state, text: event.target.value })}
          data-rt-void-reason-text=""
        />
      ) : null}
    </div>
  );
}

/**
 * RST6 (D-335): choosing items of a tab, how many of each: to void them (an item the kitchen has takes a reason,
 * and the right to void or a colleague's PIN, which the till asks for when the server says so), or to split them
 * off into a tab of their own (a bill split by items, D-324), which must leave something on this one.
 * Restaurant till redesign (D4.23): the items as rows with a check, a "How many" stepper for a checked line of more
 * than one, and for a void the four reason chips. `formatPrice` (optional) shows each line's amount at its end.
 */
export function PickLinesDialog({
  mode,
  lines,
  busy,
  onCancel,
  onConfirm,
  formatPrice,
}: {
  mode: "void" | "split" | null;
  lines: readonly TabLine[];
  busy: boolean;
  onCancel: () => void;
  onConfirm: (picked: PickedQty[], extra: { reason: string | null; label: string | null }) => void;
  /** Money as the till writes it; absent, a line shows no amount. */
  formatPrice?: (amount: number) => string;
}) {
  const t = useTranslations("restaurant.till.pick");
  const rt = useTranslations("restaurant.till.rt");
  const [picked, setPicked] = useState<Map<string, number>>(new Map());
  const [reason, setReason] = useState<ReasonState>(NO_REASON);
  const [label, setLabel] = useState("");

  useEffect(() => {
    if (!mode) return;
    setPicked(new Map());
    setReason(NO_REASON);
    setLabel("");
  }, [mode]);

  if (!mode) return null;
  const list: PickedQty[] = [...picked.entries()].filter(([, qty]) => qty > 0).map(([lineId, qty]) => ({ lineId, qty }));
  const count = list.reduce((sum, entry) => sum + entry.qty, 0);
  const needsReason = mode === "void" && list.some((entry) => lines.find((line) => line.id === entry.lineId)?.status === "sent");
  const reasonText = reasonWords(reason, (chip) => rt(`void.${chip}`));
  const valid = list.length > 0 && (!needsReason || reasonText !== null) && (mode !== "split" || leavesSomething(list, lines));
  const setQty = (line: TabLine, qty: number) =>
    setPicked((current) => {
      const next = new Map(current);
      next.set(line.id, Math.max(0, Math.min(Number(line.qty), qty)));
      return next;
    });

  return (
    <Dialog open onOpenChange={(open) => (!open && !busy ? onCancel() : undefined)}>
      <DialogContent className={cn("max-h-[90dvh] gap-4 overflow-y-auto sm:max-w-[520px]", PHONE_SHEET)} data-pick-lines={mode}>
        <span aria-hidden className="mx-auto -mt-2 h-1 w-10 rounded-full bg-border-strong sm:hidden" />
        <DialogHeader>
          <DialogTitle>{mode === "void" ? t("voidTitle") : t("splitTitle")}</DialogTitle>
          <DialogDescription>{mode === "void" ? t("voidDescription") : t("splitDescription")}</DialogDescription>
        </DialogHeader>
        <ul className="divide-y divide-border">
          {lines.map((line) => {
            const qty = picked.get(line.id) ?? 0;
            const whole = Number(line.qty);
            const detail = lineDetail(line);
            const on = qty > 0;
            return (
              <li key={line.id} className="py-2" data-pick-line={line.name}>
                <div className="flex min-h-14 items-center gap-3">
                  <Checkbox checked={on} disabled={busy} aria-label={line.name} onCheckedChange={(value) => setQty(line, value === true ? whole : 0)} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-body font-medium text-foreground">
                      {`${whole} × ${line.name}`}
                    </p>
                    {detail || lineStageOf(line) ? (
                      <p className="truncate text-caption text-ink-3">
                        {lineStageOf(line) ? t(lineStageOf(line)!) : null}
                        {lineStageOf(line) && detail ? " · " : null}
                        {detail}
                      </p>
                    ) : null}
                  </div>
                  {formatPrice ? <span className="text-small font-semibold tabular-nums">{formatPrice(Number(line.amount))}</span> : null}
                </div>
                {on && whole > 1 ? (
                  <div className="flex items-center justify-between ps-9 pt-1">
                    <span className="text-small text-ink-2">{rt("void.howMany")}</span>
                    <div className="flex items-center gap-2">
                      <Button type="button" size="icon-lg" variant="secondary" className="size-11" aria-label={t("less", { name: line.name })} disabled={busy || qty <= 0} onClick={() => setQty(line, qty - 1)}>
                        <Minus className="size-4" />
                      </Button>
                      <span className="w-8 text-center text-body font-semibold tabular-nums">{qty}</span>
                      <Button type="button" size="icon-lg" variant="secondary" className="size-11" aria-label={t("moreOf", { name: line.name })} disabled={busy || qty >= whole} onClick={() => setQty(line, qty + 1)}>
                        <Plus className="size-4" />
                      </Button>
                    </div>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
        {mode === "void" ? (
          <>
            <ReasonChips state={reason} onChange={setReason} disabled={busy} idPrefix="void" />
            {needsReason ? (
              <p className="flex items-center gap-2 text-caption text-ink-3">
                <Printer aria-hidden className="size-4 shrink-0" />
                {rt("void.slipNote")}
              </p>
            ) : null}
          </>
        ) : (
          <div className="space-y-1.5">
            <Label htmlFor="split-label">{t("splitLabel")}</Label>
            <Input id="split-label" className="h-11" value={label} maxLength={60} placeholder={t("splitLabelPlaceholder")} onChange={(event) => setLabel(event.target.value)} disabled={busy} />
            {list.length > 0 && !leavesSomething(list, lines) ? <p className="text-caption text-status-danger-ink">{t("splitAll")}</p> : null}
          </div>
        )}
        <DialogFooter className="gap-2 sm:flex-wrap sm:items-center">
          {mode === "void" && needsReason && reasonText === null ? <p className="text-caption text-ink-3 sm:order-last sm:basis-full sm:text-end">{rt("void.needReason")}</p> : null}
          <Button type="button" variant="secondary" size="lg" onClick={onCancel} disabled={busy}>
            {rt("common.cancel")}
          </Button>
          <Button
            type="button"
            size="lg"
            variant={mode === "void" ? "destructive" : "strong"}
            disabled={!valid}
            loading={busy}
            onClick={() => onConfirm(list, { reason: reasonText, label: label.trim() || null })}
            data-confirm-pick=""
          >
            {mode === "void" ? rt("void.confirm", { count }) : rt("split.confirm", { count })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
