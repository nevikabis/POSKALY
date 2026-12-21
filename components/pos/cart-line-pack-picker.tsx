"use client";

import { useTranslations } from "next-intl";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import type { POSCartItem } from "@/lib/pos/pos-types";

/** The item's own unit in the select (a select item cannot have an empty value). */
const OWN_UNIT = "own-unit";

/**
 * Posmic CG-37 (D-490): the unit a till's cart line is sold in, for an item sold in packs (a carton of 24): its own unit or one
 * of its packs. Changing it re-prices the line as the server will (`cartWithLinePack`) and sets it to one of the new unit.
 */
export function CartLinePackPicker({ item, onChange, disabled }: { item: POSCartItem; onChange: (packId: string | null) => void; disabled?: boolean }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const packing = item.packing;
  if (!packing || packing.choices.length === 0) return null;
  return (
    <Select value={item.pack?.id ?? OWN_UNIT} disabled={disabled} onValueChange={(next) => onChange(next === OWN_UNIT ? null : next)}>
      <SelectTrigger size="sm" aria-label={tSafe("pos.packs.unit", "Sold in")} className="mt-1.5 w-full max-w-64 rounded-full text-small font-medium" data-line-pack={item.id}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={OWN_UNIT}>{packing.unit.name}</SelectItem>
        {packing.choices.map((pack) => (
          <SelectItem key={pack.id} value={pack.id}>
            {tSafe("pos.packs.option", "{name} of {factor} {unit}", { name: pack.name, factor: pack.factor, unit: packing.unit.symbol })}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
