import { useSyncExternalStore } from "react";
import type { FitmentSnapshot } from "@/lib/auto-parts/fitment/fitment-rules";

/**
 * BT P Auto Parts (D-777): what the till's auto parts module holds between its toolbar button, its dialogs and the
 * finished-sale listener: the vehicle chosen for the sale in progress (a customer's vehicle and/or a model), the odometer
 * read at the counter, which dialog is open, and the core deposit to take after a sale. A module-level store (the till
 * extension's parts are separate components); cleared once a sale is finished.
 *
 * The fitment snapshot for the offline cascade is kept in localStorage per business (`snapshotKey`), refreshed when the
 * server's version differs (fitment-rules.ts `cascadeStep`, `partsFitting` read it offline).
 */

export interface ChosenVehicle {
  customerVehicleId: string | null;
  vehicleModelId: string | null;
  title: string;
  customerId: string | null;
}

export interface PendingDeposit {
  saleId: string;
  number: string;
  lines: Array<{ saleLineId?: string; productId: string; name: string; qty: number; amount: number }>;
}

interface State {
  vehicle: ChosenVehicle | null;
  odometerKm: number | null;
  dialog: "vehicle" | "numbers" | null; // BT HP2 (D-750): "numbers", the Part number dialog
  deposit: PendingDeposit | null;
}

let state: State = { vehicle: null, odometerKm: null, dialog: null, deposit: null };
const listeners = new Set<() => void>();

export function setTillVehicleState(patch: Partial<State>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

export function tillVehicleState(): State {
  return state;
}

export function useTillVehicleState(): State {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
    () => state,
  );
}

const SNAPSHOT_PREFIX = "posify.autoParts.fitment.";

export function snapshotKey(scope: string): string {
  return `${SNAPSHOT_PREFIX}${scope}`;
}

export function readSnapshot(scope: string): (FitmentSnapshot & { version: string }) | null {
  try {
    const raw = globalThis.localStorage?.getItem(snapshotKey(scope));
    return raw ? (JSON.parse(raw) as FitmentSnapshot & { version: string }) : null;
  } catch {
    return null;
  }
}

export function writeSnapshot(scope: string, snapshot: FitmentSnapshot & { version: string }): void {
  try {
    globalThis.localStorage?.setItem(snapshotKey(scope), JSON.stringify(snapshot));
  } catch {
    // A full storage keeps the old copy: the online cascade still answers.
  }
}

/** Core rules the till knows (product id → deposit per unit), read once per till session. */
let coreRules: Map<string, number> | null = null;
export function cachedCoreRules(): Map<string, number> | null {
  return coreRules;
}
export function setCachedCoreRules(rules: Map<string, number>): void {
  coreRules = rules;
}
