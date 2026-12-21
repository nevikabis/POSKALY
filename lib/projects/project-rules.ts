/**
 * BT Lane H Hardware (D-776; 00-shared "Customer project"): a project's checks and its statement's figures, pure and
 * client-safe.
 */

export const PROJECT_STATUSES = ["open", "completed", "closed", "cancelled"] as const;
export const PROJECT_COST_KINDS = ["material", "labour", "transport", "equipment", "other"] as const;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function projectProblems(
  input: { customerId?: unknown; name?: unknown; budget?: unknown; startOn?: unknown; endOn?: unknown; status?: unknown },
  options: { needsCustomer: boolean },
): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  const add = (field: string, message: string) => (errors[field] ??= []).push(message);
  if (options.needsCustomer && (typeof input.customerId !== "string" || !/^[0-9a-f]{24}$/i.test(input.customerId))) add("customerId", "Choose the customer");
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name) add("name", "Name the project");
  else if (name.length > 200) add("name", "At most 200 characters");
  if (input.budget !== undefined && input.budget !== null && !(Number(input.budget) >= 0)) add("budget", "The budget is 0 or more");
  for (const field of ["startOn", "endOn"] as const) {
    const value = input[field];
    if (value !== undefined && value !== null && value !== "" && (typeof value !== "string" || !DAY.test(value))) add(field, "A day as YYYY-MM-DD");
  }
  if (typeof input.startOn === "string" && typeof input.endOn === "string" && DAY.test(input.startOn) && DAY.test(input.endOn) && input.endOn < input.startOn) add("endOn", "The end is on or after the start");
  if (input.status !== undefined && !(PROJECT_STATUSES as readonly unknown[]).includes(input.status)) add("status", "Open, completed, closed or cancelled");
  return errors;
}

export interface ProjectFigures {
  budget: number | null;
  quoted: number;
  ordered: number;
  /** The sales' totals, voided ones left out. */
  invoiced: number;
  /** Given back by returns. */
  returned: number;
  /** Paid on the sales themselves (at the till or by allocation). */
  paidOnSales: number;
  /** The linked customer receipts (payments) not reversed. */
  receipts: number;
  /** Still owed: the sales' dues. */
  outstanding: number;
  /** The invoiced amount before tax, less what came back. */
  revenue: number;
  /** The goods' cost when they left, less what came back (lines without a known cost count 0 and are counted apart). */
  goodsCost: number;
  linesWithoutCost: number;
  /** The project's own costs, voided ones left out. */
  otherCosts: number;
  cost: number;
  profit: number;
  /** Profit over revenue, in percent (null: no revenue). */
  margin: number | null;
  /** Budget − invoiced + returned (null: no budget). */
  budgetLeft: number | null;
}

const round2 = (value: number) => Math.round(value * 100) / 100;
const sum = (values: readonly number[]) => round2(values.reduce((total, value) => total + value, 0));

export function projectFigures(input: {
  budget: number | null;
  quotations: readonly number[];
  orders: readonly number[];
  sales: ReadonlyArray<{ status: string; total: number; paid: number; due: number; returnedTotal: number }>;
  lines: ReadonlyArray<{ saleStatus: string; qty: number; returnedQty: number; unitCost: number | null; net: number }>;
  payments: readonly number[];
  costs: readonly number[];
}): ProjectFigures {
  const live = input.sales.filter((sale) => sale.status !== "voided");
  const invoiced = sum(live.map((sale) => sale.total));
  const returned = sum(live.map((sale) => sale.returnedTotal));
  let revenue = 0;
  let goodsCost = 0;
  let linesWithoutCost = 0;
  for (const line of input.lines) {
    if (line.saleStatus === "voided" || !(line.qty > 0)) continue;
    const kept = Math.max(line.qty - line.returnedQty, 0);
    revenue += line.net * (kept / line.qty);
    if (line.unitCost === null) linesWithoutCost += 1;
    else goodsCost += line.unitCost * kept;
  }
  revenue = round2(revenue);
  goodsCost = round2(goodsCost);
  const otherCosts = sum(input.costs);
  const cost = round2(goodsCost + otherCosts);
  const profit = round2(revenue - cost);
  return {
    budget: input.budget,
    quoted: sum(input.quotations),
    ordered: sum(input.orders),
    invoiced,
    returned,
    paidOnSales: sum(live.map((sale) => sale.paid)),
    receipts: sum(input.payments),
    outstanding: sum(live.map((sale) => sale.due)),
    revenue,
    goodsCost,
    linesWithoutCost,
    otherCosts,
    cost,
    profit,
    margin: revenue > 0 ? Math.round((profit / revenue) * 10000) / 100 : null,
    budgetLeft: input.budget === null ? null : round2(input.budget - invoiced + returned),
  };
}
