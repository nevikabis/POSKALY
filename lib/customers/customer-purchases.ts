import "server-only";

import { and, eq, gt, gte, inArray, lt, ne, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { LocationScope } from "@/lib/access/scope";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { addDays, businessDay, dayStart, isDay } from "@/lib/dates/business-time";
import { isValidId } from "@/lib/ids";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { customers, openingDues, saleReturns, sales } from "@/lib/pg/schema";
import {
  purchaseSummaryOf,
  type CustomerPurchases,
  type PurchaseDays,
  type PurchaseItemRow,
  type PurchaseSums,
} from "@/lib/customers/customer-purchases-rules";

/**
 * A customer's purchase history (T1, the Purchases tab of their page): how
 * many sales, what they came to, what came back, what they buy most, and —
 * for the dues readers only — what they owe now.
 *
 * Read from the documents (sales and their returns), never a balance cache,
 * and inside the viewer's branches: a customer belongs to the business, but
 * their sales belong to the branch that rang them up (BRIEF §6), so a
 * manager of one branch sees the customer's sales there and nowhere else.
 * The list of sales itself is `listSales` (GET /api/sales?customerId=), read
 * with the `window` this answers, so the tiles and the list hold the same
 * sales.
 *
 * A voided sale never happened as far as the money goes: it is left out of
 * every figure (the sales reports do the same) and counted apart, so the
 * list, which shows it struck out, still adds up. A return counts in the
 * period it was taken in, as the reports count it.
 */

/** At most this many products in each "most bought" list. */
const TOP_ITEMS = 10;

export interface PurchaseViewer {
  scope: LocationScope;
  /** `customerDuesReadable`: whether "Owes now" is read at all. */
  dues: boolean;
}

/** The viewer's branches as a condition on `column` (none when they see every branch). */
function branchIn(scope: LocationScope, column: AnyColumn): SQL | undefined {
  if (scope.locationIds === null) return undefined;
  return inArray(
    column,
    scope.locationIds.filter((id) => isValidId(id)).map((id) => id.toLowerCase()),
  );
}

/** The period's days, refused when they are not two real days in order (both empty is every date). */
function checkDays(days: Partial<PurchaseDays>): PurchaseDays {
  const from = days.from ?? "";
  const to = days.to ?? "";
  if (Boolean(from) !== Boolean(to)) throw new ValidationError({ [from ? "to" : "from"]: ["Choose both days, or neither"] });
  if (from && !isDay(from)) throw new ValidationError({ from: ["Choose a date"] });
  if (to && !isDay(to)) throw new ValidationError({ to: ["Choose a date"] });
  if (from && to && from > to) throw new ValidationError({ from: ["The first day is after the last"] });
  return { from, to };
}

/** The sale as the items query names it (`sales s`), for the conditions built from its columns. */
const saleAsS = alias(sales, "s");

/** A line `l`'s value after its discounts, tax included: sale-facts' line net + tax, so the reports and this agree. */
const LINE_VALUE = sql.raw("(case when l.taxable is not null then l.taxable else l.amount - l.sale_discount end) + coalesce(l.tax, 0)");

interface ItemGroup {
  list: "amount" | "qty";
  product_id: string;
  variant_id: string | null;
  combo: boolean;
  name: string;
  sku: string | null;
  unit: string | null;
  decimals: number | null;
  qty: string;
  amount: string;
  times: string;
}

function itemRow(group: ItemGroup, currency: string): PurchaseItemRow {
  return {
    productId: String(group.product_id),
    variantId: group.variant_id ? String(group.variant_id) : null,
    combo: Boolean(group.combo),
    name: group.name,
    sku: group.sku ?? "",
    unit: group.unit ?? "",
    decimals: group.decimals ?? 0,
    qty: Number(group.qty),
    amount: quantizeToCurrency(Number(group.amount), currency),
    times: Number(group.times),
  };
}

/**
 * The customer's purchases in a period of business days (both empty: every
 * date), at the viewer's branches. 404 for a customer that does not exist.
 */
export async function customerPurchases(
  customerId: string,
  days: Partial<PurchaseDays>,
  viewer: PurchaseViewer,
): Promise<CustomerPurchases> {
  if (!isValidId(customerId)) throw new NotFoundError("Customer");
  const period = checkDays(days);
  const id = customerId.toLowerCase();
  const db = getDb();
  const [{ timezone, currency }, [exists]] = await Promise.all([
    accountingContext(),
    db.select({ id: customers._id }).from(customers).where(eq(customers._id, id)).limit(1),
  ]);
  if (!exists) throw new NotFoundError("Customer");

  // `[from, to)`: the first instant of the first day to the first of the day after the last.
  const from = period.from ? dayStart(period.from, timezone) : null;
  const to = period.to ? dayStart(addDays(period.to, 1), timezone) : null;
  const between = (column: AnyColumn) => (from && to ? and(gte(column, from), lt(column, to)) : undefined);
  const theirSalesOn = (table: { customerId: AnyColumn; locationId: AnyColumn; soldAt: AnyColumn }) => and(eq(table.customerId, id), branchIn(viewer.scope, table.locationId), between(table.soldAt));
  const theirSales = theirSalesOn(sales);
  const kept = sql`${sales.status} <> 'voided'`;

  const [[totals], [returns], items, owedSales, owedOpening] = await Promise.all([
    db
      .select({
        sales: sql<number>`count(*) filter (where ${kept})`.mapWith(Number),
        spent: sql<number>`coalesce(sum(${sales.total}) filter (where ${kept}), 0)`.mapWith(Number),
        voided: sql<number>`count(*) filter (where ${sales.status} = 'voided')`.mapWith(Number),
        // A voided sale is left out of the first and last.
        firstAt: sql<Date | null>`min(${sales.soldAt}) filter (where ${kept})`.mapWith(sales.soldAt),
        lastAt: sql<Date | null>`max(${sales.soldAt}) filter (where ${kept})`.mapWith(sales.soldAt),
      })
      .from(sales)
      .where(theirSales),
    db
      .select({
        count: sql<number>`count(*)`.mapWith(Number),
        amount: sql<number>`coalesce(sum(${saleReturns.total}), 0)`.mapWith(Number),
      })
      .from(saleReturns)
      .where(and(eq(saleReturns.customerId, id), branchIn(viewer.scope, saleReturns.locationId), between(saleReturns.returnedAt))),
    db.execute<ItemGroup>(sql`
      with lines as (
        select l.product_id, l.variant_id, l.name, l.sku, l.unit_symbol, l.unit_decimals, false as combo,
          -- Units kept: a return takes its units, and their share of the line's value, back off.
          greatest(0, l.qty - l.returned_qty) as kept,
          case when l.qty > 0 then (${LINE_VALUE}) * greatest(0, l.qty - l.returned_qty) / l.qty else 0 end as kept_value,
          -- Newest first, so each product's name and unit are the ones it was last sold under.
          row_number() over (order by s.sold_at desc, s.id collate "C" desc, l.position) as newest
        from sales s
        join sale_lines l on l.sale_id = s.id
        where ${theirSalesOn(saleAsS)!} and s.status <> 'voided' and l.combo_id is null
        -- A combo is one item, as the customer bought it: its whole combos kept, and its parts' value.
        union all
        select sc.product_id, null, sc.name, sc.sku, null, 0, true,
          greatest(0, sc.qty - sc.returned_qty),
          parts.kept_value,
          row_number() over (order by s.sold_at desc, s.id collate "C" desc, sc.position)
        from sales s
        join sale_combos sc on sc.sale_id = s.id
        cross join lateral (
          select coalesce(sum(case when l.qty > 0 then (${LINE_VALUE}) * greatest(0, l.qty - l.returned_qty) / l.qty else 0 end), 0) as kept_value
          from sale_lines l
          where l.combo_id = sc.id
        ) parts
        where ${theirSalesOn(saleAsS)!} and s.status <> 'voided'
      ), items as (
        select product_id, variant_id, bool_or(combo) as combo,
          (array_agg(name order by newest))[1] as name,
          (array_agg(sku order by newest))[1] as sku,
          (array_agg(unit_symbol order by newest))[1] as unit,
          (array_agg(unit_decimals order by newest))[1] as decimals,
          sum(kept) as qty,
          sum(kept_value) as amount,
          count(*) as times
        from lines
        group by product_id, variant_id
        -- Bought and all brought back is not "most bought".
        having sum(kept) > 0
      )
      select * from (
        select 'amount' as list, row_number() over (order by amount desc, qty desc, product_id collate "C", variant_id collate "C" nulls first) as place, *
        from items
        union all
        select 'qty', row_number() over (order by qty desc, amount desc, product_id collate "C", variant_id collate "C" nulls first), *
        from items
      ) ranked
      where place <= ${TOP_ITEMS}
      order by list, place`),
    // What they owe now, whatever the period: credit sales and deposits still owed, and the
    // opening dues carried over from the old system, at the viewer's branches. Gross of any
    // advance they paid (the Statement tab nets that). Read only for the dues readers.
    viewer.dues
      ? db
          .select({ due: sql<number>`coalesce(sum(${sales.due}), 0)`.mapWith(Number) })
          .from(sales)
          .where(and(eq(sales.customerId, id), gt(sales.due, 0), ne(sales.status, "voided"), branchIn(viewer.scope, sales.locationId)))
      : Promise.resolve(null),
    viewer.dues
      ? db
          .select({ due: sql<number>`coalesce(sum(${openingDues.due}), 0)`.mapWith(Number) })
          .from(openingDues)
          .where(
            and(
              eq(openingDues.partyType, "customer"),
              eq(openingDues.partyId, id),
              eq(openingDues.status, "posted"),
              gt(openingDues.due, 0),
              branchIn(viewer.scope, openingDues.locationId),
            ),
          )
      : Promise.resolve(null),
  ]);

  const sums: PurchaseSums = {
    sales: totals?.sales ?? 0,
    spent: totals?.spent ?? 0,
    voided: totals?.voided ?? 0,
    returns: returns?.count ?? 0,
    returnedAmount: returns?.amount ?? 0,
    firstAt: totals?.firstAt ?? null,
    lastAt: totals?.lastAt ?? null,
    ...(owedSales && owedOpening ? { owed: (owedSales[0]?.due ?? 0) + (owedOpening[0]?.due ?? 0) } : {}),
  };
  const ranked = (list: ItemGroup["list"]) => items.rows.filter((row) => row.list === list).map((group) => itemRow(group, currency));
  return {
    summary: purchaseSummaryOf(sums, currency),
    topItems: { byAmount: ranked("amount"), byQty: ranked("qty") },
    window: { from: from ? from.toISOString() : null, to: to ? to.toISOString() : null },
    today: businessDay(new Date(), timezone),
    scoped: viewer.scope.locationIds !== null,
  };
}
