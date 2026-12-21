"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/restaurant/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { TierMatrix, type Tier as MatrixTier, type TierColumn } from "@/components/patterns/tier-matrix";
import { decimalsOf, money, num, symbolOf, type Tier } from "./pl-api";
import { usePlText } from "./pl-text";

const newId = () => `tier_${Math.random().toString(36).slice(2, 10)}`;
const COLUMN = "list";

/** The server's tiers as the matrix holds them; a percent-off tier shows the price it works out to from the shelf price. */
export function matrixTiersOf(tiers: Tier[], basePrice: string, decimals: number): MatrixTier[] {
  return tiers.map((tier) => ({
    id: newId(),
    minQty: tier.minQty,
    prices: { [COLUMN]: tier.price ?? (tier.percentOff ? (num(basePrice) * (1 - num(tier.percentOff) / 100)).toFixed(decimals) : null) },
  }));
}

/** The matrix's tiers as the route takes them: ascending, each with a price. */
export function tiersOfMatrix(tiers: MatrixTier[]): Tier[] {
  return [...tiers]
    .filter((tier) => tier.minQty !== "" && tier.prices[COLUMN])
    .sort((a, b) => num(a.minQty) - num(b.minQty))
    .map((tier) => ({ minQty: tier.minQty, price: tier.prices[COLUMN] as string, percentOff: null }));
}

/**
 * CG3 W3-T12 (COM-PL3 Tiers; COM-PL5): Sheet 640 "Quantity prices · {product}": the base price, then K7 `TierMatrix`
 * with one column (this list, its currency). Save sends the tiers whole; a refusal from the server shows under its cell.
 */
export function TiersSheet({
  open,
  onOpenChange,
  productName,
  basePrice,
  listName,
  currency,
  unit,
  tiers,
  readOnly,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  productName: string;
  basePrice: string;
  listName: string;
  currency: string;
  unit?: string;
  tiers: Tier[];
  readOnly: boolean;
  /** Saves the tiers; throws a message to show under the matrix. */
  onSave: (tiers: Tier[]) => Promise<void>;
}) {
  const pt = usePlText();
  const decimals = decimalsOf(currency);
  const [draft, setDraft] = useState<MatrixTier[]>([]);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    const start = matrixTiersOf(tiers, basePrice, decimals);
    setDraft(start.length ? start : [{ id: newId(), minQty: "1", prices: { [COLUMN]: basePrice } }]);
    setProblem(null);
  }, [open, tiers, basePrice, decimals]);

  const columns: TierColumn[] = [{ id: COLUMN, label: listName, currency, symbol: symbolOf(currency), decimals }];

  const save = async () => {
    setSaving(true);
    setProblem(null);
    try {
      await onSave(tiersOfMatrix(draft));
      onOpenChange(false);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : pt("common.saveFailed", "This was not saved."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full sm:max-w-[640px]">
        <SheetHeader>
          <SheetTitle>{pt("tiers.title", "Quantity prices · {product}", { product: productName })}</SheetTitle>
          <SheetDescription>{pt("tiers.base", "Base price {price}", { price: money(basePrice, currency) })}</SheetDescription>
        </SheetHeader>
        <div className="flex-1 overflow-y-auto px-4">
          <TierMatrix columns={columns} tiers={draft} unit={unit} onChange={setDraft} readOnly={readOnly} />
          {problem ? (
            <p role="alert" className="mt-3 text-small text-status-danger-ink">
              {problem}
            </p>
          ) : null}
        </div>
        <SheetFooter className="flex-row justify-end gap-2">
          <Button variant="quiet" onClick={() => onOpenChange(false)}>
            {pt("common.cancel", "Cancel")}
          </Button>
          {!readOnly ? (
            <Button onClick={() => void save()} loading={saving}>
              {pt("tiers.save", "Save tiers")}
            </Button>
          ) : null}
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
