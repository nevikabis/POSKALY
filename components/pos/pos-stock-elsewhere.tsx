"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { ArrowRightLeft } from "@/components/icons/i/arrow-right-left";
import { Loader2 } from "@/components/icons/i/loader-2";
import { MapPin } from "@/components/icons/i/map-pin";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { POSProduct, POSStockElsewhere } from "@/lib/pos/pos-types";
import { cn } from "@/lib/utils";

/**
 * G2 and G3 of the branch scope audit (2026-10-18), at the till.
 *
 * G2: an item the till's branch has run out of says where it can still be
 * found ("Mall 10 · Depot 4"): the other branches' figures only, nothing
 * else of theirs. G3: from there the cashier asks one of them for it; the
 * request lands in that branch's bell and on its Transfers page, and the
 * stock comes on the usual ship and receive once they approve.
 */

function qtyText(qty: number, decimals: number): string {
  return decimals > 0 ? String(Number(qty.toFixed(decimals))) : String(Math.round(qty));
}

/**
 * "10 Mall · 4 Depot · +2": the first `max` branches, most first, and how many
 * more. The figure leads, so a narrow tile that cuts the line keeps it.
 */
export function POSStockElsewhereLine({
  elsewhere,
  decimals,
  max = 2,
  className,
}: {
  elsewhere: POSStockElsewhere[] | undefined;
  decimals: number;
  max?: number;
  className?: string;
}) {
  if (!elsewhere || elsewhere.length === 0) return null;
  const shown = elsewhere.slice(0, max);
  const more = elsewhere.length - shown.length;
  const full = elsewhere.map((place) => `${qtyText(place.stock, decimals)} ${place.name}`).join(" · ");
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1 text-caption text-muted-foreground", className)} title={full}>
      <MapPin className="h-3 w-3 shrink-0" aria-hidden />
      <span className="truncate">
        {shown.map((place, index) => (
          <Fragment key={place.locationId}>
            {index > 0 ? " · " : ""}
            <span className="font-semibold tabular-nums text-foreground/80">{qtyText(place.stock, decimals)}</span> {place.name}
          </Fragment>
        ))}
        {more > 0 ? ` · +${more}` : ""}
      </span>
    </span>
  );
}

/** The items of a product another branch could send: the product itself, or each variant out here and held elsewhere. */
function requestableItems(product: POSProduct): Array<{ variantId: string | null; name: string; elsewhere: POSStockElsewhere[] }> {
  if (product.variants.length === 0) return product.elsewhere?.length ? [{ variantId: null, name: product.name, elsewhere: product.elsewhere }] : [];
  return product.variants
    .filter((variant) => (variant.elsewhere?.length ?? 0) > 0)
    .map((variant) => ({ variantId: variant._id, name: variant.name, elsewhere: variant.elsewhere! }));
}

export function canRequestFromElsewhere(product: POSProduct): boolean {
  return requestableItems(product).length > 0;
}

/** Ask another branch for an item: which one (for variants), from where, how many, and a note. */
export function POSTransferRequestDialog({
  product,
  registerId,
  onClose,
}: {
  /** The item to ask for; null closes the dialog. */
  product: POSProduct | null;
  registerId: string;
  onClose: () => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const items = useMemo(() => (product ? requestableItems(product) : []), [product]);
  const [variantId, setVariantId] = useState<string | null>(null);
  const [fromId, setFromId] = useState("");
  const [quantity, setQuantity] = useState<number | undefined>(1);
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);

  // A new item to ask for starts from its first variant and the branch holding the most.
  useEffect(() => {
    const first = items[0];
    setVariantId(first?.variantId ?? null);
    setFromId(first?.elsewhere[0]?.locationId ?? "");
    setQuantity(1);
    setNote("");
  }, [items]);

  const item = items.find((entry) => entry.variantId === variantId) ?? items[0];
  const source = item?.elsewhere.find((place) => place.locationId === fromId) ?? item?.elsewhere[0];
  const decimals = product?.unit.decimals ?? 0;
  const max = source?.stock ?? 0;
  const valid = Boolean(product && item && source && quantity && quantity > 0 && quantity <= max);

  const pickVariant = (id: string | null) => {
    setVariantId(id);
    const next = items.find((entry) => entry.variantId === id);
    setFromId(next?.elsewhere[0]?.locationId ?? "");
    setQuantity(1);
  };

  const send = async () => {
    if (!valid || !product || !item || !source || !quantity) return;
    setSending(true);
    try {
      const { transfer } = await apiClient.post<{ transfer: { number: string; from: { name: string } } }>(
        "/api/pos/transfer-requests",
        {
          registerId,
          fromLocationId: source.locationId,
          items: [{ productId: product._id, variantId: item.variantId, quantity }],
          ...(note.trim() ? { note: note.trim() } : {}),
        },
        { headers: { "Idempotency-Key": `pos-transfer-request-${crypto.randomUUID()}` } },
      );
      toast.success(
        tSafe("pos.stockElsewhere.sent", "Asked {branch} for it ({number}). You will be told when they answer.", {
          branch: transfer.from.name,
          number: transfer.number,
        }),
      );
      onClose();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("pos.stockElsewhere.failed", "The request was not sent")));
    } finally {
      setSending(false);
    }
  };

  return (
    <Dialog open={product !== null} onOpenChange={(open) => (!open && !sending ? onClose() : undefined)}>
      <DialogContent className="sm:max-w-md" data-testid="pos-transfer-request">
        <DialogHeader>
          <DialogTitle>{tSafe("pos.stockElsewhere.title", "Ask another branch")}</DialogTitle>
          <DialogDescription>
            {tSafe("pos.stockElsewhere.description", "{item} is out here. The branch you pick approves the request and ships it to you.", {
              item: product?.name ?? "",
            })}
          </DialogDescription>
        </DialogHeader>

        {product && product.variants.length > 0 && items.length > 0 ? (
          <div className="grid gap-1.5">
            <Label>{tSafe("pos.stockElsewhere.variant", "Variant")}</Label>
            <div className="flex flex-wrap gap-2">
              {items.map((entry) => (
                <Button
                  key={entry.variantId ?? "product"}
                  type="button"
                  size="sm"
                  variant={entry.variantId === item?.variantId ? "default" : "outline"}
                  aria-pressed={entry.variantId === item?.variantId}
                  onClick={() => pickVariant(entry.variantId)}
                >
                  {entry.name}
                </Button>
              ))}
            </div>
          </div>
        ) : null}

        <div className="grid gap-1.5">
          <Label>{tSafe("pos.stockElsewhere.from", "From")}</Label>
          <div className="grid gap-2">
            {(item?.elsewhere ?? []).map((place) => {
              const chosen = place.locationId === source?.locationId;
              return (
                <button
                  key={place.locationId}
                  type="button"
                  aria-pressed={chosen}
                  onClick={() => {
                    setFromId(place.locationId);
                    setQuantity((current) => Math.min(current ?? 1, place.stock) || 1);
                  }}
                  className={cn(
                    "flex items-center justify-between rounded-lg border px-3 py-2 text-left text-sm transition-colors",
                    chosen ? "border-primary bg-primary/5" : "hover:bg-muted/50",
                  )}
                >
                  <span className="truncate font-medium">{place.name}</span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">
                    {tSafe("pos.stockElsewhere.onHand", "{qty} on hand", { qty: qtyText(place.stock, decimals) })}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid gap-1.5">
          <Label htmlFor="pos-request-qty">{tSafe("pos.stockElsewhere.quantity", "How many")}</Label>
          <NumberInput
            id="pos-request-qty"
            value={quantity}
            onValueChange={setQuantity}
            min={0}
            max={max}
            step={decimals > 0 ? "any" : 1}
            inputMode={decimals > 0 ? "decimal" : "numeric"}
          />
          <p className="text-xs text-muted-foreground">
            {tSafe("pos.stockElsewhere.max", "At most {qty}: what {branch} holds now.", { qty: qtyText(max, decimals), branch: source?.name ?? "" })}
          </p>
        </div>

        <div className="grid gap-1.5">
          <Label htmlFor="pos-request-note">{tSafe("pos.stockElsewhere.note", "Note (optional)")}</Label>
          <Textarea
            id="pos-request-note"
            rows={2}
            maxLength={2000}
            value={note}
            placeholder={tSafe("pos.stockElsewhere.notePlaceholder", "e.g. A customer is waiting for it")}
            onChange={(event) => setNote(event.target.value)}
          />
        </div>

        <DialogFooter>
          <Button variant="outline" disabled={sending} onClick={onClose}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button disabled={!valid || sending} onClick={() => void send()}>
            {sending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <ArrowRightLeft className="mr-1.5 h-4 w-4" />}
            {tSafe("pos.stockElsewhere.send", "Send request")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
