"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { api, native } from "@/lib/api/native";
import type { POSProduct } from "@/lib/pos/pos-types";
import { factsKindOfFields, tillFacts, type ProductFactsKind } from "@/lib/products/product-profile-facts";

interface FieldInfo {
  key: string;
  label: string;
  kind: string;
  unit: string | null;
}

/**
 * Ported from posmic (D-836): what the till says of a product by the shop's type, from the card menu ("Product details"),
 * online: its price, the type's facts (lib/products/product-profile-facts.ts `TILL_FACTS`), SKU and barcode.
 *   electronics  RAM, storage and network from its specification, its warranty
 *   auto parts   brand, condition, viscosity and tyre size from its specification, its warranty (2026-12-12)
 * `facts`: the till's `settings.productFacts`; absent, the shop's specification fields tell.
 */
export function TillProductFactsDialog({ product, fp, onClose, facts }: { product: POSProduct; fp: (value: number) => string; onClose: () => void; facts?: ProductFactsKind }) {
  const t = useFallbackTranslator(useTranslations());
  const [read, setRead] = useState<{ values: Record<string, string | number | boolean>; fields: FieldInfo[] } | null | "failed">(null);
  const productId = String(product._id);

  useEffect(() => {
    let live = true;
    Promise.all([
      native(api.GET("/api/v1/specifications/products/{productId}", { params: { path: { productId } } })),
      native(api.GET("/api/v1/specifications/fields", { params: { query: {} } })),
    ])
      .then(([spec, fields]) => {
        if (!live) return;
        const values = (spec as { values: Record<string, string | number | boolean> }).values ?? {};
        setRead({ values, fields: (fields as { fields: FieldInfo[] }).fields });
      })
      .catch(() => live && setRead("failed"));
    return () => {
      live = false;
    };
  }, [productId]);

  const ok = read && read !== "failed" ? read : null;
  // The shop's kind as the till says it; else the fields it holds tell (the warranty alone until they are read).
  const kind = facts ?? (ok ? factsKindOfFields(ok.fields.map((field) => field.key)) : null);
  const warrantyText = (months: number) => t("electronics.list.warranty", "{months} months warranty", { months });
  const factLines: Array<[string, string]> = kind
    ? tillFacts(kind, { brand: product.brand, warrantyMonths: product.warrantyMonths, values: ok?.values ?? {}, fields: ok?.fields ?? [] }).map((fact): [string, string] => {
        if (fact.key === "brand") return [t("productProfile.facts.brand", "Brand"), String(fact.value)];
        if (fact.key === "warrantyMonths") return [t("productProfile.facts.warranty", "Warranty"), warrantyText(Number(fact.value))];
        if (fact.key === "spec:part_condition") return [fact.label ?? fact.key, t(`autoParts.condition.${String(fact.value)}`, String(fact.value))];
        const text = typeof fact.value === "boolean" ? (fact.value ? t("common.yes", "Yes") : t("common.no", "No")) : [String(fact.value), fact.unit].filter(Boolean).join(" ");
        return [fact.label ?? fact.key, text];
      })
    : product.warrantyMonths
      ? [[t("productProfile.facts.warranty", "Warranty"), warrantyText(product.warrantyMonths)]]
      : [];
  const lines: Array<[string, string]> = [
    [t("productProfile.facts.price", "Price"), fp(product.price)],
    ...factLines,
    ...(product.sku ? [["SKU", product.sku] as [string, string]] : []),
    ...(product.barcode ? [[t("productProfile.facts.barcode", "Barcode"), product.barcode] as [string, string]] : []),
  ];

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{product.name}</DialogTitle>
          <DialogDescription className="sr-only">{t("productProfile.facts.title", "Product details")}</DialogDescription>
        </DialogHeader>
        <dl className="divide-y divide-border rounded-lg border text-sm" data-product-facts={productId}>
          {lines.map(([name, text]) => (
            <div key={name} className="flex items-baseline justify-between gap-4 px-3 py-2">
              <dt className="shrink-0 text-ink-2">{name}</dt>
              <dd className="min-w-0 break-words text-end font-medium">{text}</dd>
            </div>
          ))}
        </dl>
        {read === null ? <Loader2 className="mx-auto size-4 animate-spin" aria-label={t("common.loading", "Loading")} /> : null}
        {read === "failed" ? <p className="text-sm text-status-danger-ink">{t("productProfile.facts.failed", "The other details could not be read")}</p> : null}
      </DialogContent>
    </Dialog>
  );
}
