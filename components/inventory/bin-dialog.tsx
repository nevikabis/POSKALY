"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { MAX_BIN_LENGTH } from "@/lib/inventory/bins";

export interface BinTarget {
  productId: string;
  variantId: string | null;
  locationId: string;
  name: string;
  /** The bin now ("" for none). */
  current: string;
}

/** Where one item sits at one branch: an aisle, a shelf or a bin. Empty clears it. */
export function BinDialog({
  target,
  onOpenChange,
  onSaved,
}: {
  target: BinTarget | null;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (target) setValue(target.current);
  }, [target]);

  const save = async (bin: string) => {
    if (!target) return;
    setSaving(true);
    try {
      await apiClient.put("/api/inventory/shelf", { productId: target.productId, variantId: target.variantId, locationId: target.locationId, bin: bin.trim() || null });
      toast.success(tSafe("inventory.bin.saved", "Bin saved"));
      onOpenChange(false);
      onSaved();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("inventory.bin.failed", "The bin was not saved")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={target !== null} onOpenChange={(open) => (saving ? undefined : onOpenChange(open))}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{tSafe("inventory.bin.title", "Bin location")}</DialogTitle>
          <DialogDescription>
            {tSafe("inventory.bin.description", "{name}: where it sits at this branch. Counts walk the shelves in this order.", { name: target?.name ?? "" })}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            void save(value);
          }}
        >
          <Label htmlFor="stock-bin">{tSafe("inventory.bin.label", "Bin")}</Label>
          <Input
            id="stock-bin"
            value={value}
            maxLength={MAX_BIN_LENGTH}
            autoFocus
            placeholder={tSafe("inventory.bin.placeholder", "e.g. A-03 or Back store / Shelf 2")}
            onChange={(event) => setValue(event.target.value)}
          />
        </form>
        <DialogFooter className="gap-2 sm:justify-between">
          <Button type="button" variant="ghost" disabled={saving || !target?.current} onClick={() => void save("")}>
            {tSafe("inventory.bin.clear", "No bin")}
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
