"use client";

import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { parseRatio, ratioText } from "@/lib/fashion/size-ratio";
import type { PurchasableItemRow } from "@/lib/purchasing/purchasable-items";
import { PurchaseItemPicker } from "@/components/purchasing/purchase-item-picker";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { ratioPieces, styleMatrix, type FashionStyle } from "@/lib/fashion/fashion-view";

/**
 * BT T2 Fashion (D-766): a purchase order's "Buy by size ratio" (a fashion shop's alone). Pick any size of a style; type
 * the ratio of its sizes (1:2:2:1) and how many pieces of each colour; the preview shows each size's whole pieces (they
 * add up to the colour's total, the largest remainders taking what is left) and Add puts them on the order as lines, with
 * the order form's own unit, cost and tax of each variant (`GET /fashion/styles/:id?forPurchase=1`).
 */
export function SizeRatioDialog({
  locationId,
  onAdd,
  onClose,
}: {
  locationId: string;
  onAdd: (lines: Array<{ item: PurchasableItemRow; quantity: number }>) => void;
  onClose: () => void;
}) {
  const t = useTranslations("fashion.ratio");
  const [style, setStyle] = useState<FashionStyle | null>(null);
  const [ratio, setRatio] = useState("");
  const [totals, setTotals] = useState<Record<string, string>>({});

  async function pick(item: PurchasableItemRow) {
    try {
      const read = await native(api.GET("/api/v1/fashion/styles/{id}", { params: { path: { id: item.productId }, query: { locationId, forPurchase: "1" } } }));
      setStyle(read);
      const matrix = styleMatrix(read);
      setRatio(ratioText(matrix?.sizes.map(() => 1) ?? []));
      setTotals({});
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }

  const matrix = useMemo(() => (style ? styleMatrix(style) : null), [style]);
  const weights = parseRatio(ratio);
  const ratioFits = weights !== null && matrix !== null && weights.length === matrix.sizes.length;
  const wholeTotals = Object.fromEntries(Object.entries(totals).map(([label, value]) => [label, Number(value)]));
  const pieces = useMemo(() => (matrix && ratioFits ? ratioPieces(matrix, weights!, wholeTotals) : new Map<string, number>()), [matrix, ratioFits, ratio, totals]); // eslint-disable-line react-hooks/exhaustive-deps
  const count = [...pieces.values()].reduce((sum, quantity) => sum + quantity, 0);
  const rows = (style?.purchasable ?? []) as unknown as PurchasableItemRow[];

  function add() {
    const byVariant = new Map(rows.map((row) => [row.variantId, row]));
    const lines = [...pieces.entries()].map(([variantId, quantity]) => ({ item: byVariant.get(variantId)!, quantity })).filter((line) => line.item);
    if (lines.length === 0) return;
    onAdd(lines);
    onClose();
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-label={t("title")}>
      <div className="flex max-h-[85vh] w-full max-w-2xl flex-col gap-4 overflow-y-auto rounded-xl border bg-background p-5 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">{t("title")}</h2>
            <p className="text-sm text-muted-foreground">{t("description")}</p>
          </div>
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            {t("close")}
          </Button>
        </div>
        <PurchaseItemPicker locationId={locationId} taken={new Set()} onPick={(item) => void pick(item)} placeholder={t("findStyle")} />

        {style && matrix ? (
          <>
            <div className="flex flex-wrap items-end gap-3">
              <h3 className="font-medium">{style.name}</h3>
              <label className="space-y-1 text-xs">
                <span className="text-muted-foreground">{t("ratioOf", { sizes: matrix.sizes.join(":") })}</span>
                <Input aria-label={t("ratio")} className="h-9 w-48" value={ratio} onChange={(event) => setRatio(event.target.value)} />
              </label>
            </div>
            {!ratioFits ? <p className="text-xs text-destructive">{t("badRatio", { count: matrix.sizes.length })}</p> : null}
            <div className="overflow-x-auto">
              <table className="border-separate border-spacing-1 text-sm" aria-label={t("preview")}>
                <thead>
                  <tr>
                    <th className="px-1 text-start text-xs text-muted-foreground">{matrix.rowName}</th>
                    <th className="px-1 text-xs text-muted-foreground">{t("total")}</th>
                    {matrix.sizes.map((size) => (
                      <th key={size} className="px-1 text-center text-xs font-semibold">
                        {size}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {matrix.rows.map((row) => (
                    <tr key={row.label}>
                      <th className="px-1 text-start font-medium">{row.label || style.name}</th>
                      <td>
                        <Input
                          aria-label={t("totalOf", { name: row.label || style.name })}
                          className="h-8 w-20 text-center tabular-nums"
                          inputMode="numeric"
                          value={totals[row.label] ?? ""}
                          placeholder="0"
                          onChange={(event) => setTotals({ ...totals, [row.label]: event.target.value })}
                        />
                      </td>
                      {row.cells.map((cell, index) => (
                        <td key={index} className="min-w-10 text-center tabular-nums" data-cell={cell ? `${row.label}|${matrix.sizes[index]}` : undefined}>
                          {cell ? (pieces.get(cell._id) ?? 0) : "—"}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex justify-end">
              <Button type="button" disabled={count === 0} onClick={add} data-add-ratio="">
                {t("add", { count })}
              </Button>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
