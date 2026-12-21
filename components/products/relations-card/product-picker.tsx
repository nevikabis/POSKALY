"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Input } from "@/components/ui/input";
import { apiClient } from "@/lib/api/client";
import type { ProductRef } from "@/lib/electronics/models-view";

/** BT port wave 1: posmic electronics/models-page.tsx ProductPicker, for the relations card. */
export function ProductPicker({ label, picked, onChange, exclude = [] }: { label: string; picked: ProductRef[]; onChange: (next: ProductRef[]) => void; exclude?: string[] }) {
  const t = useTranslations("productRelations.picker");
  const [term, setTerm] = useState("");
  const [found, setFound] = useState<Array<{ _id: string; name: string }>>([]);
  useEffect(() => {
    if (!term.trim()) return setFound([]);
    const timer = setTimeout(() => {
      apiClient
        .get<{ items: Array<{ _id: string; name: string }> }>("/api/products", { query: { limit: 8, status: "active", search: term.trim() } })
        .then((answer) => setFound(answer.items ?? []))
        .catch(() => setFound([]));
    }, 250);
    return () => clearTimeout(timer);
  }, [term]);
  return (
    <div className="space-y-1 text-xs" data-product-picker={label}>
      <span className="text-muted-foreground">{label}</span>
      <ol className="flex flex-wrap gap-1.5">
        {picked.map((product) => (
          <li key={product.id} className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-0.5 text-sm">
            {product.name}
            <button type="button" aria-label={t("remove", { name: product.name })} onClick={() => onChange(picked.filter((entry) => entry.id !== product.id))}>
              ×
            </button>
          </li>
        ))}
      </ol>
      <Input aria-label={`${label}: ${t("findProduct")}`} className="h-9 max-w-[320px]" placeholder={t("findProduct")} value={term} onChange={(event) => setTerm(event.target.value)} />
      {found.length ? (
        <ul className="max-w-[320px] rounded-md border border-line">
          {found
            .filter((product) => !picked.some((entry) => entry.id === product._id) && !exclude.includes(product._id))
            .map((product) => (
              <li key={product._id}>
                <button
                  type="button"
                  className="w-full px-2 py-1 text-start text-sm hover:bg-muted"
                  onClick={() => {
                    onChange([...picked, { id: product._id, name: product.name }]);
                    setTerm("");
                  }}
                >
                  {product.name}
                </button>
              </li>
            ))}
        </ul>
      ) : null}
    </div>
  );
}
