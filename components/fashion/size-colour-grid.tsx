"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import type { SizeMatrix } from "@/lib/fashion/size-scale";
import { cn } from "@/lib/utils";

/** What a cell needs of a variant (the till's `POSVariant`). */
export interface GridVariant {
  _id: string;
  name: string;
  sku?: string;
  price: number;
  /** On hand at the till's branch. */
  stock: number;
  elsewhere?: ReadonlyArray<{ name: string; stock: number }>;
}

const qtyText = (qty: number, decimals: number) => (decimals > 0 ? String(Number(qty.toFixed(decimals))) : String(Math.round(qty)));

/**
 * BT T1 Fashion (D-760): a style's variants at the till as one grid, a row per colour (or per combination of its other
 * options) and a column per size, each cell the branch's stock of that one variant: one tap adds that exact SKU. A cell the
 * till may not sell (sold out, unless the shop sells below zero) is greyed and cannot be tapped, with the other branches
 * that hold it on hover; a size the style does not come in is a dash. Built from the till's own catalogue
 * (`sizeMatrixOf`), so it works offline. A price shows in each cell only when the sizes are priced apart.
 */
export function SizeColourGrid<V extends GridVariant>({
  matrix,
  decimals,
  sellable,
  formatPrice,
  onPick,
  extra,
}: {
  matrix: SizeMatrix<V>;
  decimals: number;
  sellable: (variant: V) => boolean;
  formatPrice: (amount: number) => string;
  onPick: (variant: V) => void;
  /** BT T2 (D-766): beside the price line (the till's Size chart button). */
  extra?: ReactNode;
}) {
  const t = useTranslations("fashion.grid");
  const variants = matrix.rows.flatMap((row) => row.cells.filter((cell): cell is V => cell !== null));
  const prices = new Set(variants.map((variant) => variant.price));
  const onePrice = prices.size === 1 ? variants[0]!.price : null;
  const hasRowLabel = matrix.rows.some((row) => row.label);

  return (
    <div className="space-y-2" data-size-grid="">
      {onePrice !== null || extra ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {onePrice !== null ? <p className="text-sm text-muted-foreground">{t("onePrice", { price: formatPrice(onePrice) })}</p> : <span />}
          {extra}
        </div>
      ) : null}
      <div className="overflow-x-auto overscroll-x-contain">
        <table className="w-full border-separate border-spacing-1 text-sm" aria-label={t("label")}>
          <thead>
            <tr>
              {hasRowLabel ? <th scope="col" className="px-1 text-start text-xs font-medium text-muted-foreground">{matrix.rowName}</th> : null}
              {matrix.sizes.map((size) => (
                <th key={size} scope="col" className="min-w-14 px-1 text-center text-xs font-semibold">
                  {size}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {matrix.rows.map((row) => (
              <tr key={row.label}>
                {hasRowLabel ? (
                  <th scope="row" className="max-w-32 truncate px-1 text-start text-sm font-medium" title={row.label}>
                    {row.label}
                  </th>
                ) : null}
                {row.cells.map((variant, index) => {
                  const size = matrix.sizes[index]!;
                  if (!variant) {
                    return (
                      <td key={size} className="text-center text-muted-foreground" title={t("notMade")}>
                        <span aria-label={t("notMade")}>—</span>
                      </td>
                    );
                  }
                  const ok = sellable(variant);
                  const elsewhere = !ok && variant.elsewhere?.length ? variant.elsewhere.map((place) => `${qtyText(place.stock, decimals)} ${place.name}`).join(" · ") : "";
                  const stock = qtyText(variant.stock, decimals);
                  const words = [row.label, size].filter(Boolean).join(" ");
                  return (
                    <td key={size} className="p-0">
                      <button
                        type="button"
                        disabled={!ok}
                        onClick={() => onPick(variant)}
                        data-variant-id={variant._id}
                        aria-label={ok ? t("cellLabel", { name: words, stock }) : t("cellSoldOut", { name: words })}
                        title={[variant.sku, ok ? null : t("soldOut"), elsewhere ? t("elsewhere", { places: elsewhere }) : null].filter(Boolean).join(" · ") || undefined}
                        className={cn(
                          "flex h-12 w-full min-w-14 flex-col items-center justify-center rounded-lg border tabular-nums transition-colors",
                          ok ? "cursor-pointer hover:border-primary/60 hover:bg-primary/5 active:scale-[0.98]" : "cursor-not-allowed border-dashed opacity-45",
                        )}
                      >
                        <span className={cn("text-sm font-semibold", variant.stock > 0 ? "text-status-success-ink" : "text-destructive")}>{stock}</span>
                        {onePrice === null ? <span className="text-caption text-muted-foreground">{formatPrice(variant.price)}</span> : null}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-muted-foreground">{t("hint")}</p>
    </div>
  );
}
