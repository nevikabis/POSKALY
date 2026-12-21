import { useSyncExternalStore } from "react";
import type { POSProduct, POSVariant } from "@/lib/pos/pos-types";

/** What the picker hands back to the till's add (components/pos/till-extensions.tsx `TillAddExtra`). */
type TillAddExtra = { pieces?: ReadonlyArray<{ id: string; code?: string; length: number }> };

/**
 * BT HF (D-761): what the till's hardware module holds between its add interceptor, its toolbar button and its dialogs: the
 * switches as the host last saw them (pieces on, offline), the items with pieces at the branch (null: not read yet, so
 * nothing is asked), the item waiting for its pieces, and whether the Charges dialog is open. A module-level store, as the
 * auto parts module's (the extension's parts are separate components).
 */

export interface PendingPick {
  product: POSProduct;
  variant?: POSVariant;
  proceed: (extra: TillAddExtra | null) => void;
}

interface State {
  piecesOn: boolean;
  offline: boolean;
  available: ReadonlySet<string> | null;
  pick: PendingPick | null;
  chargesOpen: boolean;
}

let state: State = { piecesOn: false, offline: false, available: null, pick: null, chargesOpen: false };
const listeners = new Set<() => void>();

export function setTillHardwareState(patch: Partial<State>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

export function tillHardwareState(): State {
  return state;
}

export function useTillHardwareState(): State {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
    () => state,
  );
}
