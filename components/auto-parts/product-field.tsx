"use client";

import { useTranslations } from "next-intl";
import { ProductPicker, type PickedProduct } from "@/components/jobs/job-pickers";
import { Button } from "@/components/ui/button";

/** A product chosen by searching its name, shown with a way to change it; the id is never typed (POS-107 S6). */
export function ProductField({ value, onChange, placeholder }: { value: { id: string; name: string } | null; onChange: (product: { id: string; name: string } | null) => void; placeholder: string }) {
  const t = useTranslations("autoParts.fitment");
  if (value) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-field border border-border-strong px-3 py-2">
        <span className="min-w-0 truncate text-body text-ink">{value.name}</span>
        <Button type="button" size="sm" variant="quiet" onClick={() => onChange(null)}>{t("change")}</Button>
      </div>
    );
  }
  return <ProductPicker placeholder={placeholder} onPick={(product: PickedProduct) => onChange({ id: product.id, name: product.name })} />;
}
