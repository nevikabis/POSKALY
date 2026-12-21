"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Check } from "@/components/icons/i/check";
import { X } from "@/components/icons/i/x";
import { modifiedUnitPrice } from "@/lib/pos/restaurant/modifier-price";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useModalFocus } from "@/hooks/use-modal-focus";
import type { POSCartModifier, POSModifierGroup } from "@/lib/pos/pos-types";

/**
 * RST2 (D-326): the options a product offers, asked before its line goes on the cart. Each group
 * says how few and how many it takes; a group of at most one is chosen like a radio. The price shown
 * is the till's and the server's one sum (`modifiedUnitPrice`): the product's price for this customer
 * plus the options' changes. "Add" waits until every required group is answered.
 */
interface ModifierPickerDialogProps {
  open: boolean;
  /** "Burger" or "T-shirt · Red". */
  itemName: string;
  groups: readonly POSModifierGroup[];
  /** The product's price for the customer at the counter, before options. */
  basePrice: number;
  currency: string;
  formatPrice: (amount: number) => string;
  onCancel: () => void;
  onConfirm: (chosen: POSCartModifier[]) => void;
  /** rst-t1: the options already on the line, when its options are changed; absent for a new line. */
  initial?: readonly string[];
  /** rst-t1: the confirm button's words ("Update" when changing a line). */
  confirmLabel?: string;
}

export function ModifierPickerDialog({ open, itemName, groups, basePrice, currency, formatPrice, onCancel, onConfirm, initial, confirmLabel }: ModifierPickerDialogProps) {
  const modalRef = useModalFocus<HTMLDivElement>(onCancel);
  const t = useTranslations("pos.modifiers");
  const [picked, setPicked] = React.useState<ReadonlyMap<string, readonly string[]>>(new Map());

  // A fresh choice each time it opens: a single-choice required group starts on its first option.
  React.useEffect(() => {
    if (!open) return;
    setPicked(
      new Map(
        groups.map((group) => {
          const had = initial?.filter((id) => group.options.some((option) => option.id === id));
          if (initial) return [group.id, had ?? []];
          return [group.id, group.minSelect >= 1 && group.maxSelect === 1 && group.options[0] ? [group.options[0].id] : []];
        }),
      ),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a fresh choice on open, from the line as it was then
  }, [open, groups]);

  const toggle = (group: POSModifierGroup, optionId: string) => {
    setPicked((current) => {
      const now = current.get(group.id) ?? [];
      const next = new Map(current);
      if (now.includes(optionId)) {
        next.set(group.id, now.filter((id) => id !== optionId));
      } else if (group.maxSelect === 1) {
        next.set(group.id, [optionId]);
      } else if (group.maxSelect === null || now.length < group.maxSelect) {
        next.set(group.id, [...now, optionId]);
      }
      return next;
    });
  };

  const chosen: POSCartModifier[] = groups.flatMap((group) =>
    (picked.get(group.id) ?? []).map((optionId) => {
      const option = group.options.find((candidate) => candidate.id === optionId)!;
      return { optionId, groupId: group.id, group: group.name, name: option.name, priceDelta: option.priceDelta };
    }),
  );
  const missing = groups.find((group) => (picked.get(group.id)?.length ?? 0) < group.minSelect);
  const price = modifiedUnitPrice(basePrice, chosen.map((choice) => choice.priceDelta), currency);

  if (!open) return null;

  const rule = (group: POSModifierGroup) => {
    if (group.minSelect >= 1 && group.maxSelect === 1) return t("chooseOne");
    if (group.minSelect >= 1) return t("chooseAtLeast", { count: group.minSelect });
    if (group.maxSelect !== null) return t("chooseUpTo", { count: group.maxSelect });
    return t("optional");
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4 backdrop-blur-[2px] animate-in fade-in duration-200"
      onClick={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-label={t("title", { name: itemName })}
        className="bg-popover flex max-h-[90vh] w-full max-w-lg flex-col rounded-sheet border border-border shadow-e3 animate-in zoom-in-95 slide-in-from-bottom-2 duration-300"
      >
        <div className="flex items-start justify-between border-b px-5 py-4">
          <div className="min-w-0 flex-1 pe-2">
            <h2 className="text-title-3 text-foreground">{t("title", { name: itemName })}</h2>
            <p className="text-xs text-muted-foreground">{t("subtitle")}</p>
          </div>
          <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0 rounded-full" onClick={onCancel} aria-label={t("cancel")}>
            <X className="h-4 w-4" />
          </Button>
        </div>
        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          {groups.map((group) => {
            const selected = picked.get(group.id) ?? [];
            return (
              <section key={group.id} aria-labelledby={`modifier-group-${group.id}`}>
                <div className="mb-2 flex items-baseline justify-between gap-2">
                  <h3 id={`modifier-group-${group.id}`} className="text-sm font-semibold">
                    {group.name}
                  </h3>
                  <span className={cn("text-xs", group.minSelect > 0 ? "font-medium text-action-ink" : "text-muted-foreground")}>{rule(group)}</span>
                </div>
                <div role={group.maxSelect === 1 ? "radiogroup" : "group"} aria-labelledby={`modifier-group-${group.id}`} className="grid grid-cols-2 gap-2">
                  {group.options.map((option) => {
                    const on = selected.includes(option.id);
                    return (
                      <button
                        key={option.id}
                        type="button"
                        role={group.maxSelect === 1 ? "radio" : "checkbox"}
                        aria-checked={on}
                        onClick={() => toggle(group, option.id)}
                        className={cn(
                          "flex items-center justify-between gap-2 rounded-control border border-border px-3 py-2.5 text-start text-body transition-colors",
                          on ? "border-action bg-action-soft font-medium text-action-ink" : "hover:bg-subtle",
                        )}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          {on ? <span aria-hidden className="flex size-4 shrink-0 items-center justify-center rounded-full bg-card text-foreground ring-2 ring-action"><Check className="size-3" /></span> : <span className="h-4 w-4 shrink-0" aria-hidden />}
                          <span className="truncate">{option.name}</span>
                        </span>
                        {option.priceDelta !== 0 ? (
                          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                            {option.priceDelta > 0 ? "+" : "−"}
                            {formatPrice(Math.abs(option.priceDelta))}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
        <div className="flex items-center justify-between gap-3 border-t px-5 py-4">
          <p className="text-sm text-muted-foreground" aria-live="polite">
            {missing ? t("missing", { name: missing.name }) : t("each", { price: formatPrice(price) })}
          </p>
          <div className="flex gap-2">
            <Button variant="quiet" onClick={onCancel}>
              {t("cancel")}
            </Button>
            <Button variant="strong" disabled={Boolean(missing)} onClick={() => onConfirm(chosen)}>
              {confirmLabel ?? t("add")}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
