"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { UNIT_GRADES, type UnitGrade } from "@/lib/electronics/electronics-view";

export interface GradePrices {
  productId: string;
  productName: string;
  price: string | number;
  variants: Array<{ id: string; name: string }>;
  prices: Array<{ variantId: string | null; grade: UnitGrade; price: string | number }>;
}

/** The typed prices as the save sends them: blanks left out, a number each (pure). Null: a price is not a number of 0 or more. */
export function gradePricesBody(typed: Partial<Record<UnitGrade, string>>, kept: GradePrices["prices"]): Array<{ variantId: string | null; grade: UnitGrade; price: number }> | null {
  const own: Array<{ variantId: string | null; grade: UnitGrade; price: number }> = [];
  for (const grade of UNIT_GRADES) {
    const value = (typed[grade] ?? "").trim();
    if (!value) continue;
    const price = Number(value);
    if (!Number.isFinite(price) || price < 0) return null;
    own.push({ variantId: null, grade, price });
  }
  // A variant's own prices (set over the API) are kept as they are.
  const variants = kept.filter((row) => row.variantId !== null).map((row) => ({ variantId: row.variantId, grade: row.grade, price: Number(row.price) }));
  return [...own, ...variants];
}

/**
 * BT T3 Electronics (D-771): a serial item's prices by used grade on its product page, an electronics shop's alone
 * (`electronics.devices`). A sale line whose units are all of one grade sells at that grade's price (the till shows it when
 * the units are picked; the server prices it so); a grade left blank sells at the product's own price.
 */
export function GradePricesCard({ initial, canEdit }: { initial: GradePrices; canEdit: boolean }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const ownOf = (prices: GradePrices["prices"]) =>
    Object.fromEntries(prices.filter((row) => row.variantId === null).map((row) => [row.grade, String(Number(row.price))])) as Partial<Record<UnitGrade, string>>;
  const [kept, setKept] = useState(initial.prices);
  const [typed, setTyped] = useState<Partial<Record<UnitGrade, string>>>(ownOf(initial.prices));
  const [busy, setBusy] = useState(false);

  async function save() {
    const prices = gradePricesBody(typed, kept);
    if (!prices) return toast.error(tSafe("electronics.gradePrices.invalid", "A price is a number of 0 or more"));
    setBusy(true);
    try {
      const saved = (await native(api.PUT("/api/v1/electronics/devices/{productId}/grade-prices", { params: { path: { productId: initial.productId } }, body: { prices } }))) as GradePrices;
      setKept(saved.prices);
      setTyped(ownOf(saved.prices));
      toast.success(tSafe("electronics.gradePrices.saved", "Grade prices saved"));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("electronics.gradePrices.failed", "The grade prices were not saved")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card data-grade-prices-card="">
      <CardHeader>
        <CardTitle>{tSafe("electronics.gradePrices.title", "Prices by used grade")}</CardTitle>
        <CardDescription>
          {tSafe("electronics.gradePrices.description", "A used unit graded A, B or C sells at its grade's price. Leave a grade blank to sell it at the product's price ({price}).", { price: String(Number(initial.price)) })}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-3">
          {UNIT_GRADES.map((grade) => (
            <label key={grade} className="space-y-1 text-xs">
              <span className="text-muted-foreground">{tSafe("electronics.grade.badge", "Grade {grade}", { grade })}</span>
              <Input inputMode="decimal" value={typed[grade] ?? ""} disabled={!canEdit || busy} onChange={(event) => setTyped((current) => ({ ...current, [grade]: event.target.value }))} data-grade-price-input={grade} />
            </label>
          ))}
        </div>
        {kept.some((row) => row.variantId !== null) ? <p className="text-xs text-muted-foreground">{tSafe("electronics.gradePrices.variants", "Some variants have their own grade prices; they are kept.")}</p> : null}
        {canEdit ? (
          <Button type="button" disabled={busy} onClick={() => void save()} data-save-grade-prices="">
            {tSafe("electronics.gradePrices.save", "Save grade prices")}
          </Button>
        ) : null}
      </CardContent>
    </Card>
  );
}
