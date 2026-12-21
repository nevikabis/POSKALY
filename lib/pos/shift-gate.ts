/**
 * The shift gate (shift audit R1, G2/G3): what the till shows when no drawer
 * is open on its register. The cashier opens a shift, or, where Settings →
 * POS does not require one, sells without it; a business that requires one
 * gets no way past the gate but opening it.
 *
 * "Sell without a shift" is remembered for the browser tab and per register
 * (sessionStorage), so the gate does not come back after every sale; once a
 * drawer opens here the choice is forgotten, so closing that shift brings the
 * gate back.
 */

export interface ShiftGateInput {
  /** A drawer is open on this register (online, or as the till last knew it offline). */
  hasSession: boolean;
  /** The server has not answered yet for this register. */
  loading: boolean;
  /** The cashier chose to sell without a shift in this tab. */
  skipped: boolean;
  requireOpenRegister: boolean;
  /** The operator holds `pos.open_register`. */
  canOpen: boolean;
  /** A drawer closed offline whose close the server has not taken yet. */
  closePending: boolean;
  isOffline: boolean;
}

export interface ShiftGateState {
  show: boolean;
  /** "Start shift" is offered and enabled. */
  canStart: boolean;
  /** "Sell without a shift" is offered. */
  canSkip: boolean;
  /** Why "Start shift" is off, when it is. */
  blockedBy: "permission" | "closePending" | null;
}

export function shiftGateState(input: ShiftGateInput): ShiftGateState {
  const canSkip = !input.requireOpenRegister;
  // Online, the server would hand back the drawer this till closed offline: it waits for that close.
  const closeWaits = input.closePending && !input.isOffline;
  const blockedBy = !input.canOpen ? "permission" : closeWaits ? "closePending" : null;
  const show = !input.hasSession && !input.loading && !(input.skipped && canSkip);
  return { show, canStart: blockedBy === null, canSkip, blockedBy };
}

const SKIP_KEY = "pos:shift-gate-skipped";

export function readShiftSkipped(registerId: string): boolean {
  try {
    return window.sessionStorage.getItem(`${SKIP_KEY}:${registerId}`) === "1";
  } catch {
    return false;
  }
}

export function writeShiftSkipped(registerId: string, skipped: boolean) {
  try {
    const key = `${SKIP_KEY}:${registerId}`;
    if (skipped) window.sessionStorage.setItem(key, "1");
    else window.sessionStorage.removeItem(key);
  } catch {
    // Storage blocked: the gate asks again on the next render that needs it.
  }
}

/**
 * Shift R5 (G11): a drawer the till finds open that is not this cashier's
 * shift today: opened on an earlier day, or by someone else. The cashier
 * carries on in it or counts and closes it; null when it is plainly theirs.
 */
export type StaleDrawer = "earlierDay" | "otherCashier" | null;

export function staleDrawerReason(params: { openedAt: string; openedById?: string | null; operatorId?: string | null; now?: Date }): StaleDrawer {
  const now = params.now ?? new Date();
  const opened = new Date(params.openedAt);
  if (Number.isFinite(opened.getTime()) && opened.getTime() < now.getTime() && opened.toDateString() !== now.toDateString()) return "earlierDay";
  if (params.openedById && params.operatorId && params.openedById !== params.operatorId) return "otherCashier";
  return null;
}

const STALE_OK_KEY = "pos:stale-drawer-ok";

/** "Carry on in it", remembered for the tab, per drawer and cashier. */
export function readStaleAccepted(sessionKey: string, operatorId: string): boolean {
  try {
    return window.sessionStorage.getItem(`${STALE_OK_KEY}:${sessionKey}:${operatorId}`) === "1";
  } catch {
    return false;
  }
}

export function writeStaleAccepted(sessionKey: string, operatorId: string) {
  try {
    window.sessionStorage.setItem(`${STALE_OK_KEY}:${sessionKey}:${operatorId}`, "1");
  } catch {
    // Storage blocked: the prompt asks again next time.
  }
}
