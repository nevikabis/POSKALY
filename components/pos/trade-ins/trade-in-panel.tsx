"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { NumberInput } from "@/components/ui/number-input";
import type { TenderSlotContext } from "@/components/pos/tender-slots";
import { TradeInFields, tradeInIdentityValid, tradeInMeta, type TradeInItemDraft } from "@/components/sales/trade-in-fields";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { readDeviceRegister } from "@/lib/pos/register-device";
import type { POSProduct } from "@/lib/pos/pos-types";
import { quantizeToCurrency } from "@/lib/intl/money";

/**
 * posify-cloud (CG-44, D-497): the `trade_in` tender's panel in the payment
 * dialog: the catalogue item the customer brings in (found in the register's
 * catalogue online), its serial number and condition, and the value allowed for
 * it, which pays that much of the sale. Online only (the kind is not offered
 * offline: the item goes into stock on the server, which checks the
 * permission, the item and the business's cap per sale).
 */
async function searchTillCatalogue(query: string, signal: AbortSignal): Promise<POSProduct[]> {
  const registerId = readDeviceRegister();
  const query$ = new URLSearchParams({ search: query, limit: "8", stockStatus: "all", ...(registerId ? { registerId } : {}) });
  const response = await fetch(`/api/pos/products?${query$}`, { signal });
  const body = (await response.json().catch(() => null)) as { data?: { products?: POSProduct[] } } | null;
  if (!response.ok) throw new Error("Could not search the catalogue");
  return body?.data?.products ?? [];
}

export default function TradeInTenderPanel(context: TenderSlotContext) {
  const tSafe = useFallbackTranslator(useTranslations());
  const { remaining, currency } = context;
  const [item, setItem] = React.useState<TradeInItemDraft | null>(null);
  const [value, setValue] = React.useState<number | undefined>(undefined);
  const push = React.useEffectEvent((amount: number, meta: Record<string, unknown>, blocked: string | null) => {
    context.setAmount(amount);
    context.setMeta(meta);
    context.setBlocked(blocked);
  });

  const amount = quantizeToCurrency(value ?? 0, currency);
  const problem = !item
    ? tSafe("sales.tradeIn.chooseItem", "Choose the item traded in")
    : !tradeInIdentityValid(item)
      ? tSafe("electronics.tradeIn.validSerial", "Enter a valid serial number or all required IMEIs")
      : !(amount > 0)
      ? tSafe("sales.tradeIn.valueNeeded", "Enter what it is worth")
      : amount > remaining + 1e-9
        ? tSafe("sales.tradeIn.overRemaining", "A trade-in pays at most what is left to pay")
        : null;

  React.useEffect(() => {
    push(problem ? 0 : amount, problem ? {} : (tradeInMeta(item) ?? {}), problem);
  }, [problem, amount, item]);

  return (
    <div className="space-y-3" data-testid="pos-trade-in">
      <TradeInFields value={item} onChange={setItem} search={searchTillCatalogue} idPrefix="pos-trade-in" />
      {item ? (
        <div>
          <label className="mb-1.5 block text-small font-medium text-muted-foreground" htmlFor="pos-trade-in-value">
            {tSafe("sales.tradeIn.value", "Value allowed for it")}
          </label>
          <NumberInput
            id="pos-trade-in-value"
            value={value}
            onValueChange={setValue}
            min={0}
            inputMode="decimal"
            className="h-12 rounded-xl text-base font-semibold tabular-nums"
            placeholder="0"
          />
        </div>
      ) : null}
    </div>
  );
}

