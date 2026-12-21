import { roundQuantity } from "@/lib/till-core/money";

/**
 * BT Wave 2 Lane L2 (D-783, 11-laundry.md "Operations reports"): the sums of the operations report (no database), shared by
 * the report service and the unit tests. A rate is a percent to two places (0 when there is nothing to divide by); a cost per
 * garment or per kg is to six places (the cost rule) or null when nothing was counted.
 */

const round2 = (value: number) => Math.round(value * 100) / 100;

/** `part` of `whole` in percent, two places; 0 when the whole is 0. */
export function percentOf(part: number, whole: number): number {
  if (!(whole > 0) || !(part >= 0)) return 0;
  return round2((part / whole) * 100);
}

/** The average, two places; null for no values. */
export function averageOf(values: readonly number[]): number | null {
  const kept = values.filter((value) => Number.isFinite(value));
  if (kept.length === 0) return null;
  return round2(kept.reduce((sum, value) => sum + value, 0) / kept.length);
}

/** A cost spread over units (garments, kg): six places; null when there are no units. */
export function costPer(total: number, units: number): number | null {
  if (!(units > 0)) return null;
  return roundQuantity(total / units);
}

export interface TurnaroundRow {
  service: string;
  hours: number;
}

/** Per service: how many garments went out and their average hours from intake to hand over, the slowest first. */
export function turnaroundByService(rows: readonly TurnaroundRow[]): Array<{ service: string; garments: number; averageHours: number | null }> {
  const by = new Map<string, number[]>();
  for (const row of rows) (by.get(row.service) ?? by.set(row.service, []).get(row.service)!).push(row.hours);
  return [...by.entries()]
    .map(([service, hours]) => ({ service, garments: hours.length, averageHours: averageOf(hours) }))
    .sort((a, b) => (b.averageHours ?? 0) - (a.averageHours ?? 0) || a.service.localeCompare(b.service));
}

export interface DepartmentTimeRow<D extends string = string> {
  department: D;
  minutes: number;
}

/** Per department: the passes that left it and their average minutes inside, in the order given by `order`. */
export function timeByDepartment<D extends string>(rows: readonly DepartmentTimeRow<D>[], order: readonly string[]): Array<{ department: D; passes: number; averageMinutes: number | null; totalMinutes: number }> {
  const by = new Map<D, number[]>();
  for (const row of rows) (by.get(row.department) ?? by.set(row.department, []).get(row.department)!).push(row.minutes);
  const rank = (department: string) => {
    const at = order.indexOf(department);
    return at < 0 ? order.length : at;
  };
  return [...by.entries()]
    .map(([department, minutes]) => ({ department, passes: minutes.length, averageMinutes: averageOf(minutes), totalMinutes: Math.round(minutes.reduce((sum, value) => sum + value, 0)) }))
    .sort((a, b) => rank(a.department) - rank(b.department));
}

export interface BatchCostRow {
  cost: number;
  garments: number;
  loadKg: number | null;
}

/** The batches' chemical cost: total, per garment over every batch, per kg over the batches that were weighed. */
export function batchCosts(rows: readonly BatchCostRow[]): { batches: number; garments: number; kg: number; cost: number; costPerGarment: number | null; costPerKg: number | null } {
  let cost = 0;
  let garments = 0;
  let kg = 0;
  let weighedCost = 0;
  for (const row of rows) {
    cost += row.cost;
    garments += row.garments;
    if (row.loadKg !== null && row.loadKg > 0) {
      kg += row.loadKg;
      weighedCost += row.cost;
    }
  }
  return { batches: rows.length, garments, kg: roundQuantity(kg), cost: roundQuantity(cost), costPerGarment: costPer(cost, garments), costPerKg: costPer(weighedCost, kg) };
}
