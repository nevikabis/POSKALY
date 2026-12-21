"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CurrencyNumberInput } from "@/components/ui/currency-input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useCurrency } from "@/providers/currency-provider";
import { ApiClientError, apiClient, describeApiError } from "@/lib/api/client";
import type { ProductStatus } from "@/lib/products/product-kinds";
import type { ProductDetail } from "@/lib/products/product-service";

interface ProductQuickEditDialogProps {
  productId: string | null;
  canViewCost: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}

type VariantDraft = { id: string; name: string; price: number; comparePrice?: number; cost?: number };

/**
 * The list's quick edit: price, compare-at price, cost and status — per
 * variant for a variant product. Pinned to the version it read: if the
 * product moved meanwhile, the server answers 412 and the dialog reloads it
 * instead of overwriting someone else's change.
 */
export function ProductQuickEditDialog({ productId, canViewCost, onOpenChange, onSaved }: ProductQuickEditDialogProps) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const { currency } = useCurrency();
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [product, setProduct] = useState<ProductDetail | null>(null);
  const [price, setPrice] = useState(0);
  const [comparePrice, setComparePrice] = useState<number | undefined>(undefined);
  const [cost, setCost] = useState<number | undefined>(undefined);
  const [status, setStatus] = useState<ProductStatus>("active");
  const [variants, setVariants] = useState<VariantDraft[]>([]);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async (id: string) => {
    try {
      const { product: next } = await apiClient.get<{ product: ProductDetail }>(`/api/products/${id}`);
      setProduct(next);
      setPrice(next.price);
      setComparePrice(next.comparePrice ?? undefined);
      setCost(next.cost ?? undefined);
      setStatus(next.status);
      setVariants(
        next.variants.map((variant) => ({
          id: variant._id,
          name: variant.name,
          price: variant.price,
          comparePrice: variant.comparePrice ?? undefined,
          cost: variant.cost ?? undefined,
        })),
      );
    } catch (error) {
      setLoadError(describeApiError(error, tSafe("catalog.quickEdit.loadFailed", "The product could not be loaded")));
    }
  }, [tSafe]);

  // A new product to edit: forget the last one (derived state), then read this one.
  if (productId !== loadedFor) {
    setLoadedFor(productId);
    setProduct(null);
    setLoadError(null);
  }
  useEffect(() => {
    if (productId) void load(productId);
  }, [load, productId]);

  const save = async () => {
    if (!product) return;
    setSaving(true);
    try {
      const hasVariants = product.variants.length > 0;
      const changes: Record<string, unknown> = { status };
      if (hasVariants) {
        changes.variants = variants.map((variant) => ({
          id: variant.id,
          price: variant.price,
          comparePrice: variant.comparePrice ?? null,
          ...(canViewCost ? { cost: variant.cost ?? null } : {}),
        }));
      } else {
        changes.price = price;
        changes.comparePrice = comparePrice ?? null;
        if (canViewCost) changes.cost = cost ?? null;
      }
      await apiClient.patch(`/api/products/${product._id}/quick`, { version: new Date(product.updatedAt).getTime(), changes });
      toast.success(tSafe("catalog.quickEdit.saved", "Saved"));
      onSaved();
      onOpenChange(false);
    } catch (error) {
      if (error instanceof ApiClientError && error.status === 412) {
        toast.error(tSafe("catalog.quickEdit.changed", "Someone changed this product meanwhile; it has been reloaded."));
        await load(product._id);
      } else {
        toast.error(describeApiError(error, tSafe("catalog.quickEdit.saveFailed", "The change was not saved")));
      }
    } finally {
      setSaving(false);
    }
  };

  const money = (value: number | undefined, onChange: (next: number | undefined) => void, label: string, required = false) => (
    <CurrencyNumberInput
      currencySymbol={currency.symbol}
      step="0.01"
      min={0}
      placeholder={required ? "0.00" : "--"}
      value={value}
      whenEmpty={required ? 0 : undefined}
      onValueChange={onChange}
      aria-label={label}
    />
  );

  return (
    <Dialog open={Boolean(productId)} onOpenChange={(open) => !saving && onOpenChange(open)}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{tSafe("catalog.quickEdit.title", "Quick edit")}</DialogTitle>
          <DialogDescription className="break-words">{product?.name ?? ""}</DialogDescription>
        </DialogHeader>

        {loadError ? (
          <p className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-sm text-destructive">{loadError}</p>
        ) : !product ? (
          <div className="flex justify-center py-8">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <div className="space-y-4">
            {product.variants.length === 0 ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label required>{t("admin.productForm.fields.price")}</Label>
                  {money(price, (next) => setPrice(next ?? 0), t("admin.productForm.fields.price"), true)}
                </div>
                <div className="space-y-1.5">
                  <Label>{t("admin.productForm.fields.compareAtPrice")}</Label>
                  {money(comparePrice, setComparePrice, t("admin.productForm.fields.compareAtPrice"))}
                </div>
                {canViewCost ? (
                  <div className="space-y-1.5">
                    <Label>{t("admin.productForm.fields.cost")}</Label>
                    {money(cost, setCost, t("admin.productForm.fields.cost"))}
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="space-y-2">
                {variants.map((variant, index) => (
                  <div key={variant.id} className="rounded-lg border p-3">
                    <div className="mb-2 truncate text-sm font-medium">{variant.name}</div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                      {money(
                        variant.price,
                        (next) => setVariants((current) => current.map((entry, at) => (at === index ? { ...entry, price: next ?? 0 } : entry))),
                        t("admin.productForm.fields.price"),
                        true,
                      )}
                      {money(
                        variant.comparePrice,
                        (next) => setVariants((current) => current.map((entry, at) => (at === index ? { ...entry, comparePrice: next } : entry))),
                        t("admin.productForm.fields.compareAtPrice"),
                      )}
                      {canViewCost
                        ? money(
                            variant.cost,
                            (next) => setVariants((current) => current.map((entry, at) => (at === index ? { ...entry, cost: next } : entry))),
                            t("admin.productForm.fields.cost"),
                          )
                        : null}
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="space-y-1.5">
              <Label>{tSafe("catalog.productForm.status", "Status")}</Label>
              <Select value={status} onValueChange={(next) => setStatus(next as ProductStatus)}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">{t("admin.productForm.status.active")}</SelectItem>
                  <SelectItem value="draft">{t("admin.productForm.status.draft")}</SelectItem>
                  <SelectItem value="archived">{tSafe("catalog.products.status.archived", "Archived")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button type="button" disabled={!product || saving} onClick={() => void save()}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            {t("common.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
