import "server-only";

import { inArray, sql, type SQL } from "drizzle-orm";
import { currencyMinorUnitExponent, quantizeToCurrency } from "@/lib/intl/money";
import { readLoyaltySettings } from "@/lib/loyalty/loyalty";
import { tierFor, valueOfPoints } from "@/lib/loyalty/loyalty-rules";
import { getDb } from "@/lib/pg/client";
import { loyaltyTransactions } from "@/lib/pg/schema";
import { branchCondition, periodInstants } from "@/lib/reports/report-context";
import { defineReport, NoParams, resultFrame } from "@/lib/reports/report-module";
import { customerNames, locationNames } from "@/lib/reports/report-names";
import type { ReportColumn, ReportRow } from "@/lib/reports/report-types";

/**
 * The loyalty points broken down (G11 of the 2026-10-19 loyalty audit):
 * by customer, by tier and by branch, read from the ledger (the
 * `loyalty_transactions` rows), never from the customer's cache.
 *
 * Points belong to the customer and the business, not to a branch: they are
 * earned at one branch and spent at any. So the branch scope applies only
 * where a row says where something happened (its `location_id`):
 *
 * - by branch: the rows of the viewer's branches (or the one chosen). Points
 *   added or taken off by hand belong to no branch: their row shows only to
 *   a viewer who sees every branch, with no branch chosen.
 * - by customer: the period's columns count the viewer's branches, and a
 *   viewer limited to some branches (or one branch chosen) sees only the
 *   customers whose points moved there in the period. Balance, lifetime and
 *   tier are always the customer's whole standing, as their page shows it.
 * - by tier: the whole business, as the points summary; no branch filter.
 *
 * Balance and lifetime are read at the end of the period; a tier is the one
 * those lifetime points reach on today's tier list.
 */

const isReverseOf = (what: "earn" | "redeem") => sql`(kind = 'reverse' and reverses = ${sql.raw(`'${what}'`)})`;

/** Each figure of a row, signed so every column reads as a positive count (adjusted and net stay signed). */
const FIGURES = {
  earned: sql`case when kind = 'earn' then points else 0 end`,
  takenBack: sql`case when ${isReverseOf("earn")} then -points else 0 end`,
  // Spent less what voids gave back (the summary's "Points spent").
  redeemed: sql`case when kind = 'redeem' or ${isReverseOf("redeem")} then -points else 0 end`,
  redeemedValue: sql`case when kind = 'redeem' or ${isReverseOf("redeem")} then -value else 0 end`,
  adjusted: sql`case when kind = 'adjust' then points else 0 end`,
} as const;
/** Earned and kept: what the tiers count (lifetimePoints in lib/loyalty/loyalty.ts). */
const LIFETIME = sql`case when kind = 'earn' or ${isReverseOf("earn")} then points else 0 end`;

type Figure = keyof typeof FIGURES;
type Figures = Record<Figure, number>;

/** The figures' sums as columns of the same names, only the rows from `inPeriod` on when given. */
const sums = (figures: readonly Figure[], inPeriod?: Date): SQL =>
  sql.join(
    figures.map((figure) => sql`sum(${inPeriod ? sql`case when at >= ${inPeriod} then ${FIGURES[figure]} else 0 end` : FIGURES[figure]}) as ${sql.identifier(figure)}`),
    sql`, `,
  );

const pointColumn = (key: string, label: string): ReportColumn => ({ key, label: `reports.columns.${label}`, kind: "number" });

/**
 * What a customer's `balance` pays, in the query, as `valueOfPoints` works it
 * out: nothing for a balance at or below zero, floored to the currency's
 * smallest unit (rounded first, as `toPrecision(12)` trims float noise). Summed
 * over customers it is the sum of the rows' values (review V3: a balance below
 * zero took value off the total while its row showed none).
 */
function pointsValueExpr(valuePerPoint: number, currency: string): SQL {
  const scale = 10 ** currencyMinorUnitExponent(currency);
  return sql`floor(round(greatest(0, balance) * ${valuePerPoint * scale}::numeric, 6)) / ${scale}`;
}

/** The rows' viewer-scoped branch condition on `location_id` (`true`: every row). */
const branchOf = (scope: Parameters<typeof branchCondition>[0], locationId: string | null): SQL => branchCondition(scope, locationId, loyaltyTransactions.locationId) ?? sql`true`;

const num = (value: string | number | null | undefined) => Number(value ?? 0);

// ── By customer ───────────────────────────────────────────────────────────

type CustomerRaw = { _id: string; balance: number; lifetime: number } & Omit<Figures, "redeemedValue">;
const CUSTOMER_FIGURES = ["earned", "takenBack", "redeemed", "adjusted"] as const satisfies readonly Figure[];
/** The report's totals: `value` is the sum of the customers' values, never the value of the summed balance. */
type CustomerTotals = Omit<CustomerRaw, "_id"> & { value: number };
type CustomerSums = Record<"balance" | "lifetime" | (typeof CUSTOMER_FIGURES)[number], string>;

const customerOf = (row: { customer_id: string } & CustomerSums): CustomerRaw => ({
  _id: row.customer_id,
  balance: num(row.balance),
  lifetime: num(row.lifetime),
  earned: num(row.earned),
  takenBack: num(row.takenBack),
  redeemed: num(row.redeemed),
  adjusted: num(row.adjusted),
});

export const loyaltyByCustomer = defineReport({
  key: "loyalty-by-customer",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const { start, end } = periodInstants(input.period!, clock.timezone);
    const { loyalty, currency } = await readLoyaltySettings();
    const narrowed = viewer.scope.locationIds !== null || input.locationId !== null;
    const db = getDb();

    let shown: CustomerRaw[];
    let count: number;
    let totals: CustomerTotals;
    if (!narrowed) {
      // Everyone: the customers holding points at the end, and those whose points moved in the period.
      // Sorted, cut to the page and totalled in the database (review V4): every customer who ever held
      // points is a group here, and only a page of them is shown.
      const customers = sql`
        with per as (
          select customer_id, sum(points) as balance, sum(${LIFETIME}) as lifetime,
            sum(case when at >= ${start} then 1 else 0 end) as moves, ${sums(CUSTOMER_FIGURES, start)}
          from loyalty_transactions
          where at < ${end}
          group by customer_id
        )
        select * from per where balance <> 0 or moves > 0`;
      const [{ rows }, { rows: totalRows }] = await Promise.all([
        db.execute<{ customer_id: string } & CustomerSums>(sql`
          ${customers}
          order by balance desc, earned desc, customer_id collate "C"
          limit ${Math.max(1, input.limit)}`),
        db.execute<CustomerSums & { count: string; value: string | null }>(sql`
          select count(*) as count, sum(balance) as balance, sum(${pointsValueExpr(loyalty.valuePerPoint, currency)}) as value,
            sum(greatest(0, lifetime)) as lifetime, sum(earned) as earned, sum("takenBack") as "takenBack", sum(redeemed) as redeemed, sum(adjusted) as adjusted
          from (${customers}) shown`),
      ]);
      shown = rows.map(customerOf);
      const sum = totalRows[0];
      count = num(sum?.count);
      totals = {
        balance: num(sum?.balance),
        value: num(sum?.value),
        lifetime: num(sum?.lifetime),
        earned: num(sum?.earned),
        takenBack: num(sum?.takenBack),
        redeemed: num(sum?.redeemed),
        adjusted: num(sum?.adjusted),
      };
    } else {
      // Some branches: the customers whose points moved there, then their whole standing.
      const { rows: activity } = await db.execute<{ customer_id: string } & Omit<CustomerSums, "balance" | "lifetime">>(sql`
        select customer_id, ${sums(CUSTOMER_FIGURES)}
        from loyalty_transactions
        where at >= ${start} and at < ${end} and ${branchOf(viewer.scope, input.locationId)}
        group by customer_id`);
      const ids = activity.map((row) => row.customer_id);
      const { rows: standing } = ids.length
        ? await db.execute<{ customer_id: string; balance: string; lifetime: string }>(sql`
            select customer_id, sum(points) as balance, sum(${LIFETIME}) as lifetime
            from loyalty_transactions
            where ${inArray(loyaltyTransactions.customerId, ids)} and at < ${end}
            group by customer_id`)
        : { rows: [] };
      const byId = new Map(standing.map((row) => [row.customer_id, row]));
      const raw: CustomerRaw[] = activity.map((row) =>
        customerOf({ ...row, balance: byId.get(row.customer_id)?.balance ?? "0", lifetime: byId.get(row.customer_id)?.lifetime ?? "0" }),
      );
      // The customers active at some branches in a period: few enough to sort here.
      const ordered = raw.sort((a, b) => b.balance - a.balance || b.earned - a.earned || String(a._id).localeCompare(String(b._id)));
      shown = ordered.slice(0, input.limit);
      count = ordered.length;
      const total = (field: "balance" | (typeof CUSTOMER_FIGURES)[number]) => raw.reduce((sum, row) => sum + row[field], 0);
      totals = {
        balance: total("balance"),
        value: raw.reduce((sum, row) => sum + valueOfPoints(row.balance, loyalty.valuePerPoint, currency), 0),
        lifetime: raw.reduce((sum, row) => sum + Math.max(0, row.lifetime), 0),
        earned: total("earned"),
        takenBack: total("takenBack"),
        redeemed: total("redeemed"),
        adjusted: total("adjusted"),
      };
    }

    const names = await customerNames(shown.map((row) => row._id));
    const rows: ReportRow[] = shown.map((row) => {
      const id = String(row._id);
      const customer = names.get(id);
      const lifetime = Math.max(0, row.lifetime);
      const tier = tierFor(lifetime, loyalty.tiers);
      return {
        cells: {
          customer: customer?.name ?? "",
          phone: customer?.phone ?? "",
          tier: tier?.name ?? "reports.values.noTier",
          balance: row.balance,
          value: valueOfPoints(row.balance, loyalty.valuePerPoint, currency),
          lifetime,
          earned: row.earned,
          takenBack: row.takenBack,
          redeemed: row.redeemed,
          adjusted: row.adjusted,
        },
        translate: tier ? undefined : ["tier"],
        href: `/customers/${id}`,
      };
    });
    return {
      ...resultFrame("loyalty-by-customer", input, viewer, clock),
      columns: [
        { key: "customer", kind: "text" },
        { key: "phone", kind: "text" },
        { key: "tier", kind: "text" },
        pointColumn("balance", "pointsBalance"),
        { key: "value", kind: "money" },
        pointColumn("lifetime", "lifetimePoints"),
        pointColumn("earned", "pointsEarned"),
        pointColumn("takenBack", "pointsTakenBack"),
        pointColumn("redeemed", "pointsSpent"),
        pointColumn("adjusted", "pointsAdjusted"),
      ],
      rows,
      totals: {
        balance: totals.balance,
        value: quantizeToCurrency(totals.value, currency),
        lifetime: totals.lifetime,
        earned: totals.earned,
        takenBack: totals.takenBack,
        redeemed: totals.redeemed,
        adjusted: totals.adjusted,
      },
      notes: [{ key: "reports.notes.loyaltyByCustomer" }, ...(narrowed ? [{ key: "reports.notes.loyaltyByCustomerBranches" }] : [])],
      totalRows: count,
    };
  },
});

// ── By tier ───────────────────────────────────────────────────────────────

type TierRaw = { _id: number; customers: number; balance: number; value: number; earned: number; redeemed: number };

export const loyaltyByTier = defineReport({
  key: "loyalty-by-tier",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const { start, end } = periodInstants(input.period!, clock.timezone);
    const { loyalty, currency } = await readLoyaltySettings();
    const tiers = [...loyalty.tiers].sort((a, b) => a.threshold - b.threshold);
    // The highest threshold the customer's lifetime points reach, as its index; −1 below them all.
    const tierIndex = tiers.length
      ? sql`case ${sql.join(
          tiers.map((tier, index) => sql`when lifetime >= ${tier.threshold} then ${index}::int`).reverse(),
          sql` `,
        )} else -1 end`
      : sql`-1`;
    const { rows } = await getDb().execute<{ tier: number; customers: string; balance: string; value: string; earned: string; redeemed: string }>(sql`
      with per as (
        select customer_id, sum(points) as balance, greatest(0, sum(${LIFETIME})) as lifetime, ${sums(["earned", "redeemed"], start)}
        from loyalty_transactions
        where at < ${end}
        group by customer_id
      ), valued as (
        select *, ${pointsValueExpr(loyalty.valuePerPoint, currency)} as value from per
      )
      select ${tierIndex} as tier, count(*) as customers, sum(balance) as balance,
        -- Σ each customer's value: a balance below zero pays nothing, and takes nothing off (review V3).
        sum(value) as value, sum(earned) as earned, sum(redeemed) as redeemed
      from valued
      group by 1`);
    const raw: TierRaw[] = rows.map((row) => ({
      _id: Number(row.tier),
      customers: num(row.customers),
      balance: num(row.balance),
      value: num(row.value),
      earned: num(row.earned),
      redeemed: num(row.redeemed),
    }));
    const byIndex = new Map(raw.map((row) => [row._id, row]));
    const empty = { customers: 0, balance: 0, value: 0, earned: 0, redeemed: 0 };
    const cells = (figures: Omit<TierRaw, "_id">) => ({
      customers: figures.customers,
      balance: figures.balance,
      value: quantizeToCurrency(figures.value, currency),
      earned: figures.earned,
      redeemed: figures.redeemed,
    });
    const reportRows: ReportRow[] = tiers.map((tier, index) => ({ cells: { tier: tier.name, tierFrom: tier.threshold, ...cells(byIndex.get(index) ?? empty) } }));
    const below = byIndex.get(-1);
    if (below) reportRows.push({ cells: { tier: "reports.values.noTier", tierFrom: null, ...cells(below) }, translate: ["tier"], style: "muted" });
    const all = raw.reduce(
      (sum, row) => ({
        customers: sum.customers + row.customers,
        balance: sum.balance + row.balance,
        value: sum.value + row.value,
        earned: sum.earned + row.earned,
        redeemed: sum.redeemed + row.redeemed,
      }),
      empty,
    );
    return {
      ...resultFrame("loyalty-by-tier", input, viewer, clock),
      locationId: null,
      columns: [
        { key: "tier", kind: "text" },
        pointColumn("tierFrom", "tierFrom"),
        { key: "customers", kind: "number" },
        pointColumn("balance", "pointsBalance"),
        { key: "value", kind: "money" },
        pointColumn("earned", "pointsEarned"),
        pointColumn("redeemed", "pointsSpent"),
      ],
      rows: reportRows,
      totals: cells(all),
      notes: [{ key: "reports.notes.loyaltyByTier" }],
      totalRows: reportRows.length,
      scoped: false,
    };
  },
});

// ── By branch ─────────────────────────────────────────────────────────────

type BranchRaw = { _id: string | null; customers: number; net: number } & Figures;
const BRANCH_FIGURES = ["earned", "takenBack", "redeemed", "redeemedValue", "adjusted"] as const satisfies readonly Figure[];

export const loyaltyByBranch = defineReport({
  key: "loyalty-by-branch",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const { start, end } = periodInstants(input.period!, clock.timezone);
    // Branch × customer first, so a customer counts once per branch without collecting a set.
    const perCustomer = sql`
      select location_id, customer_id, sum(points) as net, ${sums(BRANCH_FIGURES)}
      from loyalty_transactions
      where at >= ${start} and at < ${end} and ${branchOf(viewer.scope, input.locationId)}
      group by location_id, customer_id`;
    const db = getDb();
    const [{ rows }, { rows: everyone }] = await Promise.all([
      db.execute<{ location_id: string | null; customers: string; net: string } & Record<(typeof BRANCH_FIGURES)[number], string>>(sql`
        select location_id, count(*) as customers, sum(net) as net,
          sum(earned) as earned, sum("takenBack") as "takenBack", sum(redeemed) as redeemed, sum("redeemedValue") as "redeemedValue", sum(adjusted) as adjusted
        from (${perCustomer}) per
        group by location_id`),
      db.execute<{ customers: string }>(sql`select count(distinct customer_id) as customers from (${perCustomer}) per`),
    ]);
    const raw: BranchRaw[] = rows.map((row) => ({
      _id: row.location_id ?? null,
      customers: num(row.customers),
      net: num(row.net),
      earned: num(row.earned),
      takenBack: num(row.takenBack),
      redeemed: num(row.redeemed),
      redeemedValue: num(row.redeemedValue),
      adjusted: num(row.adjusted),
    }));
    // Busiest first; the rows of no branch (by hand) last.
    const ordered = raw.sort((a, b) => Number(a._id === null) - Number(b._id === null) || b.earned - a.earned || b.redeemed - a.redeemed);
    const shown = ordered.slice(0, input.limit);
    const places = await locationNames(shown.map((row) => row._id));
    const money = (amount: number) => quantizeToCurrency(amount, clock.currency);
    const cells = (row: Omit<BranchRaw, "_id">) => ({
      customers: row.customers,
      earned: row.earned,
      takenBack: row.takenBack,
      redeemed: row.redeemed,
      redeemedValue: money(row.redeemedValue),
      adjusted: row.adjusted,
      netPoints: row.net,
    });
    const reportRows: ReportRow[] = shown.map((row) =>
      row._id === null
        ? { cells: { branch: "reports.values.noBranchByHand", ...cells(row) }, translate: ["branch"], style: "muted" }
        : { cells: { branch: places.get(String(row._id)) ?? "", ...cells(row) } },
    );
    const sum = (field: Figure | "net") => raw.reduce((total, row) => total + row[field], 0);
    return {
      ...resultFrame("loyalty-by-branch", input, viewer, clock),
      columns: [
        { key: "branch", kind: "text" },
        { key: "customers", kind: "number" },
        pointColumn("earned", "pointsEarned"),
        pointColumn("takenBack", "pointsTakenBack"),
        pointColumn("redeemed", "pointsSpent"),
        { key: "redeemedValue", label: "reports.columns.paidWithPoints", kind: "money" },
        pointColumn("adjusted", "pointsAdjusted"),
        pointColumn("netPoints", "netPoints"),
      ],
      rows: reportRows,
      totals: {
        customers: num(everyone[0]?.customers),
        earned: sum("earned"),
        takenBack: sum("takenBack"),
        redeemed: sum("redeemed"),
        redeemedValue: money(sum("redeemedValue")),
        adjusted: sum("adjusted"),
        netPoints: sum("net"),
      },
      notes: [{ key: "reports.notes.loyaltyByBranch" }],
      totalRows: ordered.length,
    };
  },
});
