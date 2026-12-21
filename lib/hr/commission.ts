import "server-only";

import { asc, inArray, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { normalizeSalesTargets } from "@/lib/dashboard/till-home";
import { commissionHistories } from "@/lib/hr/commission-rates";
import {
  bonusFor,
  bonusWindowsEndingIn,
  rateOn,
  rateTrail,
  resolveBonusRule,
  resolveLineRate,
  ruleCoversItem,
  type BonusWindow,
  type CommissionItem,
  type CommissionPerson,
  type CommissionRuleFacts,
} from "@/lib/hr/commission-rules";
import { listCommissionRuleFacts } from "@/lib/hr/commission-rule-store";
import { resolveServiceCommission, SERVICE_COMMISSION_KIND } from "@/lib/hr/commission-service-rule";
import type { WeekDay } from "@/lib/hr/hr-values";
import { isValidId } from "@/lib/ids";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { saleReturns, sales, userExtraRoles, users } from "@/lib/pg/schema";
import type { ReportViewer } from "@/lib/reports/report-context";
import { keptSales, LINE_NET, windowInstants, windowNarrowing } from "@/lib/reports/sales/sale-facts";
import { normalizeHrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * What each salesperson earns in commission over a period (docs/HRM_PLAN.md
 * §4.9, P28): the one calculation behind Sales by salesperson and the pay
 * run's "Commission" line (W2-B).
 *
 * It reads the same facts as the sales reports (lib/reports/sales/sale-facts.ts):
 * a sale line counts on its sale's day, a return line on the return's day
 * against the sale's salesperson, and a sale voided in the period after
 * being rung up before it is taken back on the day of the void; a sale voided
 * in its own period never happened. Each line earns the percent that applied
 * on the day of its sale — the person's own rate that day (P28 a) or the most
 * specific rule (P28 b) — so a return takes back what its sale earned, and a
 * rate changed later moves nothing already sold. The category and brand are
 * the product's today, as Sales by category reads them.
 *
 * On top, each week and calendar month that ends in the period may earn a
 * target bonus, counted on that whole week's or month's net sales.
 *
 * Sums are kept exact and rounded once: the commission on the lines (sales
 * less returns) once per person, and each bonus once. Gift cards earn none.
 */

export interface CommissionPeriod {
  from: string;
  to: string;
}

export interface CommissionBonus {
  ruleId: string;
  period: BonusWindow["period"];
  from: string;
  to: string;
  /** The window's net sales in the rule's scope. */
  net: number;
  amount: number;
}

export interface PersonCommission {
  userId: string;
  /** Net of the lines sold in the period (and voids taken back), before returns. */
  salesNet: number;
  /** Net of the returns taken in the period (negative). */
  returnsNet: number;
  /** What the period's sale lines earned (voids taken back). */
  salesCommission: number;
  /** What its returns took back (negative). */
  returnsCommission: number;
  /**
   * BT port wave 5: what `service` rules paid on the services the person did through appointments, and on the till's
   * service lines naming them as the stylist, less those lines' returns.
   */
  serviceCommission: number;
  /** Sales less returns, with the service commission, rounded once: the pay run's "Commission" line. */
  commission: number;
  bonuses: CommissionBonus[];
  bonus: number;
  total: number;
  /** The person's own rate through the period: [2] or [2, 3] when it changed ("2% → 3%"). */
  rates: Array<number | null>;
}

export interface CommissionInput {
  /** The salespeople to count; every salesperson with a fact when not given. */
  userIds?: readonly string[] | null;
  period: CommissionPeriod;
  timezone: string;
  currency: string;
  /** One branch, as a report narrows; every branch the viewer sees otherwise. */
  locationId?: string | null;
  viewer?: Pick<ReportViewer, "scope">;
  /** Settings → HR "Week starts on"; read from the settings when not given. */
  weekStartsOn?: WeekDay;
}

/** Facts summed by what decides their percent: the person, the fact's day, the sale's day, the item. */
interface FactGroup {
  salespersonId: string;
  isReturn: boolean;
  day: string;
  saleDay: string;
  item: CommissionItem;
  net: number;
}

/** The sale and the return as the query below names them (`sales s`, `sale_returns r`). */
const s = alias(sales, "s");
const r = alias(saleReturns, "r");

const EVERY_BRANCH: Pick<ReportViewer, "scope"> = { scope: { locationIds: null, registerIds: null } };

/** The facts of a window that earn commission, summed by person, kind, days and item. */
async function commissionFacts(
  window: { period: CommissionPeriod; timezone: string; locationId: string | null },
  viewer: Pick<ReportViewer, "scope">,
  userIds: readonly string[] | null,
): Promise<FactGroup[]> {
  const { start, end } = windowInstants(window);
  const onSale = windowNarrowing(window, viewer, s);
  const onReturn = windowNarrowing(window, viewer, r);
  const inPeriod = (column: string) => sql`${sql.raw(column)} >= ${start} and ${sql.raw(column)} < ${end}`;
  const day = (column: SQL) => sql`to_char(${column} at time zone ${window.timezone}, 'YYYY-MM-DD')`;
  const people: SQL = userIds === null ? sql`true` : userIds.length === 0 ? sql`false` : sql`f.salesperson_id in (${sql.join(userIds.map((id) => sql`${id}`), sql`, `)})`;
  const { rows } = await getDb().execute<{
    salesperson_id: string;
    is_return: boolean;
    day: string;
    sale_day: string;
    product_id: string | null;
    category_id: string | null;
    brand_id: string | null;
    net: string;
  }>(sql`
    select f.salesperson_id, f.is_return, ${day(sql`f.at`)} as day, ${day(sql`f.sold_at`)} as sale_day,
      f.product_id, p.category_id, p.brand_id, sum(f.net) as net
    from (
      select s.salesperson_id, false as is_return, s.sold_at as at, s.sold_at, l.product_id, l.kind, ${LINE_NET} as net
      from sales s join sale_lines l on l.sale_id = s.id
      where ${onSale} and ${inPeriod("s.sold_at")} and ${keptSales(start, end)}
      union all
      -- Rung up before the period and voided in it: taken back on the void's day, at its sale's rate.
      select s.salesperson_id, false, s.voided_at, s.sold_at, l.product_id, l.kind, -${LINE_NET}
      from sales s join sale_lines l on l.sale_id = s.id
      where ${onSale} and s.status = 'voided' and ${inPeriod("s.voided_at")} and s.sold_at < ${start}
      union all
      select r.salesperson_id, true, r.returned_at, coalesce(o.sold_at, r.returned_at), rl.product_id, rl.kind, -rl.amount
      from sale_returns r
      join sale_return_lines rl on rl.return_id = r.id
      left join sales o on o.id = r.sale_id
      where ${onReturn} and ${inPeriod("r.returned_at")}
    ) f
    left join products p on p.id = f.product_id
    where f.kind <> 'gift_card' and f.salesperson_id is not null and ${people}
    group by 1, 2, 3, 4, 5, 6, 7`);
  return rows.map((row) => ({
    salespersonId: row.salesperson_id,
    isReturn: row.is_return === true,
    day: row.day,
    saleDay: row.sale_day,
    item: { productId: row.product_id, categoryId: row.category_id, brandId: row.brand_id },
    net: Number(row.net) || 0,
  }));
}

/** BT port wave 5: a service line done in the period by a provider who signs in (the commission rule kind `service`). */
interface ServiceFact {
  userId: string;
  day: string;
  item: CommissionItem;
  price: number;
  /** The services counted: 1 for an appointment item, the line's quantity, negative for a return (a fixed-amount rule pays per one). */
  units: number;
}

/**
 * The service lines of the window's completed appointments, by the login of the staff member who did each (Appointments
 * → Reports → People reads the same lines). On the appointment's day; a branch narrows as the sales facts do.
 *
 * Also a service line sold at the till naming its stylist (`sale_lines.provider_employee_id`) that no completed appointment
 * of its sale holds, at the line's net on its sale's day, and that line's returns in the window, negative (a return takes
 * it back) on the return's day.
 */
async function serviceFacts(
  window: { period: CommissionPeriod; timezone: string; locationId: string | null },
  viewer: Pick<ReportViewer, "scope">,
  userIds: readonly string[] | null,
): Promise<ServiceFact[]> {
  if (userIds !== null && userIds.length === 0) return [];
  const { start, end } = windowInstants(window);
  const branches = window.locationId ? [window.locationId] : viewer.scope.locationIds;
  const onSale = windowNarrowing(window, viewer, s);
  const onReturn = windowNarrowing(window, viewer, r);
  const people = userIds === null ? sql`` : sql`and lower(e.user_id) in (${sql.join(userIds.map((id) => sql`${id}`), sql`, `)})`;
  const day = (column: string) => sql`to_char(${sql.raw(column)} at time zone ${window.timezone}, 'YYYY-MM-DD')`;
  // A till line's stylist is paid only where no completed appointment of its sale holds the same service: the
  // appointment's item already pays its person (no double count).
  const notByAppointment = (sale: string) =>
    sql`not exists (select 1 from appointments ca join appointment_items ci on ci.appointment_id = ca.id where ca.sale_id = ${sql.raw(sale)}.id and ca.status = 'completed' and ci.product_id = l.product_id)`;
  const { rows } = await getDb().execute<{ user_id: string; day: string; product_id: string; category_id: string | null; brand_id: string | null; price: string; units: string }>(sql`
    select lower(e.user_id) as user_id, ${day("i.starts_at")} as day,
      i.product_id, p.category_id, p.brand_id, i.price, 1 as units
    from appointment_items i
    join appointments a on a.id = i.appointment_id
    join employees e on e.id = i.employee_id
    left join products p on p.id = i.product_id
    where a.status = 'completed' and a.starts_at >= ${start} and a.starts_at < ${end} and e.user_id is not null
      ${branches ? (branches.length === 0 ? sql`and false` : sql`and a.location_id in (${sql.join(branches.map((id) => sql`${id}`), sql`, `)})`) : sql``}
      ${people}
    union all
    -- A service line sold at the till naming its stylist (a walk-in), at its net, on its sale's day.
    select lower(e.user_id), ${day("s.sold_at")}, l.product_id, p.category_id, p.brand_id, ${LINE_NET}, l.qty
    from sale_lines l
    join sales s on s.id = l.sale_id
    join employees e on e.id = l.provider_employee_id
    left join products p on p.id = l.product_id
    where l.provider_employee_id is not null and l.kind = 'service' and s.status <> 'voided' and e.user_id is not null
      and s.sold_at >= ${start} and s.sold_at < ${end} and ${onSale} ${people} and ${notByAppointment("s")}
    union all
    -- Its return takes back what the line earned, on the return's day.
    select lower(e.user_id), ${day("r.returned_at")}, l.product_id, p.category_id, p.brand_id, -rl.amount, -rl.qty
    from sale_return_lines rl
    join sale_returns r on r.id = rl.return_id
    join sale_lines l on l.id = rl.sale_line_id
    join sales o on o.id = l.sale_id
    join employees e on e.id = l.provider_employee_id
    left join products p on p.id = l.product_id
    where l.provider_employee_id is not null and l.kind = 'service' and o.status <> 'voided' and e.user_id is not null
      and r.returned_at >= ${start} and r.returned_at < ${end} and ${onReturn} ${people} and ${notByAppointment("o")}`);
  return rows.map((row) => ({
    userId: row.user_id,
    day: row.day,
    item: { productId: row.product_id, categoryId: row.category_id, brandId: row.brand_id },
    price: Number(row.price) || 0,
    units: Number(row.units) || 0,
  }));
}

/** The salespeople as the rules match them: their roles (the main one and the extras) and their own targets. */
async function commissionPeople(userIds: readonly string[]): Promise<Map<string, CommissionPerson>> {
  const ids = userIds.filter(isValidId);
  const people = new Map<string, CommissionPerson>();
  if (ids.length === 0) return people;
  const [logins, extras] = await Promise.all([
    getDb().select({ id: users.id, roleId: users.roleId, salesTargets: users.salesTargets }).from(users).where(inArray(users.id, ids)),
    getDb()
      .select({ userId: userExtraRoles.userId, roleId: userExtraRoles.roleId })
      .from(userExtraRoles)
      .where(inArray(userExtraRoles.userId, ids))
      .orderBy(asc(userExtraRoles.position)),
  ]);
  for (const login of logins) {
    const targets = normalizeSalesTargets(login.salesTargets);
    people.set(login.id, { userId: login.id, roleIds: login.roleId ? [login.roleId] : [], targets: { weekly: targets.weekly, monthly: targets.monthly } });
  }
  for (const extra of extras) {
    const person = people.get(extra.userId);
    if (person) people.set(extra.userId, { ...person, roleIds: [...person.roleIds, extra.roleId] });
  }
  return people;
}

/** Each salesperson's commission over the period; a person with nothing to count is left out. */
export async function commissionFor(input: CommissionInput): Promise<Map<string, PersonCommission>> {
  const viewer = input.viewer ?? EVERY_BRANCH;
  const locationId = input.locationId ?? null;
  const userIds = input.userIds ? input.userIds.map((id) => id.toLowerCase()) : null;
  const weekStartsOn = input.weekStartsOn ?? normalizeHrSettings((await getSettingsLean()).hr).weekStartsOn;
  const [facts, rules] = await Promise.all([
    commissionFacts({ period: input.period, timezone: input.timezone, locationId }, viewer, userIds),
    listCommissionRuleFacts(),
  ]);
  // BT port wave 5: only while a `service` rule exists, the services each provider did (paid by those rules alone).
  const services = rules.some((rule) => rule.kind === SERVICE_COMMISSION_KIND && rule.isActive)
    ? await serviceFacts({ period: input.period, timezone: input.timezone, locationId }, viewer, userIds)
    : [];

  // The bonus windows ending in the period, and their facts (they may start before it).
  const bonusRules = rules.filter((rule) => rule.kind === "target_bonus" && rule.isActive);
  const windows = bonusRules.length > 0 ? bonusWindowsEndingIn(input.period.from, input.period.to, weekStartsOn) : [];
  const span = windows.length > 0 ? { from: windows.reduce((min, w) => (w.from < min ? w.from : min), input.period.from), to: input.period.to } : null;
  const bonusFacts = span
    ? span.from === input.period.from
      ? facts
      : await commissionFacts({ period: span, timezone: input.timezone, locationId }, viewer, userIds)
    : [];

  const ids = [...new Set([...[...facts, ...bonusFacts].map((fact) => fact.salespersonId), ...services.map((fact) => fact.userId)])];
  const [people, histories] = await Promise.all([commissionPeople(ids), commissionHistories(ids)]);
  const results = new Map<string, PersonCommission>();
  const money = (value: number) => quantizeToCurrency(value, input.currency);

  for (const id of ids) {
    const person = people.get(id) ?? { userId: id, roleIds: [] };
    const history = histories.get(id) ?? [];
    let salesNet = 0;
    let returnsNet = 0;
    let salesCommission = 0;
    let returnsCommission = 0;
    for (const fact of facts) {
      if (fact.salespersonId !== id) continue;
      const { rate } = resolveLineRate({ item: fact.item, person, day: fact.saleDay, rules, personalRate: rateOn(history, fact.saleDay) });
      const earned = (fact.net * rate) / 100;
      if (fact.isReturn) {
        returnsNet += fact.net;
        returnsCommission += earned;
      } else {
        salesNet += fact.net;
        salesCommission += earned;
      }
    }
    const bonuses: CommissionBonus[] = [];
    for (const window of windows) {
      const rule = resolveBonusRule(person, window, bonusRules);
      if (!rule) continue;
      const net = bonusFacts
        .filter((fact) => fact.salespersonId === id && fact.day >= window.from && fact.day <= window.to && ruleCoversItem(rule, fact.item))
        .reduce((sum, fact) => sum + fact.net, 0);
      const amount = money(bonusFor(rule, person, net));
      if (amount !== 0) bonuses.push({ ruleId: rule.id, period: window.period, from: window.from, to: window.to, net: money(net), amount });
    }
    // A service line earns only what a `service` rule gives the provider (no fallback to a rate: the sale's
    // salesperson already earns theirs on the till sale).
    let serviceEarned = 0;
    for (const fact of services) {
      if (fact.userId !== id) continue;
      const earned = resolveServiceCommission({ item: fact.item, person, day: fact.day, lineAmount: fact.price, rules, personalRate: null });
      // A fixed amount is per service: times the units (a return's are negative); a percent is on the amount.
      if (earned.source.kind === "service_rule") serviceEarned += earned.rate === 0 ? earned.amount * fact.units : earned.amount;
    }
    const serviceCommission = money(serviceEarned);
    const commission = money(salesCommission + returnsCommission + serviceEarned);
    const bonus = money(bonuses.reduce((sum, entry) => sum + entry.amount, 0));
    const hasFacts = facts.some((fact) => fact.salespersonId === id) || serviceCommission !== 0;
    if (!hasFacts && bonuses.length === 0) continue;
    results.set(id, {
      userId: id,
      salesNet: money(salesNet),
      returnsNet: money(returnsNet),
      salesCommission: money(salesCommission),
      returnsCommission: money(returnsCommission),
      serviceCommission,
      commission,
      bonuses,
      bonus,
      total: money(commission + bonus),
      rates: rateTrail(history, input.period.from, input.period.to),
    });
  }
  return results;
}
