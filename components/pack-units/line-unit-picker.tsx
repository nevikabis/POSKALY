"use client";

import { useTranslations } from "next-intl";
import { NativeSelect } from "@/components/ui/native-select";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";

/** Posmic CG-37 (D-490): a pack a line may be entered in: its unit's name and symbol, and how many of the item's own unit it holds. */
export interface LineUnitChoice {
  id: string;
  name: string;
  symbol: string;
  factor: number;
}

/**
 * Posmic CG-37 (D-490): the unit a purchase or sale line is entered in: the item's own (stock) unit, or one of its packs (a
 * carton of 24). Shown only for an item that has packs for the document (bought in, for purchasing; sold in, for a sale). The
 * quantity and the price or cost the line takes are the chosen unit's; the server keeps the base unit.
 */
export function LineUnitPicker({
  baseUnit,
  choices,
  value,
  onChange,
  disabled,
  className,
}: {
  baseUnit: { name: string; symbol: string };
  choices: readonly LineUnitChoice[];
  /** The chosen pack's id; null: the item's own unit. */
  value: string | null;
  onChange: (packUnitId: string | null) => void;
  disabled?: boolean;
  className?: string;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  if (choices.length === 0) return null;
  return (
    <NativeSelect
      aria-label={tSafe("catalog.packUnits.lineUnit", "Unit")}
      data-line-unit=""
      className={className ?? "h-8 w-40"}
      value={value ?? ""}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value || null)}
    >
      <option value="">{baseUnit.name}</option>
      {choices.map((choice) => (
        <option key={choice.id} value={choice.id}>
          {tSafe("catalog.packUnits.choice", "{name} of {factor} {unit}", { name: choice.name, factor: choice.factor, unit: baseUnit.symbol })}
        </option>
      ))}
    </NativeSelect>
  );
}
