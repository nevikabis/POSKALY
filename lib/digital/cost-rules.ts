import type { FulfilmentStatus, RevokeState, SupplierClaimStatus } from "@/lib/pg/schema";

/**
 * BT T4 and T5 Digital Goods (D-762): the pure rules of a batch's cost, the margin, a replacement and a supplier claim. No database
 * here: `code-pools.ts`, `digital-costs.ts`, `replacements.ts` and `supplier-claims.ts` apply them.
 *
 * - **Cost.** A batch is bought from a supplier at a unit cost in a currency; each code keeps that cost in the business currency
 *   (`unit cost × exchange rate`, six places) from the moment it comes in. A batch from before T4 has no cost: its codes stay
 *   *unknown* (null), never 0, and every total says how many units it could not cost.
 * - **The sale line.** A digital line is costed only when every unit of it got a code of known cost: the line's unit cost is then
 *   their average. Otherwise the line keeps what it had and the posting books no digital cost for it (absent ≠ 0).
 * - **Margin.** Revenue is the line's net (amount less its share of the sale discount, before tax) per unit; a replacement code is
 *   one more cost with no revenue; a refunded (revoked) code counts nothing.
 * - **Claim.** A claim's value per code is its amount over the codes it names; codes sent back are worth that each, money its
 *   amount; recovered ≥ amount is settled, more than nothing partly settled.
 */

export const COST_PLACES = 6;
export const MONEY_PLACES = 4;
export const MAX_UNIT_COST = 999_999_999_999;
export const REASON_MAX = 300;
export const KEY_MIN = 8;
export const KEY_MAX = 80;

const round = (value: number, places: number) => {
  const factor = 10 ** places;
  return Math.round((value + Number.EPSILON) * factor) / factor;
};
export const round6 = (value: number) => round(value, COST_PLACES);
export const round4 = (value: number) => round(value, MONEY_PLACES);

export interface BatchCostInput {
  supplierId?: string | null;
  currency?: string | null;
  unitCost?: number | null;
  exchangeRate?: number | null;
}

export interface BatchCost {
  supplierId: string | null;
  currency: string | null;
  unitCost: number | null;
  exchangeRate: number | null;
  /** What each code of the batch costs in the business currency; null: unknown. */
  codeCost: number | null;
}

/**
 * Checks and settles an import's supplier, currency and unit cost. No cost given: unknown (a supplier may still be named). A cost
 * in the business currency has the rate 1; in another currency it needs the rate (business currency per one unit of it).
 */
export function batchCostOf(input: BatchCostInput, businessCurrency: string): { cost: BatchCost; problems: Record<string, string[]> } {
  const problems: Record<string, string[]> = {};
  const supplierId = input.supplierId?.trim().toLowerCase() || null;
  const hasCost = input.unitCost !== null && input.unitCost !== undefined;
  const base = businessCurrency.toUpperCase();
  const currency = input.currency?.trim().toUpperCase() || (hasCost ? base : null);
  if (currency !== null && !/^[A-Z]{3}$/.test(currency)) problems.currency = ["Use a three-letter currency code"];
  if (!hasCost) return { cost: { supplierId, currency: null, unitCost: null, exchangeRate: null, codeCost: null }, problems };
  const unitCost = Number(input.unitCost);
  if (!Number.isFinite(unitCost) || unitCost < 0 || unitCost > MAX_UNIT_COST) problems.unitCost = ["Enter a cost of 0 or more"];
  let exchangeRate: number | null = currency === base ? 1 : input.exchangeRate ?? null;
  if (currency !== base && (exchangeRate === null || !Number.isFinite(exchangeRate) || exchangeRate <= 0)) {
    problems.exchangeRate = [`Enter how much one ${currency ?? "unit"} is in ${base}`];
    exchangeRate = null;
  }
  const ok = Object.keys(problems).length === 0;
  return {
    cost: { supplierId, currency, unitCost: ok ? round6(unitCost) : null, exchangeRate: ok ? round6(exchangeRate!) : null, codeCost: ok ? round6(unitCost * exchangeRate!) : null },
    problems,
  };
}

/** The unit cost of a digital line from the codes its units got: their average when every unit has a code of known cost. */
export function digitalLineCost(units: number, codeCosts: ReadonlyArray<number | null | undefined>): number | null {
  const whole = Math.max(0, Math.floor(units));
  if (whole === 0 || codeCosts.length !== whole) return null;
  let total = 0;
  for (const value of codeCosts) {
    if (typeof value !== "number" || !Number.isFinite(value)) return null;
    total += value;
  }
  return round6(total / whole);
}

/** Adds the digital lines' code costs to the posting's cost map (the sale journal books cost of goods only for lines in it). */
export function withDigitalLineCosts(
  costs: Map<string, number | null>,
  lines: ReadonlyArray<{ _id: unknown; kind: string; qty: number }>,
  codesByLine: ReadonlyMap<string, ReadonlyArray<number | null>>,
): Map<string, number | null> {
  for (const line of lines) {
    if (line.kind !== "digital") continue;
    const id = String(line._id);
    if (costs.has(id)) continue;
    const taken = codesByLine.get(id);
    if (!taken) continue;
    const cost = digitalLineCost(line.qty, taken);
    if (cost !== null) costs.set(id, cost);
  }
  return costs;
}

// ── Margin ─────────────────────────────────────────────────────────────────────────────────────────────────────

export type MarginGroup = "product" | "batch" | "supplier";

export interface MarginUnit {
  productId: string;
  productName: string;
  importId: string | null;
  batchRef: string | null;
  supplierId: string | null;
  supplierName: string | null;
  /** The unit's revenue (its line's net over its quantity); 0 for a replacement code. */
  revenue: number;
  cost: number | null;
  replacement: boolean;
}

export interface MarginRow {
  key: string;
  label: string;
  productId: string | null;
  importId: string | null;
  supplierId: string | null;
  units: number;
  replacements: number;
  revenue: number;
  /** The revenue of the units whose cost is known: the base their margin is figured on. */
  costedRevenue: number;
  knownCost: number;
  /** `costedRevenue − knownCost`: the margin of what can be costed; the unknown units stand apart. */
  margin: number;
  /** margin ÷ costed revenue × 100, two places; null when nothing could be costed. */
  marginPercent: number | null;
  unknownCostUnits: number;
}

export function unitRevenue(line: { amount: number; saleDiscount: number; qty: number }): number {
  const qty = Number(line.qty) || 0;
  if (qty <= 0) return 0;
  return round6(((Number(line.amount) || 0) - (Number(line.saleDiscount) || 0)) / qty);
}

const keyOf = (unit: MarginUnit, by: MarginGroup) => (by === "product" ? unit.productId : by === "batch" ? (unit.importId ?? "none") : (unit.supplierId ?? "none"));
const labelOf = (unit: MarginUnit, by: MarginGroup) =>
  by === "product" ? unit.productName : by === "batch" ? (unit.batchRef ?? (unit.importId ? `Batch ${unit.importId.slice(-6)}` : "No batch")) : (unit.supplierName ?? "No supplier");

/** Groups the units sold in a period by product, batch or supplier; rows by revenue, largest first, then the totals. */
export function marginRows(units: ReadonlyArray<MarginUnit>, by: MarginGroup): { rows: MarginRow[]; totals: MarginRow } {
  const rows = new Map<string, MarginRow>();
  const totals: MarginRow = { key: "total", label: "Total", productId: null, importId: null, supplierId: null, units: 0, replacements: 0, revenue: 0, costedRevenue: 0, knownCost: 0, margin: 0, marginPercent: null, unknownCostUnits: 0 };
  for (const unit of units) {
    const key = keyOf(unit, by);
    const row = rows.get(key) ?? {
      key,
      label: labelOf(unit, by),
      productId: by === "product" ? unit.productId : null,
      importId: by === "batch" ? unit.importId : null,
      supplierId: by === "supplier" ? unit.supplierId : null,
      units: 0,
      replacements: 0,
      revenue: 0,
      costedRevenue: 0,
      knownCost: 0,
      margin: 0,
      marginPercent: null,
      unknownCostUnits: 0,
    };
    for (const target of [row, totals]) {
      if (unit.replacement) target.replacements += 1;
      else target.units += 1;
      target.revenue += unit.revenue;
      if (unit.cost === null) target.unknownCostUnits += 1;
      else {
        target.knownCost += unit.cost;
        target.costedRevenue += unit.revenue;
      }
    }
    rows.set(key, row);
  }
  const finish = (row: MarginRow): MarginRow => {
    const revenue = round4(row.revenue);
    const costedRevenue = round4(row.costedRevenue);
    const knownCost = round4(row.knownCost);
    const margin = round4(costedRevenue - knownCost);
    return { ...row, revenue, costedRevenue, knownCost, margin, marginPercent: costedRevenue > 0 && row.unknownCostUnits < row.units + row.replacements ? round((margin / costedRevenue) * 100, 2) : null };
  };
  return { rows: [...rows.values()].map(finish).sort((a, b) => b.revenue - a.revenue || a.label.localeCompare(b.label)), totals: finish(totals) };
}

// ── Replacement ────────────────────────────────────────────────────────────────────────────────────────────────

export type ReplaceRefusal = "not_code" | "held" | "rejected" | "revoked";

/** Whether a delivery's code can be replaced: a code that went out (or is on its way), never one held, rejected or refunded. */
export function replaceRefusal(f: { delivery: string; status: FulfilmentStatus; revokeState: RevokeState; revokedAt: Date | null }): ReplaceRefusal | null {
  if (f.delivery !== "code") return "not_code";
  if (f.revokedAt || f.revokeState !== "none") return "revoked";
  if (f.status === "held") return "held";
  if (f.status === "rejected") return "rejected";
  return null;
}

export function cleanReason(reason: string | null | undefined): string | null {
  const text = (reason ?? "").trim().replace(/\s+/g, " ");
  return text ? text.slice(0, REASON_MAX) : null;
}

export function cleanKey(key: string | null | undefined): string | null {
  const text = (key ?? "").trim();
  return text.length >= KEY_MIN && text.length <= KEY_MAX && /^[A-Za-z0-9:_.-]+$/.test(text) ? text : null;
}

// ── Supplier claim ─────────────────────────────────────────────────────────────────────────────────────────────

/** What one claimed code is worth (business currency, four places). */
export function claimValuePerCode(amount: number, codesClaimed: number): number {
  return codesClaimed > 0 ? round4(amount / codesClaimed) : 0;
}

/** The claimed amount: the one typed, or the codes' known costs added up (null when one is unknown and none was typed). */
export function claimAmountOf(typed: number | null | undefined, codeCosts: ReadonlyArray<number | null>): number | null {
  if (typed !== null && typed !== undefined) return Number.isFinite(typed) && typed >= 0 ? round4(typed) : null;
  if (codeCosts.some((value) => value === null)) return null;
  return round4(codeCosts.reduce<number>((sum, value) => sum + (value ?? 0), 0));
}

export function claimStatusOf(input: { amount: number; recovered: number; rejected?: boolean }): SupplierClaimStatus {
  if (input.rejected) return "rejected";
  if (input.recovered > 0 && round4(input.recovered) >= round4(input.amount)) return "settled";
  return input.recovered > 0 ? "partly_settled" : "open";
}

/** What a recovery of `codes` replacement codes settles: each at the claim's value per code, never past what is outstanding. */
export function codesRecoveryValue(claim: { amount: number; codesClaimed: number; recoveredAmount: number }, codes: number): number {
  const outstanding = Math.max(0, round4(claim.amount - claim.recoveredAmount));
  return Math.min(outstanding, round4(claimValuePerCode(claim.amount, claim.codesClaimed) * codes));
}

export interface ClaimTotals {
  claims: number;
  claimed: number;
  recoveredCodes: number;
  recoveredMoney: number;
  recovered: number;
  /** Still owed on open and partly settled claims. */
  outstanding: number;
  /** What rejected claims left unrecovered. */
  writtenOff: number;
}

/** The reconciliation's sums over claims and their recoveries. */
export function claimTotals(claims: ReadonlyArray<{ status: SupplierClaimStatus; amount: number; recoveredAmount: number; recoveries: ReadonlyArray<{ kind: "codes" | "money"; amount: number }> }>): ClaimTotals {
  const totals: ClaimTotals = { claims: 0, claimed: 0, recoveredCodes: 0, recoveredMoney: 0, recovered: 0, outstanding: 0, writtenOff: 0 };
  for (const claim of claims) {
    totals.claims += 1;
    totals.claimed += claim.amount;
    for (const recovery of claim.recoveries) {
      if (recovery.kind === "codes") totals.recoveredCodes += recovery.amount;
      else totals.recoveredMoney += recovery.amount;
    }
    totals.recovered += claim.recoveredAmount;
    const left = Math.max(0, claim.amount - claim.recoveredAmount);
    if (claim.status === "rejected") totals.writtenOff += left;
    else totals.outstanding += left;
  }
  return {
    claims: totals.claims,
    claimed: round4(totals.claimed),
    recoveredCodes: round4(totals.recoveredCodes),
    recoveredMoney: round4(totals.recoveredMoney),
    recovered: round4(totals.recovered),
    outstanding: round4(totals.outstanding),
    writtenOff: round4(totals.writtenOff),
  };
}
