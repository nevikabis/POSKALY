import type { ProductFormTaxGroup } from "@/lib/products/form-options-types";

/** A tax group's rate in percent, in the page's language ("7.5", "15"). */
export function formatTaxRate(rate: number, locale: string): string {
  try {
    return new Intl.NumberFormat(locale, { maximumFractionDigits: 4 }).format(rate);
  } catch {
    return String(Number(rate.toFixed(4)));
  }
}

/** "Standard VAT · 15%": how a tax group is named in the catalog screens. */
export function formatTaxGroupLabel(group: ProductFormTaxGroup, locale: string): string {
  return `${group.name} · ${formatTaxRate(group.rate, locale)}%`;
}
