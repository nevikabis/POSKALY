"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { MAX_UNIT_DECIMALS, clampDecimals, decimalsExample } from "./unit-format";
import type { UnitItem } from "./types";

interface Draft {
  name: string;
  symbol: string;
  decimals: number;
  isActive: boolean;
}

/**
 * Add or edit one unit. It edits a copy and saves straight to the API; mount
 * it with a `key` per opening so each one starts from that unit.
 *
 * While products use the unit its decimals can only grow (the server refuses
 * fewer), so the field starts at the saved value then.
 */
export function UnitDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The unit being edited; null adds one. */
  unit: UnitItem | null;
  onSaved: (unit: UnitItem) => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const { unit } = props;
  const [draft, setDraft] = useState<Draft>(() => ({
    name: unit?.name ?? "",
    symbol: unit?.symbol ?? "",
    decimals: unit?.decimals ?? 0,
    isActive: unit?.isActive ?? true,
  }));
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }));

  const locked = Boolean(unit && unit.productCount > 0);
  const minDecimals = locked && unit ? unit.decimals : 0;
  const example = decimalsExample(draft.decimals, locale);
  const symbol = draft.symbol.trim();

  const save = async () => {
    const name = draft.name.trim();
    if (!name || !symbol) {
      toast.error(tSafe("catalog.units.nameSymbolRequired", "Give the unit a name and a symbol"));
      return;
    }
    const body = { name, symbol, decimals: clampDecimals(draft.decimals), isActive: draft.isActive };
    setSaving(true);
    try {
      // An edit sends every field, so it is pinned to the version read: someone
      // else's save meanwhile answers 412 instead of being overwritten.
      const version = unit?.updatedAt ? new Date(unit.updatedAt).getTime() : undefined;
      const saved = unit
        ? await apiClient.put<{ unit: UnitItem }>(`/api/units/${unit._id}`, version === undefined ? body : { ...body, version })
        : await apiClient.post<{ unit: UnitItem }>("/api/units", body);
      toast.success(
        unit
          ? tSafe("catalog.units.updated", "Unit updated")
          : tSafe("catalog.units.created", "Unit added"),
      );
      props.onSaved(saved.unit);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("catalog.units.saveFailed", "The unit was not saved")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={props.open} onOpenChange={(open) => (saving ? undefined : props.onOpenChange(open))}>
      <DialogContent className="grid-cols-1 gap-0 p-0 sm:max-w-lg">
        <DialogHeader className="border-b pt-5 pe-12 pb-4 ps-6 text-start sm:text-start">
          <DialogTitle>
            {unit
              ? tSafe("catalog.units.dialogTitleEdit", "Edit unit")
              : tSafe("catalog.units.dialogTitleNew", "Add unit")}
          </DialogTitle>
          <DialogDescription>
            {tSafe("catalog.units.dialogHint", "How a product is counted, weighed or measured at the POS and on purchases.")}
          </DialogDescription>
        </DialogHeader>

        <form
          id="unit-form"
          className="max-h-[70vh] min-w-0 space-y-5 overflow-y-auto px-6 py-5"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_8rem]">
            <div className="space-y-1.5">
              <label htmlFor="unit-name" className="text-sm font-medium">
                {tSafe("catalog.units.name", "Name")}
              </label>
              <Input
                id="unit-name"
                value={draft.name}
                maxLength={50}
                autoFocus
                placeholder={tSafe("catalog.units.namePlaceholder", "e.g. Kilogram")}
                onChange={(event) => set({ name: event.target.value })}
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="unit-symbol" className="text-sm font-medium">
                {tSafe("catalog.units.symbol", "Symbol")}
              </label>
              <Input
                id="unit-symbol"
                value={draft.symbol}
                maxLength={10}
                placeholder={tSafe("catalog.units.symbolPlaceholder", "e.g. kg")}
                onChange={(event) => set({ symbol: event.target.value })}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="unit-decimals" className="text-sm font-medium">
              {tSafe("catalog.units.decimals", "Decimals")}
            </label>
            <div className="flex flex-wrap items-center gap-3">
              <NumberInput
                id="unit-decimals"
                className="w-24"
                min={minDecimals}
                max={MAX_UNIT_DECIMALS}
                step={1}
                normalize={Math.trunc}
                whenEmpty="keep"
                value={draft.decimals}
                onValueChange={(next) => {
                  if (next !== undefined) set({ decimals: clampDecimals(next) });
                }}
              />
              <span className="rounded-md bg-muted px-2.5 py-1 font-mono text-sm tabular-nums" aria-live="polite">
                {symbol ? `${example} ${symbol}` : example}
              </span>
            </div>
            <p className="text-muted-foreground text-xs">
              {draft.decimals === 0
                ? tSafe("catalog.units.decimalsWhole", "Whole numbers only: 1, 2, 3. Right for things you count, like pieces or boxes.")
                : tSafe("catalog.units.decimalsHint", "Quantities look like {example}: up to {count} after the decimal point.", {
                    count: draft.decimals,
                    example,
                  })}
            </p>
            {locked ? (
              <p className="text-xs text-status-warning-ink">
                {tSafe("catalog.units.decimalsLocked", "Products use this unit, so its decimals can grow but never shrink.")}
              </p>
            ) : null}
          </div>

          <label className="flex cursor-pointer items-center gap-4 rounded-xl border p-3.5">
            <span className="min-w-0 flex-1 space-y-0.5">
              <span className="block text-sm font-medium">{tSafe("catalog.units.active", "Active")}</span>
              <span className="text-muted-foreground block text-xs">
                {tSafe("catalog.units.activeHint", "Inactive units stay on the products that use them but are not offered for new ones.")}
              </span>
            </span>
            <Switch
              checked={draft.isActive}
              aria-label={tSafe("catalog.units.active", "Active")}
              onCheckedChange={(checked) => set({ isActive: checked })}
            />
          </label>
        </form>

        <DialogFooter className="flex-row items-center justify-end gap-2 border-t px-6 py-4">
          <Button type="button" variant="outline" disabled={saving} onClick={() => props.onOpenChange(false)}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button type="submit" form="unit-form" disabled={saving}>
            {saving ? <Loader2 className="size-4 animate-spin" /> : null}
            {tSafe("common.save", "Save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
