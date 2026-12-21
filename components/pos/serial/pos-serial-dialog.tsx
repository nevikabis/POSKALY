"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { ScanLine } from "@/components/icons/i/scan-line";
import { X } from "@/components/icons/i/x";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast-notification";
import { findTillSerial } from "@/components/pos/serial/till-serial";
import type { POSCartItem, POSProduct } from "@/lib/pos/pos-types";

/**
 * CRM 2 P36 (X2-B): the serials (IMEI) of a cart line's units. Scan or type
 * each one; a number not on the branch's shelf, of another item, or already
 * on the sale is refused. The line's quantity becomes the number of serials
 * when it is saved, so the sale names one serial per unit. Offline, the
 * offline catalogue's units are the shelf, and its list is offered to tap.
 */
export function POSSerialDialog({
  open,
  onOpenChange,
  item,
  cart,
  registerId,
  offlineProducts,
  offline,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  item: POSCartItem | null;
  cart: readonly POSCartItem[];
  registerId: string;
  offlineProducts: readonly POSProduct[];
  offline: boolean;
  onSave: (itemId: string, serials: string[]) => void;
}) {
  const t = useTranslations("pos.serial");
  const [serials, setSerials] = React.useState<string[]>([]);
  const [code, setCode] = React.useState("");
  const [checking, setChecking] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    if (!open || !item) return;
    setSerials(item.serials ?? []);
    setCode("");
  }, [open, item]);

  // Numbers other lines of the sale hold already.
  const elsewhere = React.useMemo(() => new Set(cart.filter((line) => line.id !== item?.id).flatMap((line) => line.serials ?? [])), [cart, item?.id]);
  // The snapshot's units of this item, to tap (the offline catalogue's; the server checks each again online).
  const suggestions = React.useMemo(() => {
    if (!item) return [];
    const product = offlineProducts.find((entry) => entry._id === item.productId);
    return (product?.serials ?? [])
      .filter((unit) => (unit.variantId ?? undefined) === (item.variantId ?? undefined))
      .map((unit) => unit.serial)
      .filter((serial) => !serials.includes(serial) && !elsewhere.has(serial));
  }, [elsewhere, item, offlineProducts, serials]);

  const add = async (value: string) => {
    if (!item || !value.trim() || checking) return;
    setChecking(true);
    try {
      const unit = await findTillSerial({ registerId, code: value, offlineProducts, offline });
      if (!unit) return toast.error(t("notHere", { serial: value.trim() }));
      if (unit.product._id !== item.productId || (unit.variant?._id ?? undefined) !== (item.variantId ?? undefined)) {
        return toast.error(t("otherItem", { serial: unit.serial, name: unit.product.name }));
      }
      if (serials.includes(unit.serial) || elsewhere.has(unit.serial)) return toast.error(t("onCart", { serial: unit.serial }));
      setSerials((current) => [...current, unit.serial]);
      setCode("");
    } finally {
      setChecking(false);
      inputRef.current?.focus();
    }
  };

  if (!item) return null;
  const name = item.variantName ? `${item.name} · ${item.variantName}` : item.name;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" data-testid="pos-serial-dialog">
        <DialogHeader>
          <DialogTitle>{t("title", { name })}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void add(code);
          }}
        >
          <div className="relative flex-1">
            <ScanLine className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input
              ref={inputRef}
              autoFocus
              value={code}
              autoComplete="off"
              className="pl-8 font-mono uppercase"
              placeholder={t("placeholder")}
              aria-label={t("placeholder")}
              onChange={(event) => setCode(event.target.value)}
              data-testid="pos-serial-input"
            />
          </div>
          <Button type="submit" disabled={checking || !code.trim()}>
            {checking ? <Loader2 className="h-4 w-4 animate-spin" /> : t("add")}
          </Button>
        </form>
        {serials.length > 0 ? (
          <ul className="flex flex-wrap gap-1.5" aria-label={t("chosen")}>
            {serials.map((serial) => (
              <li key={serial} className="inline-flex items-center gap-1 rounded-md border bg-muted/40 px-2 py-0.5 font-mono text-xs">
                {serial}
                <button
                  type="button"
                  className="rounded p-0.5 text-muted-foreground hover:text-foreground"
                  aria-label={t("remove", { serial })}
                  onClick={() => setSerials((current) => current.filter((entry) => entry !== serial))}
                >
                  <X className="h-3 w-3" />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">{t("none")}</p>
        )}
        {suggestions.length > 0 ? (
          <div className="space-y-1">
            <p className="text-xs text-muted-foreground">{t("onShelf")}</p>
            <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
              {suggestions.map((serial) => (
                <button
                  key={serial}
                  type="button"
                  className="rounded-md border border-dashed px-2 py-0.5 font-mono text-xs hover:bg-muted"
                  onClick={() => setSerials((current) => (current.includes(serial) ? current : [...current, serial]))}
                >
                  {serial}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t("cancel")}
          </Button>
          <Button
            type="button"
            disabled={serials.length === 0}
            onClick={() => {
              onSave(item.id, serials);
              onOpenChange(false);
            }}
            data-testid="pos-serial-save"
          >
            {t("save", { count: serials.length })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
