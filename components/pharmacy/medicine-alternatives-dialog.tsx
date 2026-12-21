"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { MedicineBadges } from "@/components/pharmacy/medicine-badges";
import { POSStockElsewhereLine } from "@/components/pos/pos-stock-elsewhere";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import type { MedicineAlternative, MedicineAlternatives } from "@/lib/pharmacy/medicine-view";
import type { POSProduct } from "@/lib/pos/pos-types";

/**
 * BT T2 Pharmacy (D-758): the other brands of a medicine, at the till (the card menu's "Alternative brands", online) and on
 * its product page: the products with exactly its generics, the same strength and form first, each with its marks, the
 * stock at this branch and at the others. At the till "Add" reads the product as this register sells it and puts it in the
 * sale, as a tap on its card would.
 */
export function MedicineAlternativesList({
  productId,
  locationId,
  fp,
  onAdd,
}: {
  productId: string;
  locationId?: string;
  /** The price as the till formats it; absent: the plain figure. */
  fp?: (value: number) => string;
  /** The till's: put it in the sale. Absent: a list to read (the product page). */
  onAdd?: (alternative: MedicineAlternative) => Promise<void>;
}) {
  const t = useTranslations("pharmacy.alternatives");
  const tf = useTranslations("pharmacy.medicine.forms");
  const [view, setView] = useState<MedicineAlternatives | null>(null);
  const [failed, setFailed] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setView(null);
    setFailed(false);
    native(api.GET("/api/v1/pharmacy/medicines/{id}/alternatives", { params: { path: { id: productId }, query: locationId ? { locationId } : {} } }))
      .then((answer) => {
        if (live) setView(answer);
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [productId, locationId]);

  if (failed) return <p className="text-sm text-status-danger-ink">{t("failed")}</p>;
  if (!view) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" aria-hidden />
        {t("loading")}
      </p>
    );
  }
  if (!view.label) return <p className="text-sm text-muted-foreground">{t("noGenerics")}</p>;
  if (view.alternatives.length === 0) return <p className="text-sm text-muted-foreground">{t("none")}</p>;

  return (
    <ul className="divide-y divide-border rounded-lg border" data-medicine-alternatives={productId}>
      {view.alternatives.map((item) => {
        const elsewhere = item.branches.filter((branch) => branch.locationId !== locationId).map((branch) => ({ ...branch, stock: Number(branch.stock) }));
        const price = Number(item.price);
        return (
          <li key={item.productId} className="flex items-center gap-3 px-3 py-2" data-alternative={item.productId}>
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <span className="truncate font-medium">{item.name}</span>
                <MedicineBadges medicine={item} />
              </div>
              <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-caption text-ink-2">
                <span className="truncate">{[item.label, item.dosageForm ? tf(item.dosageForm) : ""].filter(Boolean).join(" · ")}</span>
                <Badge variant={item.sameStrength ? "success" : "neutral"} className="h-4 px-1 text-caption" data-same-strength={item.sameStrength}>
                  {item.sameStrength ? t("sameStrength") : t("otherStrength")}
                </Badge>
                {!item.sameForm && item.dosageForm ? (
                  <Badge variant="neutral" className="h-4 px-1 text-caption">
                    {t("otherForm")}
                  </Badge>
                ) : null}
              </div>
              <div className="flex min-w-0 flex-wrap items-center gap-2 text-caption">
                {item.stockHere !== null ? (
                  <span className={Number(item.stockHere) > 0 ? "font-semibold text-foreground" : "text-status-danger-ink"} data-stock-here="">
                    {t("here", { qty: Number(item.stockHere) })}
                  </span>
                ) : null}
                {elsewhere.length > 0 ? (
                  <POSStockElsewhereLine elsewhere={elsewhere} decimals={6} max={3} />
                ) : item.stockHere === null || Number(item.stockHere) <= 0 ? (
                  <span className="text-muted-foreground">{t("noStockAnywhere")}</span>
                ) : null}
              </div>
            </div>
            <span className="shrink-0 text-sm font-semibold tabular-nums">{fp ? fp(price) : price}</span>
            {onAdd ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={adding !== null}
                onClick={() => {
                  setAdding(item.productId);
                  onAdd(item).finally(() => setAdding(null));
                }}
                data-add-alternative={item.productId}
              >
                {adding === item.productId ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
                {adding === item.productId ? t("adding") : t("add")}
              </Button>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/** The till's dialog around the list; `product` null closes it. */
export function MedicineAlternativesDialog({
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
  const t = useTranslations("pharmacy.alternatives");
  const add = async (alternative: MedicineAlternative) => {
    try {
      // Posify's till reads its products at /api/pos/products ({ products }), posmic's at /api/v1/till/products ({ items }).
      const answer = await native(api.GET("/api/v1/pos/products", { params: { query: { registerId, ids: alternative.productId } } }));
      const found = ((answer as unknown as { products?: POSProduct[] }).products ?? []).find((each) => each._id === alternative.productId);
      if (!found) throw new Error(t("addFailed"));
      onAdd(found);
      onClose();
    } catch (error) {
      toast.error(describeApiError(error, t("addFailed")));
    }
  };
  return (
    <Dialog open={product !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-w-xl" data-medicine-alternatives-dialog="">
        <DialogHeader>
          <DialogTitle>{t("dialogTitle", { name: product?.name ?? "" })}</DialogTitle>
          <DialogDescription>{(product as { medicine?: { label?: string } } | null)?.medicine?.label || t("description")}</DialogDescription>
        </DialogHeader>
        <div className="max-h-[60vh] overflow-y-auto">{product ? <MedicineAlternativesList productId={product._id} locationId={locationId} fp={fp} onAdd={add} /> : null}</div>
      </DialogContent>
    </Dialog>
  );
}
