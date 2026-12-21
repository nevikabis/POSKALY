"use client";

import { useTranslations } from "next-intl";
import { Badge } from "@/components/restaurant/ui/badge";
import { dec, type TillTrade } from "@/lib/hardware/trade-api";

/**
 * BT HP2 (D-750): a customer's trade in one line: the trade (Contractor, Garage, Fleet…), the price list it buys at, the
 * credit left of the limit, the payment terms, the open projects and, when the shop allows it, "Below the floor allowed".
 * The till's chip and a fleet's page show the same.
 */
export function TradeTermsLine({ trade, fp }: { trade: TillTrade; fp?: (amount: number) => string }) {
  const t = useTranslations("hardware.trade");
  if (!trade.tradeType) return null;
  const money = (value: string) => (fp ? fp(dec(value)) : dec(value).toLocaleString());
  const parts = [
    trade.terms?.priceListName ? t("priceList", { name: trade.terms.priceListName }) : null,
    dec(trade.credit.limit) > 0 ? t("creditLeft", { left: money(trade.credit.available), limit: money(trade.credit.limit) }) : t("noCredit"),
    trade.credit.paymentTermsDays > 0 ? t("terms", { days: trade.credit.paymentTermsDays }) : null,
    trade.openProjects ? t("projects", { count: trade.openProjects }) : null,
  ].filter(Boolean);
  return (
    <div className="flex flex-wrap items-center gap-2 text-small" data-testid="trade-terms-line" data-trade-type={trade.tradeType}>
      <Badge variant="violet">{trade.label}</Badge>
      <span className="text-ink-2">{parts.join(" · ")}</span>
      {trade.floorPolicy === "allow" ? <Badge variant="warning">{t("belowFloorAllowed")}</Badge> : null}
    </div>
  );
}
