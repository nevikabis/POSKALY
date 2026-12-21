import "server-only";

import { findCustomerForSale } from "@/lib/customers/customers";
import { quantizeToCurrency } from "@/lib/intl/money";
import { priceSaleLines, type LinePriceSource } from "@/lib/sales/sale-pricing";
import type { SaleQuoteLine } from "@/lib/sales/sale-quote";
import { getSettingsLean } from "@/lib/settings/settings-store";

export type { SaleQuoteLine };

/**
 * BT port wave 2: posmic's `quoteSaleTotal` shape (sales/sale-quote.ts: the lines' snapshots and the document's sums) for the
 * sales orders, built on Posify's `priceSaleLines` the way Posify's quotations build their lines
 * (lib/sales/quotations/quotations.ts `priceQuotation`). A preview: no key or limit is asked; createSalesOrder checks the
 * floor itself. A combo line comes back with `combo` set (the order refuses it).
 */
export interface OrderQuoteLine {
  unitPrice: number;
  priceSource: "catalogue" | "group" | "typed" | "contract";
  lineDiscount: { type: "percent" | "amount"; value: number; amount?: number } | null;
  amount: number;
  taxAmount: number;
  taxGroup: Record<string, unknown> | null;
  combo: Record<string, unknown> | null;
  /** BT Wholesale QA (posmic D-804): the line's quantity in the base unit (a pack's: packs × factor); `unitPrice` is per base unit. */
  qty: number;
  /** BT Wholesale QA (posmic D-804): ordered in a pack: which, its factor and how many. */
  pack?: { packUnitId: string; name: string; symbol: string; factor: number; qty: number };
}

export interface OrderQuote {
  currency: string;
  total: number;
  lines: OrderQuoteLine[];
  subtotal: number;
  discountTotal: number;
  taxTotal: number;
  pricesIncludeTax: boolean;
  taxExemption: { reason: string; reference?: string; source: "manual" | "customer" } | null;
}

const PRICE_SOURCE: Record<LinePriceSource, OrderQuoteLine["priceSource"]> = {
  list: "catalogue",
  group_price: "group",
  group_discount: "group",
  typed: "typed",
  quoted: "catalogue",
} as Record<LinePriceSource, OrderQuoteLine["priceSource"]>;

const roundMoney = (value: number) => Math.round(value * 10_000) / 10_000;

export async function quoteSaleTotal(params: {
  locationId: string;
  customerId?: string | null;
  lines: readonly SaleQuoteLine[];
  permissions: readonly string[];
}): Promise<OrderQuote> {
  const settings = await getSettingsLean();
  const customer = params.customerId ? await findCustomerForSale(params.customerId) : null;
  const priced = await priceSaleLines({
    channel: "backoffice",
    locationId: params.locationId,
    customer,
    lines: params.lines,
    operator: { id: "", isOwner: false, permissions: [...params.permissions] },
    settings,
    now: new Date(),
    preview: true,
  });
  const { currency, totals, stored, sold, combos } = priced;
  const lines = priced.priced.map(({ item, line, source, pack }, cartIndex): OrderQuoteLine => {
    const indexes = sold.flatMap((entry, index) => (entry.cartIndex === cartIndex ? [index] : []));
    const taxAmount = quantizeToCurrency(indexes.reduce((sum, index) => sum + (totals.lineTaxes[index] ?? 0), 0), currency);
    const index = indexes[0] ?? 0;
    const storedLine = stored.lines[index];
    const rate = Math.round((totals.lineRates[index] ?? 0) * 100 * 10_000) / 10_000;
    const group = item.chargeTax ? item.taxGroup : null;
    const combo = combos.get(cartIndex);
    return {
      unitPrice: storedLine?.price ?? 0,
      priceSource: PRICE_SOURCE[source] ?? "catalogue",
      lineDiscount: storedLine?.lineDiscount ? { type: storedLine.lineDiscount.type, value: storedLine.lineDiscount.value, amount: storedLine.lineDiscount.amount } : null,
      amount: roundMoney(indexes.reduce((sum, at) => sum + (stored.lines[at]?.price ?? 0) * (sold[at]?.qty ?? 0) - (stored.lines[at]?.lineDiscount?.amount ?? 0), 0) || (storedLine ? storedLine.price * line.qty : 0)),
      taxAmount,
      taxGroup: group ? { id: group.id, name: group.name, rate } : null,
      combo: combo ? { comboId: combo.item.productId } : null,
      qty: line.qty,
      ...(pack ? { pack } : {}),
    };
  });
  const exemption = priced.taxExemption as { reason?: string; reference?: string; source?: "manual" | "customer" } | null;
  return {
    currency,
    total: totals.total,
    lines,
    subtotal: stored.subtotal,
    discountTotal: stored.discount,
    taxTotal: totals.tax,
    pricesIncludeTax: totals.inclusive,
    taxExemption: exemption?.reason ? { reason: exemption.reason, ...(exemption.reference ? { reference: exemption.reference } : {}), source: exemption.source ?? "customer" } : null,
  };
}
