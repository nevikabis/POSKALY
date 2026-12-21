/**
 * Roles review 11: per-role limits at the till, set on Staff → Roles
 * (`Role.limits`), and roles review 10: what a manager's approval must cover.
 *
 * Four limits, each optional:
 *  - `maxDiscountPercent`: the most a sale's discounts (lines and the sale's
 *    own) take off its subtotal. Empty: the business-wide cap (Settings → POS
 *    `discountCapPercent`), as before roles had limits.
 *  - `maxRefundAmount`: the most one return gives back, in the business's
 *    currency. Empty: no limit.
 *  - `maxCashOutAmount`: the most one cash-out takes from the drawer. Empty: no limit.
 *  - `maxPriceChangePercent`: the most a typed price moves from the price the
 *    line would carry (the customer's group price, else the list price), up or
 *    down. Empty: no limit.
 *
 * A role's limit replaces the business-wide default for its holders, higher
 * or lower. At a branch where someone has a branch till role
 * (lib/access/branch-roles.ts), their till limits come from that role. The
 * Owner carries no role limits: only the business-wide discount cap.
 *
 * Going past a limit, or doing something the role lacks the key for, is not
 * a dead end at the till: a colleague who holds the key and a limit that
 * covers it approves that one action with their register PIN
 * (lib/pos/manager-approval.ts). Client-safe: the roles page, the till and
 * the server read the same rules.
 */

export const ROLE_LIMIT_KEYS = ["maxDiscountPercent", "maxRefundAmount", "maxCashOutAmount", "maxPriceChangePercent"] as const;
export type RoleLimitKey = (typeof ROLE_LIMIT_KEYS)[number];

/** As stored on a role: a number, or nothing (null/absent) for the default. */
export type RoleLimits = Partial<Record<RoleLimitKey, number | null>>;

export const PERCENT_LIMIT_KEYS: readonly RoleLimitKey[] = ["maxDiscountPercent", "maxPriceChangePercent"];
export const isPercentLimit = (key: RoleLimitKey) => PERCENT_LIMIT_KEYS.includes(key);
export const MAX_LIMIT_AMOUNT = 1_000_000_000_000;

/** The key a limit belongs to: a limit on a role without the key changes nothing until it has it. */
export const LIMIT_PERMISSION: Record<RoleLimitKey, string> = {
  maxDiscountPercent: "pos.discount",
  maxRefundAmount: "pos.return",
  maxCashOutAmount: "pos.cash_in_out",
  maxPriceChangePercent: "pos.price_override",
};

/** Known keys with a usable number only; anything else reads as "the default". */
export function normalizeRoleLimits(raw: unknown): RoleLimits {
  const source = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const limits: RoleLimits = {};
  for (const key of ROLE_LIMIT_KEYS) {
    const value = source[key];
    if (value === null || value === undefined || value === "") continue;
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0) continue;
    limits[key] = Math.min(number, isPercentLimit(key) ? 100 : MAX_LIMIT_AMOUNT);
  }
  return limits;
}

/** The limits someone works under at a till, with the defaults filled in; null is "no limit". */
export interface TillLimits {
  discountPercent: number;
  refundAmount: number | null;
  cashOutAmount: number | null;
  priceChangePercent: number | null;
}

export const NO_TILL_LIMITS = (discountCapPercent: number): TillLimits => ({
  discountPercent: discountCapPercent,
  refundAmount: null,
  cashOutAmount: null,
  priceChangePercent: null,
});

/** A role's limits (null: the Owner, or no role) over the business's defaults. */
export function effectiveTillLimits(limits: RoleLimits | null | undefined, defaults: { discountCapPercent: number }): TillLimits {
  const own = normalizeRoleLimits(limits ?? {});
  return {
    discountPercent: own.maxDiscountPercent ?? defaults.discountCapPercent,
    refundAmount: own.maxRefundAmount ?? null,
    cashOutAmount: own.maxCashOutAmount ?? null,
    priceChangePercent: own.maxPriceChangePercent ?? null,
  };
}

/** A limit as a number to compare: "no limit" is infinite. */
export function tillLimitValue(limits: TillLimits, key: RoleLimitKey): number {
  const value =
    key === "maxDiscountPercent"
      ? limits.discountPercent
      : key === "maxRefundAmount"
        ? limits.refundAmount
        : key === "maxCashOutAmount"
          ? limits.cashOutAmount
          : limits.priceChangePercent;
  return value === null ? Number.POSITIVE_INFINITY : value;
}

const EPSILON = 0.000001;

/** How far a typed price moves from the line's own price, in percent of it (any move off a zero price is infinite). */
export function priceChangePercent(basePrice: number, price: number): number {
  if (Math.abs(price - basePrice) < EPSILON) return 0;
  if (!(basePrice > 0)) return Number.POSITIVE_INFINITY;
  return (Math.abs(price - basePrice) / basePrice) * 100;
}

/**
 * The share of the subtotal a sale's discounts take, in percent. A combo's
 * own saving (`offered`, docs/COMBO_PLAN.md §4.4) is an offer, not a discount:
 * it is left out of both, so a discount on top of a combo is measured
 * against what the combo costs.
 */
export function discountPercentOf(totalDiscount: number, subtotal: number, offered = 0): number {
  const given = offered > 0 ? Math.round((totalDiscount - offered) * 1e6) / 1e6 : totalDiscount;
  const base = offered > 0 ? Math.round((subtotal - offered) * 1e6) / 1e6 : subtotal;
  if (!(given > 0)) return 0;
  if (!(base > 0)) return Number.POSITIVE_INFINITY;
  return (given / base) * 100;
}

/** What one till action asks a manager for. */
export const APPROVAL_ACTIONS = ["void", "discount", "price_change", "return", "credit_sale", "cash_in", "cash_out", "no_sale", "combo_discount"] as const;
export type ApprovalAction = (typeof APPROVAL_ACTIONS)[number];

/**
 * One thing the person at the till may not do alone: the key it takes, and
 * the limit (with the value asked for) a manager's own limit must cover.
 * `status` keeps the refusal each check answered with before approvals (400
 * or 403) for where nobody can approve: the back office and an offline replay.
 */
export interface ApprovalNeed {
  action: ApprovalAction;
  permission: string;
  /** The key is held; only the limit is passed. */
  overLimit: boolean;
  limit?: { key: RoleLimitKey; value: number };
  message: string;
  status: 400 | 403;
}

export interface TillSeat {
  isOwner: boolean;
  permissions: readonly string[];
  limits: TillLimits;
}

const holds = (seat: Pick<TillSeat, "isOwner" | "permissions">, key: string) => seat.isOwner || seat.permissions.includes(key);

/** Whether a seat may do what a need asks, alone: the key, and a limit covering the value. */
export function seatCovers(seat: TillSeat, need: Pick<ApprovalNeed, "permission" | "limit">): boolean {
  if (!holds(seat, need.permission)) return false;
  if (!need.limit) return true;
  return need.limit.value <= tillLimitValue(seat.limits, need.limit.key) + EPSILON;
}

const fmtPercent = (value: number) => (Number.isFinite(value) ? `${Math.round(value * 100) / 100}%` : "any change");

/**
 * A sale's needs: its discounts, its typed prices, and a balance left on the
 * customer's account. A discount on top of a combo's price (P12) needs
 * `pos.combo_discount` besides `pos.discount` and the discount limit.
 */
export function saleApprovalNeeds(
  seat: TillSeat,
  sale: {
    /** Σ discounts / subtotal, in percent; null when the sale has no discount. */
    discountPercent: number | null;
    /** The largest move of a typed price, in percent; null when no price was typed. */
    priceChangePercent: number | null;
    onCredit: boolean;
    /** Some combo was discounted on top of its own price. */
    comboDiscount?: boolean;
  },
): ApprovalNeed[] {
  const needs: ApprovalNeed[] = [];
  if (sale.discountPercent !== null) {
    const need = { permission: "pos.discount", limit: { key: "maxDiscountPercent" as const, value: sale.discountPercent } };
    if (!holds(seat, need.permission)) {
      needs.push({ action: "discount", ...need, overLimit: false, status: 400, message: "Only a seat that may give discounts can discount at the POS" });
    } else if (!seatCovers(seat, need)) {
      needs.push({
        action: "discount",
        ...need,
        overLimit: true,
        status: 400,
        message: `Discounts on this sale may not exceed ${fmtPercent(seat.limits.discountPercent)} of the subtotal`,
      });
    }
  }
  if (sale.comboDiscount && !holds(seat, "pos.combo_discount")) {
    needs.push({
      action: "combo_discount",
      permission: "pos.combo_discount",
      overLimit: false,
      status: 403,
      message: "Only a seat that may discount a combo can take more off its price",
    });
  }
  if (sale.priceChangePercent !== null) {
    const need = { permission: "pos.price_override", limit: { key: "maxPriceChangePercent" as const, value: sale.priceChangePercent } };
    if (!holds(seat, need.permission)) {
      needs.push({ action: "price_change", ...need, overLimit: false, status: 403, message: "Only a seat that may override prices can change the price" });
    } else if (!seatCovers(seat, need)) {
      needs.push({
        action: "price_change",
        ...need,
        overLimit: true,
        status: 400,
        message: `A price may move at most ${fmtPercent(seat.limits.priceChangePercent ?? Number.POSITIVE_INFINITY)} from its own price`,
      });
    }
  }
  if (sale.onCredit && !holds(seat, "pos.credit_sale")) {
    needs.push({ action: "credit_sale", permission: "pos.credit_sale", overLimit: false, status: 403, message: "You cannot sell on credit" });
  }
  return needs;
}

/** A till return's needs: the right to take it, and its refund under the limit. */
export function returnApprovalNeeds(seat: TillSeat, refund: { total: number; currency: string }): ApprovalNeed[] {
  const need = { permission: "pos.return", limit: { key: "maxRefundAmount" as const, value: refund.total } };
  if (!holds(seat, need.permission)) return [{ action: "return", ...need, overLimit: false, status: 403, message: "You cannot take a return" }];
  if (!seatCovers(seat, need)) {
    return [{ action: "return", ...need, overLimit: true, status: 400, message: `A return may give back at most ${seat.limits.refundAmount} ${refund.currency}` }];
  }
  return [];
}

/** A drawer movement's needs: the right to move cash, and a cash-out under the limit. */
export function cashApprovalNeeds(seat: TillSeat, move: { kind: "in" | "out" | "no_sale"; amount: number; currency: string }): ApprovalNeed[] {
  const action: ApprovalAction = move.kind === "in" ? "cash_in" : move.kind === "out" ? "cash_out" : "no_sale";
  const limit = move.kind === "out" ? { key: "maxCashOutAmount" as const, value: move.amount } : undefined;
  const need = { permission: "pos.cash_in_out", ...(limit ? { limit } : {}) };
  if (!holds(seat, need.permission)) return [{ action, ...need, overLimit: false, status: 403, message: "You cannot move cash in or out of the drawer" }];
  if (!seatCovers(seat, need)) {
    return [{ action, ...need, overLimit: true, status: 400, message: `One cash-out may take at most ${seat.limits.cashOutAmount} ${move.currency} from the drawer` }];
  }
  return [];
}

/** A till void's need: the right to void. */
export function voidApprovalNeeds(seat: Pick<TillSeat, "isOwner" | "permissions">): ApprovalNeed[] {
  return holds(seat, "pos.void") ? [] : [{ action: "void", permission: "pos.void", overLimit: false, status: 403, message: "You cannot void this sale" }];
}

/** "Approved By" in a report: "Rina (discount, price_change); Karim (void)". */
export function describeApprovals(approvals: ReadonlyArray<{ byName?: string; actions?: readonly string[] }> | null | undefined): string {
  return (approvals ?? [])
    .map((approval) => `${approval.byName || "—"}${approval.actions?.length ? ` (${approval.actions.join(", ")})` : ""}`)
    .join("; ");
}

export type Decision = { allowed: true } | { allowed: false; reason: string };

/**
 * Who may change a role's limits, on top of the role rules
 * (lib/access/staff-rules.ts `decideRoleWrite`, the caller's): never on the
 * role they carry, and only within their own. A limit is moved only between
 * values the editor could work under themselves, both ways, as a key is
 * granted or taken only by someone who holds it: nobody hands a role a looser
 * limit than their own, nor tightens one that outranks them. The Owner passes.
 */
export function decideRoleLimitsEdit(
  editor: { isOwner: boolean; roleId?: string | null; /** Roles review 20: every role they carry. */ roleIds?: readonly string[]; limits: TillLimits },
  role: { id: string },
  before: RoleLimits,
  after: RoleLimits,
  defaults: { discountCapPercent: number },
): Decision {
  if (editor.isOwner) return { allowed: true };
  if ((editor.roleId && editor.roleId === role.id) || (editor.roleIds ?? []).includes(role.id)) {
    return { allowed: false, reason: "You cannot change the limits of the role you hold" };
  }
  const was = effectiveTillLimits(before, defaults);
  const next = effectiveTillLimits(after, defaults);
  for (const key of ROLE_LIMIT_KEYS) {
    const from = tillLimitValue(was, key);
    const to = tillLimitValue(next, key);
    if (from === to) continue;
    const ceiling = tillLimitValue(editor.limits, key);
    if (from > ceiling + EPSILON || to > ceiling + EPSILON) {
      return { allowed: false, reason: "You can only set limits within your own" };
    }
  }
  return { allowed: true };
}
