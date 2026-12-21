"use client";

import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { REGION_NAMES, regionWarns } from "@/lib/digital/region-words";
import type { TillDigitalTerms } from "@/lib/digital/region-check";

/**
 * BT T3 Digital Goods (D-773): the till's warning before a digital item that works only in a region goes into the cart. The
 * cashier tells the customer ("Works only in USA: US Steam accounts") and confirms; Cancel adds nothing. Asked once per item per
 * sale; the receipt prints the same words. The item's daily limit per customer is named here too (the server counts it).
 */
export function TillRegionDialog({ open, itemName, terms, onCancel, onConfirm }: { open: boolean; itemName: string; terms: TillDigitalTerms; onCancel: () => void; onConfirm: () => void }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const region = terms.region && regionWarns(terms.region) ? tSafe(`digitalLimits.regions.${terms.region}`, REGION_NAMES[terms.region]) : "";
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? null : onCancel())}>
      <DialogContent data-testid="till-region-dialog">
        <DialogHeader>
          <DialogTitle>{tSafe("digitalLimits.till.title", "Works only in {region}", { region })}</DialogTitle>
          <DialogDescription>{tSafe("digitalLimits.till.body", "{item} works only in {region}. Tell the customer before you sell it.", { item: itemName, region })}</DialogDescription>
        </DialogHeader>
        {terms.regionNote ? <p className="rounded-card bg-subtle px-3 py-2 text-body font-medium">{terms.regionNote}</p> : null}
        {terms.dailyLimit ? <p className="text-small text-ink-2">{tSafe("digitalLimits.till.limit", "One customer may buy {n} a day.", { n: terms.dailyLimit })}</p> : null}
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>
            {tSafe("cg3Dg.cancel", "Cancel")}
          </Button>
          <Button onClick={onConfirm} data-testid="till-region-confirm">
            {tSafe("digitalLimits.till.confirm", "Customer knows, add it")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
