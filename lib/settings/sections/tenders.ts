import { isRecord } from "@/lib/utils";
import { addProblem, has, readBoolean, requireBoolean, type SectionProblems } from "./shared";

/**
 * Settings → Tenders: which ways of paying the till offers, how cash is
 * rounded, whether a sale may be part-paid now (a deposit) and settled
 * later, and how long store credit refunded on a return stays good.
 * Client-safe: the till and the tab read it, the API validates with it.
 *
 * The kinds are T1's tender registry's (lib/sales/tenders.ts): T1 implements
 * cash, card, bank, manual and credit (a customer's due); L1 registers
 * store_credit, loyalty and gift_card. A kind switched on here that no
 * module has registered is simply not offered.
 */
export const TENDER_KINDS = [
  "cash",
  "card",
  "bkash",
  "nagad",
  "bank",
  "manual",
  "store_credit",
  "loyalty",
  "gift_card",
  // BT port wave 4: an item traded in at a sale (lib/trade-ins), and the financed part of an installment sale (lib/installments).
  "trade_in",
  "installment",
  // BT port wave 9: a sale charged to a hotel guest's room folio, and a folio's final bill (lib/hotel/folio/room-charge-tender.ts).
  "room_charge",
  // Catering port (posmic D-806): a catering event's received advance applied to its final bill (lib/catering/close/catering-advance-tender.ts).
  "catering_advance",
  "credit",
] as const;

export type TenderKind = (typeof TENDER_KINDS)[number];

export const NON_MONEY_DRAWER_TENDERS = ["trade_in", "store_credit", "loyalty", "gift_card", "installment"] as const satisfies readonly TenderKind[];
export function drawerMoneyTender(kind: TenderKind): boolean {
  return !(NON_MONEY_DRAWER_TENDERS as readonly TenderKind[]).includes(kind);
}

/** The steps cash may be rounded to; 0 is no rounding. */
export const CASH_ROUNDING_INCREMENTS = [0, 0.01, 0.05, 0.1, 0.25, 0.5, 1, 5, 10, 50, 100] as const;
export const CASH_ROUNDING_MODES = ["nearest", "up", "down"] as const;
export type CashRoundingMode = (typeof CASH_ROUNDING_MODES)[number];

export interface CashRounding {
  increment: number;
  mode: CashRoundingMode;
}

export interface TenderSettings {
  /** In the till's order. Never empty: with none the till could not take a sale. */
  enabled: TenderKind[];
  cashRounding: CashRounding;
  allowDeposits: boolean;
  /**
   * Days store credit refunded on a till return stays good, to the end of the
   * last of them in the business's time zone; 0 = it never lapses.
   */
  storeCreditExpiryDays: number;
  /** BT port wave 4 (posmic CG-44): the most the trade-ins on one sale may come to; 0 = no cap. */
  tradeInCap: number;
  /**
   * HC lane B (D-811, HC-01): Room charge (the hotel module's `room_charge`, outside `enabled`'s catalogue) is offered at the
   * till and on the restaurant's bill while the shop's `hotel.pms` is on, unless the shop switched it off here. On by default,
   * so a hotel needs no preset change; a shop without the hotel module never sees it.
   */
  roomCharge: boolean;
}

export const STORE_CREDIT_EXPIRY_DAYS_BOUNDS = { min: 0, max: 3650 } as const;

export const DEFAULT_TENDER_SETTINGS: TenderSettings = {
  enabled: ["cash", "card"],
  cashRounding: { increment: 0, mode: "nearest" },
  allowDeposits: false,
  storeCreditExpiryDays: 0,
  tradeInCap: 0,
  roomCharge: true,
};

function isExpiryDays(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= STORE_CREDIT_EXPIRY_DAYS_BOUNDS.min &&
    value <= STORE_CREDIT_EXPIRY_DAYS_BOUNDS.max
  );
}

/**
 * The store credit expiry in force (G16, loyalty audit 2026-10-19). It moved
 * from Settings → Loyalty (`loyalty.storeCreditExpiryDays`) to Settings →
 * Payments: store credit is not points. A business that set it on Loyalty and
 * has not saved it on Payments since keeps that value; the first save on
 * Payments writes `tenders.storeCreditExpiryDays`, which wins from then on.
 */
export function storeCreditExpiryDaysOf(settings: { tenders?: unknown; loyalty?: unknown } | null | undefined): number {
  const tenders = isRecord(settings?.tenders) ? settings.tenders : {};
  if (isExpiryDays(tenders.storeCreditExpiryDays)) return tenders.storeCreditExpiryDays;
  const legacy = isRecord(settings?.loyalty) ? settings.loyalty.storeCreditExpiryDays : undefined;
  return isExpiryDays(legacy) ? legacy : DEFAULT_TENDER_SETTINGS.storeCreditExpiryDays;
}

export function isTenderKind(value: unknown): value is TenderKind {
  return typeof value === "string" && (TENDER_KINDS as readonly string[]).includes(value);
}

function isRoundingIncrement(value: unknown): value is number {
  return typeof value === "number" && (CASH_ROUNDING_INCREMENTS as readonly number[]).includes(value);
}

function isRoundingMode(value: unknown): value is CashRoundingMode {
  return typeof value === "string" && (CASH_ROUNDING_MODES as readonly string[]).includes(value);
}

/** The kinds in the catalogue's order, known ones only, each once. */
function orderedKinds(values: readonly unknown[]): TenderKind[] {
  const wanted = new Set(values.filter(isTenderKind));
  return TENDER_KINDS.filter((kind) => wanted.has(kind));
}

export function normalizeTenderSettings(raw: unknown): TenderSettings {
  const stored = isRecord(raw) ? raw : {};
  const enabled = Array.isArray(stored.enabled) ? orderedKinds(stored.enabled) : [];
  const rounding = isRecord(stored.cashRounding) ? stored.cashRounding : {};
  return {
    enabled: enabled.length > 0 ? enabled : [...DEFAULT_TENDER_SETTINGS.enabled],
    cashRounding: {
      increment: isRoundingIncrement(rounding.increment) ? rounding.increment : 0,
      mode: isRoundingMode(rounding.mode) ? rounding.mode : "nearest",
    },
    allowDeposits: readBoolean(stored.allowDeposits, DEFAULT_TENDER_SETTINGS.allowDeposits),
    storeCreditExpiryDays: isExpiryDays(stored.storeCreditExpiryDays)
      ? stored.storeCreditExpiryDays
      : DEFAULT_TENDER_SETTINGS.storeCreditExpiryDays,
    tradeInCap: typeof stored.tradeInCap === "number" && Number.isFinite(stored.tradeInCap) && stored.tradeInCap >= 0 ? stored.tradeInCap : 0,
    roomCharge: readBoolean(stored.roomCharge, DEFAULT_TENDER_SETTINGS.roomCharge),
  };
}

/**
 * HC lane B (D-811, HC-01): whether Room charge is offered: the hotel module on (`hotelOn`, the type's `hotel.pms`) and the shop
 * has not switched it off in Settings → Ways to pay. The till, the payment dialog, the restaurant's bill and the server's tender
 * check all ask this one rule.
 */
export function roomChargeOffered(tenders: unknown, hotelOn: boolean): boolean {
  return hotelOn && normalizeTenderSettings(tenders).roomCharge;
}

export function isTenderEnabled(tenders: unknown, kind: TenderKind): boolean {
  return normalizeTenderSettings(tenders).enabled.includes(kind);
}

/** Validates a Settings → Tenders save in place. */
export function tenderProblems(data: Record<string, unknown>): SectionProblems {
  const problems: SectionProblems = {};
  if (has(data, "enabled")) {
    if (!Array.isArray(data.enabled) || data.enabled.some((kind) => !isTenderKind(kind))) {
      addProblem(problems, "tenders.enabled", "Unknown tender kind");
    } else {
      const enabled = orderedKinds(data.enabled);
      if (enabled.length === 0) {
        addProblem(problems, "tenders.enabled", "Keep at least one way to pay switched on");
      } else {
        data.enabled = enabled;
      }
    }
  }
  if (has(data, "cashRounding")) {
    const rounding = data.cashRounding;
    if (!isRecord(rounding)) {
      addProblem(problems, "tenders.cashRounding", "Cash rounding is a step and a direction");
    } else {
      const cleaned: Record<string, unknown> = {};
      if (has(rounding, "increment")) {
        const increment = Number(rounding.increment);
        if (!isRoundingIncrement(increment)) {
          addProblem(problems, "tenders.cashRounding.increment", "Pick one of the rounding steps offered");
        } else {
          cleaned.increment = increment;
        }
      }
      if (has(rounding, "mode")) {
        if (!isRoundingMode(rounding.mode)) {
          addProblem(problems, "tenders.cashRounding.mode", "Round to the nearest step, up or down");
        } else {
          cleaned.mode = rounding.mode;
        }
      }
      data.cashRounding = cleaned;
    }
  }
  requireBoolean(data, "allowDeposits", problems, "tenders.allowDeposits");
  requireBoolean(data, "roomCharge", problems, "tenders.roomCharge");
  if (has(data, "storeCreditExpiryDays") && !isExpiryDays(data.storeCreditExpiryDays)) {
    addProblem(
      problems,
      "tenders.storeCreditExpiryDays",
      `Store credit expiry is a whole number of days between ${STORE_CREDIT_EXPIRY_DAYS_BOUNDS.min} and ${STORE_CREDIT_EXPIRY_DAYS_BOUNDS.max}`,
    );
  }
  return problems;
}

/**
 * The cash due after rounding, and the rounding line (positive when the
 * customer pays more). Computed in minor units so 0.05 steps never drift: an
 * amount of 10.03 rounds to 10.05 nearest, 10.00 down, 10.05 up. Only the
 * cash part of a sale is rounded; T1 decides which amount that is.
 */
export function applyCashRounding(
  amount: number,
  rounding: CashRounding,
  decimals = 2,
): { rounded: number; adjustment: number } {
  const factor = 10 ** Math.max(0, Math.trunc(decimals));
  const minor = Math.round(amount * factor);
  const step = Math.round(rounding.increment * factor);
  if (!Number.isFinite(minor) || step <= 1) {
    return { rounded: minor / factor, adjustment: 0 };
  }
  const sign = minor < 0 ? -1 : 1;
  const magnitude = Math.abs(minor);
  const steps =
    rounding.mode === "up"
      ? Math.ceil(magnitude / step)
      : rounding.mode === "down"
        ? Math.floor(magnitude / step)
        : Math.floor(magnitude / step + 0.5);
  const roundedMinor = sign * steps * step;
  return { rounded: roundedMinor / factor, adjustment: (roundedMinor - minor) / factor };
}
