"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";

export interface ReorderTarget {
  productId: string;
  variantId: string | null;
  locationId: string;
  name: string;
  /** The point in force now (the branch's own, or the default it falls back to). */
  current: number;
}

/**
 * Sets one item's reorder point at one branch: below it the item shows as low
 * stock and the bell tells the stock keepers. "Use the default" hands the
 * decision back to the variant, the product or Settings → Inventory.
 */
export function ReorderPointDialog({
  target,
  onOpenChange,
  onSaved,
}: {
  target: ReorderTarget | null;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const [value, setValue] = useState<number>(0);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (target) setValue(target.current);
  }, [target]);

  const save = async (reorderLevel: number | null) => {
    if (!target) return;
    setSaving(true);
    try {
      await apiClient.put("/api/inventory/reorder-level", {
        productId: target.productId,
        variantId: target.variantId,
        locationId: target.locationId,
        reorderLevel,
      });
      toast.success(tSafe("inventory.reorder.saved", "Reorder point saved"));
      onOpenChange(false);
      onSaved();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("inventory.reorder.failed", "The reorder point was not saved")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={target !== null} onOpenChange={(open) => (saving ? undefined : onOpenChange(open))}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{tSafe("inventory.reorder.title", "Reorder point")}</DialogTitle>
          <DialogDescription>
            {tSafe("inventory.reorder.description", "{name}: at or below this many units, the item is low on stock at this branch.", {
              name: target?.name ?? "",
            })}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="reorder-point">{tSafe("inventory.reorder.label", "Units")}</Label>
          <NumberInput id="reorder-point" min={0} value={value} whenEmpty={0} onValueChange={(next) => setValue(next ?? 0)} />
        </div>
        <DialogFooter className="gap-2 sm:justify-between">
          <Button type="button" variant="ghost" disabled={saving} onClick={() => void save(null)}>
            {tSafe("inventory.reorder.useDefault", "Use the default")}
          </Button>
          <div className="flex gap-2">
            <Button type="button" variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="button" disabled={saving} onClick={() => void save(value)}>
              {saving ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null}
              {t("common.save")}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
