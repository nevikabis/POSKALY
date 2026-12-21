"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { HandCoins } from "@/components/icons/i/hand-coins";
import { Split } from "@/components/icons/i/split";
import { Users } from "@/components/icons/i/users";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast-notification";
import { describeRefusal } from "@/lib/api/client";
import { rstT3Api } from "@/lib/restaurant/rst-t3-client";
import type { TabBill } from "@/lib/restaurant/tab-bill";
import { CheckoutPartsDialog } from "./checkout-parts-dialog";
import { PayTipDialog } from "./pay-tip-dialog";
import { PayTogetherDialog } from "./pay-together-dialog";

/** The ways a part, a tip or a group payment may use: those that hold no balance (Settings → Payments says which are on). */
const NO_BALANCE = ["cash", "card", "bkash", "nagad", "bank", "manual"];

/**
 * rst-t3: a table's order in review, over its totals: the service charge (Settings → Restaurant; a manager waives it),
 * the tip on top (Posmic's checkout tip), and the bill split (equal parts, by seat, any amount) and paying several tabs
 * together. The till's own payment then charges the bill and the tip.
 */
export function TabChargesRows({
  bill,
  tip,
  onTip,
  version,
  registerId,
  registerSessionId,
  locationId,
  enabledTenders,
  tenderLabel,
  canWaive,
  formatPrice,
  onChanged,
  onPaid,
}: {
  bill: TabBill;
  tip: number;
  onTip: (tip: number) => void;
  version: number;
  registerId: string;
  registerSessionId: string | null;
  locationId: string;
  enabledTenders: readonly string[];
  tenderLabel: (kind: string) => string;
  canWaive: boolean;
  formatPrice: (amount: number) => string;
  onChanged: () => void;
  onPaid: () => void;
}) {
  const t = useTranslations("restaurant.till.charges");
  const [tipOpen, setTipOpen] = useState(false);
  const [splitOpen, setSplitOpen] = useState(false);
  const [togetherOpen, setTogetherOpen] = useState(false);
  const [waiving, setWaiving] = useState(false);
  const charge = bill.serviceCharge;
  const tenders = NO_BALANCE.filter((kind) => enabledTenders.includes(kind));

  async function toggleWaive() {
    setWaiving(true);
    try {
      await rstT3Api.waiveServiceCharge(bill.tabId, { version, waived: !charge.waived }, registerId);
      onChanged();
    } catch (error) {
      toast.error(describeRefusal(error, t("waiveFailed")));
    } finally {
      setWaiving(false);
    }
  }

  return (
    <>
      {charge.percent > 0 ? (
        <div className="flex min-h-11 items-center justify-between gap-2 text-body" data-service-charge={charge.amount}>
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <span className="truncate">{charge.waived ? t("serviceChargeWaived") : t("serviceCharge", { percent: charge.percent })}</span>
            {canWaive ? (
              <Button type="button" size="sm" variant="quiet" disabled={waiving} onClick={() => void toggleWaive()} data-service-charge-waive="">
                {charge.waived ? t("restore") : t("waive")}
              </Button>
            ) : null}
          </span>
          <span className="font-semibold tabular-nums">{formatPrice(charge.amount)}</span>
        </div>
      ) : null}
      <div className="flex min-h-11 items-center justify-between gap-2 text-body" data-tab-tip={tip}>
        <Button type="button" size="sm" variant="quiet" onClick={() => setTipOpen(true)} data-tab-tip-add="">
          <HandCoins className="size-4" />
          {tip > 0 ? t("tip") : t("addTip")}
        </Button>
        {tip > 0 ? <span className="font-semibold tabular-nums">{formatPrice(tip)}</span> : null}
      </div>
      <div className="flex flex-wrap gap-1.5 py-1">
        <Button type="button" size="sm" variant="outline" onClick={() => setSplitOpen(true)} data-tab-split="">
          <Split className="size-4" />
          {t("split")}
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={() => setTogetherOpen(true)} data-tab-together="">
          <Users className="size-4" />
          {t("together")}
        </Button>
      </div>
      <PayTipDialog open={tipOpen} billTotal={bill.totals.total} presets={bill.tipPresets} current={tip} formatPrice={formatPrice} onClose={() => setTipOpen(false)} onApply={onTip} />
      <CheckoutPartsDialog
        open={splitOpen}
        tabId={bill.tabId}
        version={version}
        registerId={registerId}
        registerSessionId={registerSessionId}
        tenders={tenders}
        tenderLabel={tenderLabel}
        formatPrice={formatPrice}
        onClose={() => setSplitOpen(false)}
        onChanged={onChanged}
        onPaid={onPaid}
      />
      <PayTogetherDialog
        open={togetherOpen}
        tabId={bill.tabId}
        locationId={locationId}
        registerId={registerId}
        registerSessionId={registerSessionId}
        tenders={tenders}
        tenderLabel={tenderLabel}
        formatPrice={formatPrice}
        onClose={() => setTogetherOpen(false)}
        onPaid={onPaid}
      />
    </>
  );
}
