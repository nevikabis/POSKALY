"use client";

import { useMemo } from "react";
import { useTranslations } from "next-intl";
import { useWatch, type UseFormReturn } from "react-hook-form";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { CurrencyNumberInput } from "@/components/ui/currency-input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import type { ProductFormBranch } from "@/lib/products/form-options-types";
import { MAX_BRANCH_PRICES } from "@/lib/products/branch-catalog";
import { cn } from "@/lib/utils";
import { generateId, type ProductVariant } from "@/components/products/variants-manager/helpers";
import { NONE, type ProductFormData } from "@/components/products/product-form/schema";

type BranchPriceRow = ProductFormData["branchPrices"][number];

/**
 * Gap 4: the branches the product is sold at (lib/products/branch-catalog.ts). A block of the form's one Settings card (B6):
 * a switch row for every branch, and the branches to tick when it is off.
 * Every branch (the empty list) includes ones added later; otherwise the
 * ticked ones only. The till, the scanner and the back office leave it out
 * elsewhere, and the server refuses it there.
 */
export function SoldAtCard({ form, branches }: { form: UseFormReturn<ProductFormData>; branches: ProductFormBranch[] }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const soldAt = useWatch({ control: form.control, name: "availableAt" }) ?? [];
  const every = soldAt.length === 0;
  const set = (next: string[]) => form.setValue("availableAt", next, { shouldDirty: true });

  return (
    <div className="min-w-0 space-y-3 py-3" data-testid="product-sold-at">
      <div className="min-w-0">
        <p className="text-body font-medium text-foreground">{tSafe("catalog.productForm.soldAt.title", "Sold at")}</p>
        <p className="mt-0.5 text-small text-ink-2">{tSafe("catalog.productForm.soldAt.hint", "The branches whose POS and invoices offer it. Stock and purchasing are not limited.")}</p>
      </div>
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor="sold-at-every" className="text-body">
            {tSafe("catalog.productForm.soldAt.every", "Every branch")}
          </Label>
          <Switch
            id="sold-at-every"
            checked={every}
            onCheckedChange={(on) => {
              const start = branches.find((branch) => branch.isDefault) ?? branches[0];
              set(on ? [] : start ? [start._id] : []);
            }}
          />
        </div>
        <div className="grid gap-2">
          {branches.map((branch) => {
            const ticked = every || soldAt.includes(branch._id);
            return (
              <label key={branch._id} className={cn("flex min-w-0 items-center gap-2 text-sm", every ? "text-muted-foreground" : "cursor-pointer")}>
                <Checkbox
                  checked={ticked}
                  disabled={every || (soldAt.length === 1 && soldAt[0] === branch._id)}
                  onCheckedChange={(on) => set(on === true ? [...soldAt, branch._id] : soldAt.filter((id) => id !== branch._id))}
                />
                <span className="truncate">{branch.name}</span>
                {branch.isDefault ? <span className="shrink-0 text-xs text-muted-foreground">· {tSafe("catalog.productForm.branchStock.default", "Default")}</span> : null}
              </label>
            );
          })}
        </div>
        {every ? (
          <p className="text-small text-ink-3">{tSafe("catalog.productForm.soldAt.everyHint", "Including branches added later.")}</p>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Gap 5: a branch's own price over the catalogue's (lib/products/branch-catalog.ts).
 * A row names a variant, or every variant (the product itself without
 * variants); a variant's own row wins. Only saved variants can be named: a
 * new one takes the every-variant row until the product is saved.
 */
export function BranchPricesCard({
  form,
  branches,
  variants,
  currencySymbol,
}: {
  form: UseFormReturn<ProductFormData>;
  branches: ProductFormBranch[];
  variants: ProductVariant[];
  currencySymbol: string;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const rows = useWatch({ control: form.control, name: "branchPrices" }) ?? [];
  const catalogPrice = useWatch({ control: form.control, name: "price" }) ?? 0;
  const set = (next: BranchPriceRow[]) => form.setValue("branchPrices", next, { shouldDirty: true });
  const savedVariants = variants.filter((variant) => variant.storedId);
  const hasVariants = variants.length > 0;

  // A branch and variant named twice: the server refuses it, so it is flagged here first.
  const duplicates = useMemo(() => {
    const seen = new Set<string>();
    const twice = new Set<number>();
    rows.forEach((row, index) => {
      const key = `${row.locationId}:${row.variantId}`;
      if (seen.has(key)) twice.add(index);
      seen.add(key);
    });
    return twice;
  }, [rows]);

  const update = (index: number, patch: Partial<BranchPriceRow>) => set(rows.map((row, at) => (at === index ? { ...row, ...patch } : row)));
  const add = () => {
    const used = new Set(rows.filter((row) => row.variantId === NONE).map((row) => row.locationId));
    const branch = branches.find((entry) => !used.has(entry._id)) ?? branches[0];
    if (!branch) return;
    const base = hasVariants ? Math.min(...variants.map((variant) => variant.price)) : catalogPrice;
    set([...rows, { key: generateId(), locationId: branch._id, variantId: NONE, price: Number.isFinite(base) ? base : 0, comparePrice: undefined }]);
  };

  return (
    <Card className="gap-2" data-testid="product-branch-prices">
      <CardHeader>
        <CardTitle>{tSafe("catalog.productForm.branchPrices.title", "Prices by branch")}</CardTitle>
        <CardDescription>
          {tSafe("catalog.productForm.branchPrices.hint", "A branch without a row sells at the price above. The POS and invoices at a branch use its own price.")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {rows.length > 0 ? (
          <div className="space-y-2">
            {rows.map((row, index) => (
              <div key={row.key} className="space-y-1">
                <div className={cn("grid grid-cols-2 items-end gap-2 sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto]", !hasVariants && "sm:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)_auto]")}>
                  <div className="col-span-2 space-y-1 sm:col-span-1">
                    {index === 0 ? <Label className="text-xs text-muted-foreground">{tSafe("catalog.productForm.branchPrices.branch", "Branch")}</Label> : null}
                    <Select value={row.locationId} onValueChange={(value) => update(index, { locationId: value })}>
                      <SelectTrigger className="w-full text-start" aria-label={tSafe("catalog.productForm.branchPrices.branch", "Branch")}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent position="popper" sideOffset={4}>
                        {branches.map((branch) => (
                          <SelectItem key={branch._id} value={branch._id}>
                            {branch.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  {hasVariants ? (
                    <div className="col-span-2 space-y-1 sm:col-span-1">
                      {index === 0 ? <Label className="text-xs text-muted-foreground">{tSafe("catalog.productForm.branchPrices.variant", "Variant")}</Label> : null}
                      <Select value={row.variantId} onValueChange={(value) => update(index, { variantId: value })}>
                        <SelectTrigger className="w-full text-start" aria-label={tSafe("catalog.productForm.branchPrices.variant", "Variant")}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent position="popper" sideOffset={4}>
                          <SelectItem value={NONE}>{tSafe("catalog.productForm.branchPrices.everyVariant", "Every variant")}</SelectItem>
                          {savedVariants.map((variant) => (
                            <SelectItem key={variant.storedId} value={variant.storedId!}>
                              {variant.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  ) : null}
                  <div className="space-y-1">
                    {index === 0 ? <Label className="text-xs text-muted-foreground">{tSafe("catalog.productForm.branchPrices.price", "Price")}</Label> : null}
                    <CurrencyNumberInput
                      currencySymbol={currencySymbol}
                      step="0.01"
                      min={0}
                      whenEmpty={0}
                      placeholder="0.00"
                      aria-label={tSafe("catalog.productForm.branchPrices.price", "Price")}
                      value={row.price}
                      onValueChange={(value) => update(index, { price: value ?? 0 })}
                    />
                  </div>
                  <div className="space-y-1">
                    {index === 0 ? <Label className="text-xs text-muted-foreground">{tSafe("catalog.productForm.branchPrices.compareAt", "Compare-at")}</Label> : null}
                    <CurrencyNumberInput
                      currencySymbol={currencySymbol}
                      step="0.01"
                      min={0}
                      placeholder="—"
                      aria-label={tSafe("catalog.productForm.branchPrices.compareAt", "Compare-at")}
                      value={row.comparePrice}
                      onValueChange={(value) => update(index, { comparePrice: value })}
                    />
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="col-span-2 justify-self-end sm:col-span-1"
                    aria-label={tSafe("catalog.productForm.branchPrices.remove", "Remove this price")}
                    onClick={() => set(rows.filter((_, at) => at !== index))}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
                {duplicates.has(index) ? (
                  <p className="text-xs text-destructive">{tSafe("catalog.productForm.branchPrices.duplicate", "This branch already has a price for this variant.")}</p>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
        {hasVariants && variants.length > savedVariants.length ? (
          <p className="text-xs text-muted-foreground">{tSafe("catalog.productForm.branchPrices.newVariants", "New variants can take their own branch price once the product is saved.")}</p>
        ) : null}
        <Button type="button" variant="outline" size="sm" onClick={add} disabled={rows.length >= MAX_BRANCH_PRICES}>
          <Plus className="h-4 w-4" />
          {tSafe("catalog.productForm.branchPrices.add", "Add a branch price")}
        </Button>
      </CardContent>
    </Card>
  );
}
