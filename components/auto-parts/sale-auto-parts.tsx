"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { useShell } from "@/components/shell/shell-provider";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { apGet, num, type CoreDeposit } from "@/lib/auto-parts/auto-parts-api";
import type { SaleDetail } from "@/lib/sales/sale-read";
import { CoreDepositDialog } from "./till-core-deposit-dialog";

type VehicleLine = { label: string | null; odometerKm: number | null };
type Rule = { productId: string; amount: string };

export function SaleAutoParts({ sale, fp, canCharge, canReadRules = canCharge, registerSessionId, onCharged }: {
  sale: Pick<SaleDetail, "id" | "number" | "lines" | "status">;
  fp: (amount: number) => string;
  canCharge: boolean;
  canReadRules?: boolean;
  registerSessionId?: string | null;
  onCharged?: () => void;
}) {
  const t = useTranslations("autoParts.sale");
  const features = useShell()?.features;
  const vehiclesOn = features?.includes("autoparts.vehicles") === true;
  const coresOn = features?.includes("autoparts.cores") === true;
  const [data, setData] = useState<{ saleId: string; vehicles: VehicleLine[]; deposits: CoreDeposit[]; rules: Rule[] } | null>(null);
  const [loadedAgain, reload] = useState(0);
  const [taking, setTaking] = useState(false);

  useEffect(() => {
    if (!vehiclesOn && !coresOn) return;
    let live = true;
    void Promise.all([
      vehiclesOn ? apGet<{ lines: VehicleLine[] }>(`/sales/${sale.id}/vehicle`) : { lines: [] },
      coresOn ? apGet<{ deposits: CoreDeposit[] }>("/cores", { saleId: sale.id, status: "all" }) : { deposits: [] },
      coresOn && canCharge && canReadRules ? apGet<{ rules: Rule[] }>("/cores/rules") : { rules: [] },
    ]).then(([vehicles, deposits, rules]) => {
      if (live) setData({ saleId: sale.id, vehicles: vehicles.lines, deposits: deposits.deposits, rules: rules.rules });
    }).catch((error) => { if (live) toast.error(describeApiError(error, t("loadFailed"))); });
    return () => { live = false; };
  }, [sale.id, vehiclesOn, coresOn, canCharge, canReadRules, loadedAgain, t]);

  if (data?.saleId !== sale.id) return null;
  const vehicles = [...new Set(data.vehicles.flatMap((line) => {
    const label = [line.label, line.odometerKm === null ? null : t("odometer", { km: line.odometerKm })].filter(Boolean).join(" · ");
    return label ? [label] : [];
  }))];
  const pending = sale.lines.flatMap((line) => {
    const rule = data.rules.find((entry) => entry.productId === line.productId);
    const qty = line.qty - line.returnedQty;
    if (!rule || qty <= 0 || data.deposits.some((deposit) => deposit.saleLineId === line.id)) return [];
    return [{ saleLineId: line.id, productId: line.productId, name: line.name, qty, amount: qty * num(rule.amount) }];
  });
  const canTake = canCharge && pending.length > 0 && sale.status !== "voided";
  if (!vehicles.length && !data.deposits.length && !canTake) return null;
  return (
    <section className="space-y-3 rounded-control border p-3 text-small" data-testid="sale-auto-parts">
      {vehicles.length > 0 ? (
        <div>
          <h3 className="font-semibold">{t("vehicle")}</h3>
          <ul>{vehicles.map((label) => <li key={label}>{label}</li>)}</ul>
        </div>
      ) : null}
      {data.deposits.length > 0 || canTake ? (
        <div className="space-y-2">
          <h3 className="font-semibold">{t("coreDeposit")}</h3>
          {data.deposits.map((deposit) => (
            <div key={deposit.id}>
              <span className="font-medium">{deposit.itemName}</span>{" "}
              {t("amounts", { held: fp(num(deposit.heldAmount)), refunded: fp(num(deposit.refundedAmount)), kept: fp(num(deposit.forfeitedAmount)) })}
            </div>
          ))}
          {canTake ? <Button size="sm" variant="secondary" onClick={() => setTaking(true)}>{t("takeDeposit")}</Button> : null}
        </div>
      ) : null}
      {taking && canTake ? (
        <CoreDepositDialog
          key={sale.id}
          deposit={{ saleId: sale.id, number: sale.number, lines: pending }}
          fp={fp}
          registerSessionId={registerSessionId}
          onClose={() => setTaking(false)}
          onCharged={() => { reload((count) => count + 1); onCharged?.(); }}
        />
      ) : null}
    </section>
  );
}
