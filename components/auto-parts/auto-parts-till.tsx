"use client";

import { useEffect } from "react";
import dynamic from "next/dynamic";
import { Car } from "@/components/icons/i/car";
import { useTranslations } from "next-intl";
import { useShell } from "@/components/shell/shell-provider";
import { onTillSaleFinished, registerTillExtension, type TillExtensionContext } from "@/components/pos/till-extensions";
import { Button } from "@/components/restaurant/ui/button";
import { apGet, apPost, num } from "@/lib/auto-parts/auto-parts-api";
import { cachedCoreRules, setCachedCoreRules, setTillVehicleState, tillVehicleState, useTillVehicleState } from "@/lib/auto-parts/till-vehicle-store";

/**
 * BT P Auto Parts (D-777): the till's auto parts module, mounted with the till's other modules (components/pos/
 * pos-extensions.ts). Only an auto parts shop (the type-only feature `autoparts.vehicles`) draws anything: a Vehicle
 * button in the cart's toolbar (the vehicle chosen for this sale), the vehicle dialog (the customer's vehicles, the search
 * make → model → year → category → part with the verified badge, offline from the snapshot) and, after a sale with a part
 * that carries a core, the deposit dialog (`autoparts.cores`). The dialogs are chunks of their own, fetched only here.
 *
 * Once a sale is finished online, the chosen vehicle is linked to its lines (with the odometer read at the counter) and
 * the vehicle is cleared for the next sale. A sale queued offline keeps no vehicle (its lines' ids are the server's).
 */
const TillVehicleDialog = dynamic(() => import("./till-vehicle-dialog").then((module) => module.TillVehicleDialog), { ssr: false });
// BT HP2 (D-750): the Part number dialog (an old OEM number → the current part and its alternates), a chunk of its own.
const TillPartNumberDialog = dynamic(() => import("./till-part-number-dialog").then((module) => module.TillPartNumberDialog), { ssr: false });
const TillCoreDepositDialog = dynamic(() => import("./till-core-deposit-dialog").then((module) => module.TillCoreDepositDialog), { ssr: false });

export const AUTO_PARTS_VEHICLES = "autoparts.vehicles";
export const AUTO_PARTS_CORES = "autoparts.cores";

function useFeatures() {
  const features = useShell()?.features ?? [];
  return { vehicles: features.includes(AUTO_PARTS_VEHICLES), cores: features.includes(AUTO_PARTS_CORES) };
}

function VehicleToolbarButton(_context: TillExtensionContext) {
  const t = useTranslations("autoParts.till");
  const { vehicles } = useFeatures();
  const { vehicle } = useTillVehicleState();
  if (!vehicles) return null;
  return (
    <>
      <Button type="button" variant="secondary" size="sm" onClick={() => setTillVehicleState({ dialog: "vehicle" })} data-testid="auto-parts-vehicle-button">
        <Car aria-hidden />
        <span className="max-w-[160px] truncate">{vehicle ? vehicle.title : t("vehicle")}</span>
      </Button>
      <Button type="button" variant="secondary" size="sm" onClick={() => setTillVehicleState({ dialog: "numbers" })} data-testid="auto-parts-number-button">
        <span>{t("partNumber")}</span>
      </Button>
    </>
  );
}

function AutoPartsHost(context: TillExtensionContext) {
  const { vehicles, cores } = useFeatures();
  const { dialog, deposit } = useTillVehicleState();

  // The core rules, once per till session (online); a till that cannot read them takes no deposit.
  useEffect(() => {
    if (!cores || context.isOffline || cachedCoreRules()) return;
    apGet<{ rules: Array<{ productId: string; amount: string }> }>("/cores/rules")
      .then((answer) => setCachedCoreRules(new Map(answer.rules.map((rule) => [rule.productId, num(rule.amount)]))))
      .catch(() => undefined);
  }, [cores, context.isOffline]);

  useEffect(() => {
    if (!vehicles && !cores) return;
    return onTillSaleFinished((sale) => {
      const { vehicle, odometerKm } = tillVehicleState();
      if (sale.synced && sale.saleId && vehicle && vehicles) {
        void apPost(`/sales/${sale.saleId}/vehicle`, { customerVehicleId: vehicle.customerVehicleId, vehicleModelId: vehicle.vehicleModelId, odometerKm }).catch(() => undefined);
      }
      const rules = cores ? cachedCoreRules() : null;
      const lines = rules ? sale.lines.filter((line) => rules.has(line.productId)).map((line) => ({ productId: line.productId, name: line.name, qty: line.qty, amount: line.qty * (rules.get(line.productId) ?? 0) })) : [];
      setTillVehicleState({ vehicle: null, odometerKm: null, deposit: sale.synced && sale.saleId && lines.length ? { saleId: sale.saleId, number: sale.number, lines } : null });
    });
  }, [vehicles, cores]);

  return (
    <>
      {vehicles && dialog === "vehicle" ? <TillVehicleDialog {...context} /> : null}
      {vehicles && dialog === "numbers" ? <TillPartNumberDialog {...context} /> : null}
      {cores && deposit ? <TillCoreDepositDialog {...context} deposit={deposit} /> : null}
    </>
  );
}

registerTillExtension({ name: "auto-parts", toolbar: VehicleToolbarButton, host: AutoPartsHost });
