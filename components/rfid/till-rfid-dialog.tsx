"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import type { POSProduct, POSVariant } from "@/lib/pos/pos-types";
import { epcsOf } from "@/lib/rfid/epcs";

export interface RfidPiece {
  epc: string;
  product: POSProduct;
  variant?: POSVariant;
}

/**
 * BT T3 Fashion (D-767): the till's RFID read (Settings → Inventory "RFID"; online). A keyboard-wedge pad types each tag's
 * EPC and Enter into the box (or they are pasted); "Add to sale" finds the pieces the tags are at this branch
 * (`POST /rfid/lookup`) and hands each to the cart with its EPC, once however often it was read; tags of another branch,
 * sold, void or unknown are named and left out. The till deactivates the tags it sold once the sale is made.
 */
export function TillRfidDialog({
  locationId,
  registerId,
  taken,
  onAdd,
  onClose,
}: {
  locationId: string;
  registerId: string;
  /** EPCs already on the sale: not added twice. */
  taken: ReadonlySet<string>;
  onAdd: (pieces: RfidPiece[]) => void;
  onClose: () => void;
}) {
  const t = useTranslations("rfid.till");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [left, setLeft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => box.current?.focus(), []);

  async function add() {
    const epcs = epcsOf(text).map((epc) => epc.replace(/[\s:-]/g, "").toUpperCase());
    const fresh = [...new Set(epcs)].filter((epc) => !taken.has(epc));
    if (fresh.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const found = await native(api.POST("/api/v1/rfid/lookup", { body: { locationId, epcs: fresh } }));
      const ids = [...new Set(found.pieces.map((item: { productId: string }) => item.productId))];
      const catalogue = ids.length ? ((await native(api.GET("/api/v1/till/products", { params: { query: { registerId, ids: ids.join(",") } } }))).items as unknown as POSProduct[]) : [];
      const byId = new Map(catalogue.map((product) => [product._id, product]));
      const pieces: RfidPiece[] = [];
      const missing: string[] = [];
      for (const item of found.pieces) {
        const product = byId.get(item.productId);
        const variant = item.variantId ? product?.variants.find((entry) => entry._id === item.variantId) : undefined;
        if (!product || (item.variantId && !variant)) missing.push(item.epc);
        else pieces.push({ epc: item.epc, product, ...(variant ? { variant } : {}) });
      }
      if (pieces.length) onAdd(pieces);
      const notes = [
        found.elsewhere.length ? t("elsewhere", { count: found.elsewhere.length }) : "",
        found.notInStock.length ? t("notInStock", { count: found.notInStock.length }) : "",
        found.unknown.length ? t("unknown", { count: found.unknown.length }) : "",
        missing.length ? t("notSoldHere", { count: missing.length }) : "",
      ].filter(Boolean);
      setText("");
      if (notes.length) setLeft(notes.join(" · "));
      else onClose();
    } catch (caught) {
      setError(describeApiError(caught, t("failed")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-label={t("title")} onClick={(event) => event.target === event.currentTarget && onClose()}>
      <div className="w-full max-w-md space-y-3 rounded-2xl border bg-background p-5 shadow-2xl">
        <div>
          <h3 className="font-semibold">{t("title")}</h3>
          <p className="text-sm text-muted-foreground">{t("hint")}</p>
        </div>
        <Textarea ref={box} aria-label={t("tags")} rows={6} value={text} onChange={(event) => setText(event.target.value)} className="font-mono text-xs" data-till-rfid-box="" />
        {left ? <p className="text-xs text-status-warning-ink" data-rfid-left="">{left}</p> : null}
        {error ? <p className="text-xs text-destructive">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("close")}
          </Button>
          <Button type="button" disabled={busy || epcsOf(text).length === 0} onClick={() => void add()} data-rfid-add="">
            {t("add", { count: epcsOf(text).length })}
          </Button>
        </div>
      </div>
    </div>
  );
}
