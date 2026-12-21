"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { Loader2 } from "@/components/icons/i/loader-2";
import { POSStockElsewhereLine } from "@/components/pos/pos-stock-elsewhere";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import type { Accessory } from "@/lib/electronics/models-view";
import type { POSProduct } from "@/lib/pos/pos-types";

/**
 * BT T2 Electronics (D-770): the accessories that fit a device's model, at the till (the card menu's "Accessories", online,
 * for a device whose model has some): each with its price, the stock at this branch and at the others, those in stock here
 * first. "Add" reads the product as this register sells it and puts it in the sale, as a tap on its card would; the dialog
 * stays open for the next one.
 *
 * BT E2 (D-749): read through both truths (`GET /api/v1/till-devices/accessories`): the model's list and the
 * `compatible_with` links (D-774) made on any SKU of the model, each once; one linked on a product page says so.
 */
type TillAccessory = Accessory & { source?: "model" | "product" | "both" };

export function AccessoriesDialog({
  product,
  locationId,
  registerId,
  fp,
  onAdd,
  onClose,
}: {
  product: POSProduct | null;
  locationId: string;
  registerId: string;
  fp: (value: number) => string;
  /** As a tap on the product's card. */
  onAdd: (product: POSProduct) => void;
  onClose: () => void;
}) {
  const t = useTranslations("electronics.accessories");
  const tSafe = useFallbackTranslator(useTranslations());
  const [items, setItems] = useState<TillAccessory[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);

  useEffect(() => {
    if (!product) return;
    let live = true;
    setItems(null);
    setFailed(false);
    native(api.GET("/api/v1/till-devices/accessories", { params: { query: { productId: product._id, locationId } } }))
      .then((answer) => live && setItems(answer.accessories as unknown as TillAccessory[]))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [product, locationId]);

  async function add(item: Accessory) {
    setAdding(item.productId);
    try {
      const answer = await native(api.GET("/api/v1/till/products", { params: { query: { registerId, ids: item.productId } } }));
      const found = (answer.items as unknown as POSProduct[]).find((each) => each._id === item.productId);
      if (!found) throw new Error(t("addFailed"));
      onAdd(found);
      toast.success(t("added", { name: item.name }));
    } catch (error) {
      toast.error(describeApiError(error, t("addFailed")));
    } finally {
      setAdding(null);
    }
  }

  return (
    <Dialog open={product !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-w-xl" data-accessories-dialog="">
        <DialogHeader>
          <DialogTitle>{t("title", { name: product?.name ?? "" })}</DialogTitle>
          <DialogDescription>{product?.model ? t("description", { model: String((product.model as { name?: string }).name ?? "") }) : ""}</DialogDescription>
        </DialogHeader>
        <div className="max-h-[60vh] overflow-y-auto">
          {failed ? (
            <p className="text-sm text-status-danger-ink">{t("failed")}</p>
          ) : items === null ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" aria-hidden />
              {t("loading")}
            </p>
          ) : items.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("none")}</p>
          ) : (
            <ul className="divide-y divide-border rounded-lg border">
              {items.map((item) => {
                const here = item.stockHere === null ? null : Number(item.stockHere);
                const elsewhere = item.branches.filter((branch) => branch.locationId !== locationId).map((branch) => ({ ...branch, stock: Number(branch.stock) }));
                return (
                  <li key={item.productId} className="flex items-center gap-3 px-3 py-2" data-accessory={item.productId}>
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="truncate font-medium">{item.name}</div>
                      <div className="flex min-w-0 flex-wrap items-center gap-2 text-caption">
                        {here !== null ? (
                          <span className={here > 0 ? "font-semibold text-foreground" : "text-status-danger-ink"} data-stock-here="">
                            {t("here", { qty: here })}
                          </span>
                        ) : null}
                        {elsewhere.length > 0 ? <POSStockElsewhereLine elsewhere={elsewhere} decimals={6} max={3} /> : null}
                        {item.source === "product" ? (
                          <span className="text-muted-foreground" data-accessory-linked="">
                            {tSafe("electronics.accessories.linked", "Linked on the product page")}
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <span className="shrink-0 text-sm font-semibold tabular-nums">{fp(Number(item.price))}</span>
                    <Button type="button" size="sm" variant="outline" disabled={adding !== null} onClick={() => void add(item)} data-add-accessory={item.productId}>
                      {adding === item.productId ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
                      {adding === item.productId ? t("adding") : t("add")}
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
