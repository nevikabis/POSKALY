import { sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import type { CateringActor } from "../catering-actor";
import { isId, num, round4, rowsOf, scopeSql } from "../logistics/logistics-access";

/**
 * BT Catering lane C4 (D-808; 19-catering.md §২ row 18): the figures behind the five catering reports and the reports page's
 * strip. Every read keeps to the viewer's branches (`scope`) and, when one is asked, one branch. C1's tables are read by the
 * lane contract's columns (§9.4).
 *
 * C2's tables (schema/catering-money.ts): `ctr_payment_schedule` (`id`, `event_id`, `due_day`, `amount`, `state` active or
 * void, `waived_at`) and `ctr_event_receipts` (`instalment_id`, `amount`, `status`: only `received` counts for an
 * instalment, as C2's `instalmentStatus`). Catering merge (D-808): the lane's guessed names corrected to C2's.
 */

type Scope = Pick<CateringActor, "scope">;

export interface CateringReportQuery {
  from: string;
  to: string;
  locationId: string | null;
  /** The shop's time zone (a sale's day is its business day there). */
  timezone: string;
  today: string;
}

const C2 = {
  schedule: sql.raw("ctr_payment_schedule"),
  receipts: sql.raw("ctr_event_receipts"),
} as const;

const branch = (query: CateringReportQuery, column: string) => (isId(query.locationId) ? sql`and ${sql.raw(column)} = ${query.locationId.toLowerCase()}` : sql``);
const str = (value: unknown): string | null => (value === null || value === undefined ? null : String(value));
const int = (value: unknown): number => Math.trunc(num(value));
const day = (value: unknown): string => String(value ?? "").slice(0, 10);

// ── Upcoming events ────────────────────────────────────────────────────────────────────────

export interface UpcomingSessionRow {
  eventId: string;
  eventNumber: string;
  eventStatus: string;
  eventType: string | null;
  customerName: string | null;
  contactPhone: string | null;
  sessionName: string;
  serveDate: string;
  serveAt: string | null;
  venue: string | null;
  guestsExpected: number;
  guestsGuaranteed: number;
  locationName: string | null;
  vehicleSet: boolean;
  equipmentLines: number;
  staffHeads: number;
}

/** The planned sessions of open events served in the period, soonest first, with whether their logistics are set. */
export async function upcomingSessions(query: CateringReportQuery, scope: Scope): Promise<UpcomingSessionRow[]> {
  const rows = await rowsOf(
    db,
    sql`select e.id as event_id, e.number, e.status as event_status, e.event_type, c.name as customer_name, coalesce(e.contact_phone, c.phone) as contact_phone,
          s.name as session_name, s.serve_date::text as serve_date, s.serve_at::text as serve_at, s.venue, s.guests_expected, s.guests_guaranteed,
          l.name as location_name, (s.vehicle_id is not null) as vehicle_set,
          (select count(*) from ctr_equipment_allocations a where a.session_id = s.id and a.status = 'active') as equipment_lines,
          (select coalesce(sum(st.headcount), 0) from ctr_session_staff st where st.session_id = s.id and st.status = 'active') as staff_heads
        from ctr_event_sessions s
        join ctr_events e on e.id = s.event_id
        left join customers c on c.id = e.customer_id
        left join locations l on l.id = e.location_id
        where s.status = 'planned' and e.status in ('inquiry', 'quoted', 'confirmed', 'in_production')
          and s.serve_date between ${query.from}::date and ${query.to}::date
          and ${scopeSql(scope, "e.location_id")} ${branch(query, "e.location_id")}
        order by s.serve_date, s.serve_at nulls last, s.sort_order, s.id
        limit 5000`,
  );
  return rows.map((row) => ({
    eventId: String(row.event_id),
    eventNumber: String(row.number ?? ""),
    eventStatus: String(row.event_status),
    eventType: str(row.event_type),
    customerName: str(row.customer_name),
    contactPhone: str(row.contact_phone),
    sessionName: String(row.session_name ?? ""),
    serveDate: day(row.serve_date),
    serveAt: row.serve_at ? String(row.serve_at).slice(0, 5) : null,
    venue: str(row.venue),
    guestsExpected: int(row.guests_expected),
    guestsGuaranteed: int(row.guests_guaranteed),
    locationName: str(row.location_name),
    vehicleSet: row.vehicle_set === true || row.vehicle_set === "t",
    equipmentLines: int(row.equipment_lines),
    staffHeads: int(row.staff_heads),
  }));
}

// ── Instalments due ────────────────────────────────────────────────────────────────────────

export interface InstalmentDueRow {
  scheduleId: string;
  eventId: string;
  eventNumber: string;
  eventStatus: string;
  customerName: string | null;
  contactPhone: string | null;
  dueDate: string;
  amount: number;
  paid: number;
  balance: number;
  daysOverdue: number;
  firstServeDate: string | null;
}

/**
 * Every instalment of an open event due on or before the period's last day and not paid in full (a waived one is not due),
 * oldest first: what was due before the period is still owed, so it stays on the list.
 */
export async function instalmentsDue(query: CateringReportQuery, scope: Scope): Promise<InstalmentDueRow[]> {
  const rows = await rowsOf(
    db,
    sql`select p.id as schedule_id, e.id as event_id, e.number, e.status as event_status, c.name as customer_name, coalesce(e.contact_phone, c.phone) as contact_phone,
          p.due_day::text as due_date, p.amount::text as amount,
          coalesce((select sum(r.amount) from ${C2.receipts} r where r.instalment_id = p.id and r.status = 'received'), 0)::text as paid,
          (select min(s.serve_date)::text from ctr_event_sessions s where s.event_id = e.id and s.status <> 'cancelled') as first_serve_date
        from ${C2.schedule} p
        join ctr_events e on e.id = p.event_id
        left join customers c on c.id = e.customer_id
        where p.state = 'active' and p.waived_at is null and e.status in ('quoted', 'confirmed', 'in_production', 'served') and e.sale_id is null
          and p.due_day <= ${query.to}::date
          and ${scopeSql(scope, "e.location_id")} ${branch(query, "e.location_id")}
        order by p.due_day, e.number
        limit 5000`,
  );
  const today = Date.parse(`${query.today}T00:00:00Z`);
  return rows
    .map((row) => {
      const amount = round4(num(row.amount));
      const paid = round4(num(row.paid));
      const dueDate = day(row.due_date);
      return {
        scheduleId: String(row.schedule_id),
        eventId: String(row.event_id),
        eventNumber: String(row.number ?? ""),
        eventStatus: String(row.event_status),
        customerName: str(row.customer_name),
        contactPhone: str(row.contact_phone),
        dueDate,
        amount,
        paid,
        balance: round4(Math.max(0, amount - paid)),
        daysOverdue: Math.max(0, Math.round((today - Date.parse(`${dueDate}T00:00:00Z`)) / 86_400_000)),
        firstServeDate: row.first_serve_date ? day(row.first_serve_date) : null,
      };
    })
    .filter((row) => row.balance > 0);
}

// ── Revenue by month and by package ────────────────────────────────────────────────────────

export interface RevenueMonthRow {
  month: string;
  events: number;
  guests: number;
  revenue: number;
  perGuest: number;
}

/**
 * Closed events by the month of their bill: the bill's total (a voided bill counts nothing), the events and the guests served.
 * An event served and not yet closed has no bill, so no revenue yet (19-catering.md §৫ "শেষ bill").
 */
export async function revenueByMonth(query: CateringReportQuery, scope: Scope): Promise<RevenueMonthRow[]> {
  const rows = await rowsOf(
    db,
    sql`with billed as (
          select e.id, to_char((sa.sold_at at time zone ${query.timezone})::date, 'YYYY-MM') as month, sa.total,
            (select coalesce(sum(coalesce(s.guests_served, s.guests_guaranteed, s.guests_expected, 0)), 0) from ctr_event_sessions s where s.event_id = e.id and s.status = 'served') as guests
          from ctr_events e join sales sa on sa.id = e.sale_id
          where e.status = 'closed' and sa.status <> 'voided'
            and (sa.sold_at at time zone ${query.timezone})::date between ${query.from}::date and ${query.to}::date
            and ${scopeSql(scope, "e.location_id")} ${branch(query, "e.location_id")}
        )
        select month, count(*) as events, sum(guests) as guests, sum(total)::text as revenue from billed group by month order by month`,
  );
  return rows.map((row) => {
    const revenue = round4(num(row.revenue));
    const guests = int(row.guests);
    return { month: String(row.month), events: int(row.events), guests, revenue, perGuest: guests > 0 ? round4(revenue / guests) : 0 };
  });
}

export interface RevenuePackageRow {
  packageId: string | null;
  name: string | null;
  sessions: number;
  guests: number;
  revenue: number;
  perGuest: number;
}

/**
 * The menu of the served sessions of events closed in the period, by package: each package line's quantity and amount
 * (`qty × unit_price`); dishes and extras outside a package together in one row (`packageId` null). The amounts are the
 * menu's, before the bill's charges, discount and tax.
 */
export async function revenueByPackage(query: CateringReportQuery, scope: Scope): Promise<RevenuePackageRow[]> {
  const rows = await rowsOf(
    db,
    sql`select case when m.kind = 'package' then m.package_id end as package_id, max(pk.name) as name, count(distinct m.session_id) as sessions,
          sum(case when m.kind = 'package' then m.qty else 0 end)::text as guests, sum(m.qty * m.unit_price)::text as revenue
        from ctr_session_menu_lines m
        join ctr_event_sessions s on s.id = m.session_id and s.status = 'served'
        join ctr_events e on e.id = s.event_id
        join sales sa on sa.id = e.sale_id
        left join ctr_packages pk on pk.id = m.package_id and m.kind = 'package'
        where e.status = 'closed' and sa.status <> 'voided'
          and (sa.sold_at at time zone ${query.timezone})::date between ${query.from}::date and ${query.to}::date
          and ${scopeSql(scope, "e.location_id")} ${branch(query, "e.location_id")}
        group by 1
        order by sum(m.qty * m.unit_price) desc nulls last`,
  );
  return rows.map((row) => {
    const revenue = round4(num(row.revenue));
    const guests = int(row.guests);
    return { packageId: str(row.package_id), name: str(row.name), sessions: int(row.sessions), guests, revenue, perGuest: guests > 0 ? round4(revenue / guests) : 0 };
  });
}

// ── Event margin ───────────────────────────────────────────────────────────────────────────

export interface EventMarginRow {
  eventId: string;
  eventNumber: string;
  eventStatus: string;
  customerName: string | null;
  lastServeDate: string;
  guests: number;
  revenue: number;
  billed: boolean;
  material: number;
  labour: number;
  transport: number;
  equipment: number;
  other: number;
  cost: number;
  margin: number;
  marginPercent: number | null;
}

/**
 * Events whose last served session falls in the period (served or closed): revenue is the bill's total once closed, the
 * contract's total until then (`billed` false); costs are the event's project's active costs by kind (raw material, labour,
 * transport, equipment loss and the rest, as C3 and C4 wrote them and as typed on the project). No project: no costs.
 */
export async function eventMargins(query: CateringReportQuery, scope: Scope): Promise<EventMarginRow[]> {
  const rows = await rowsOf(
    db,
    sql`with ev as (
          select e.id, e.number, e.status, c.name as customer_name, e.project_id, e.contract_total,
            case when sa.id is not null and sa.status <> 'voided' then sa.total end as billed_total,
            (select max(s.serve_date) from ctr_event_sessions s where s.event_id = e.id and s.status = 'served') as last_serve,
            (select coalesce(sum(coalesce(s.guests_served, s.guests_guaranteed, s.guests_expected, 0)), 0) from ctr_event_sessions s where s.event_id = e.id and s.status = 'served') as guests
          from ctr_events e
          left join customers c on c.id = e.customer_id
          left join sales sa on sa.id = e.sale_id
          where e.status in ('served', 'closed') and ${scopeSql(scope, "e.location_id")} ${branch(query, "e.location_id")}
        )
        select ev.id, ev.number, ev.status, ev.customer_name, ev.last_serve::text as last_serve, ev.guests,
          coalesce(ev.billed_total, ev.contract_total)::text as revenue, (ev.billed_total is not null) as billed,
          coalesce(sum(pc.amount) filter (where pc.kind = 'material'), 0)::text as material,
          coalesce(sum(pc.amount) filter (where pc.kind = 'labour'), 0)::text as labour,
          coalesce(sum(pc.amount) filter (where pc.kind = 'transport'), 0)::text as transport,
          coalesce(sum(pc.amount) filter (where pc.kind = 'equipment'), 0)::text as equipment,
          coalesce(sum(pc.amount) filter (where pc.kind = 'other'), 0)::text as other
        from ev left join project_costs pc on pc.project_id = ev.project_id and pc.status = 'active'
        where ev.last_serve between ${query.from}::date and ${query.to}::date
        group by ev.id, ev.number, ev.status, ev.customer_name, ev.last_serve, ev.guests, ev.billed_total, ev.contract_total
        order by ev.last_serve, ev.number
        limit 5000`,
  );
  return rows.map((row) => {
    const revenue = round4(num(row.revenue));
    const material = round4(num(row.material));
    const labour = round4(num(row.labour));
    const transport = round4(num(row.transport));
    const equipment = round4(num(row.equipment));
    const other = round4(num(row.other));
    const cost = round4(material + labour + transport + equipment + other);
    const margin = round4(revenue - cost);
    return {
      eventId: String(row.id),
      eventNumber: String(row.number ?? ""),
      eventStatus: String(row.status),
      customerName: str(row.customer_name),
      lastServeDate: day(row.last_serve),
      guests: int(row.guests),
      revenue,
      billed: row.billed === true || row.billed === "t",
      material,
      labour,
      transport,
      equipment,
      other,
      cost,
      margin,
      marginPercent: revenue > 0 ? Math.round((margin / revenue) * 10_000) / 100 : null,
    };
  });
}

// ── The reports page's strip ───────────────────────────────────────────────────────────────

export interface CateringReportSummary {
  today: string;
  /** Planned sessions in the next 7 days (today included) and their expected guests. */
  sessionsNext7: number;
  guestsNext7: number;
  /** Instalments due by today and not paid: how many and what is owed. */
  instalmentsOverdue: number;
  owedOverdue: number;
  /** Equipment allocations past their due-back time with units still out. */
  equipmentOverdue: number;
  /** Bills of events closed this month (from the month's first day to today). */
  revenueThisMonth: number;
  eventsClosedThisMonth: number;
}

export async function cateringReportSummary(base: Omit<CateringReportQuery, "from" | "to">, scope: Scope): Promise<CateringReportSummary> {
  const next7 = new Date(`${base.today}T00:00:00Z`);
  next7.setUTCDate(next7.getUTCDate() + 6);
  const monthStart = `${base.today.slice(0, 7)}-01`;
  const [upcoming, owed, months, overdue] = await Promise.all([
    upcomingSessions({ ...base, from: base.today, to: next7.toISOString().slice(0, 10) }, scope),
    instalmentsDue({ ...base, from: base.today, to: base.today }, scope),
    revenueByMonth({ ...base, from: monthStart, to: base.today }, scope),
    rowsOf(
      db,
      sql`select count(*) as n from ctr_equipment_allocations a
          where a.status = 'active' and a.due_back_at < now() and ${scopeSql(scope, "a.location_id")} ${branch({ ...base, from: base.today, to: base.today }, "a.location_id")}
            and a.qty > coalesce((select sum(r.returned_qty + r.damaged_qty + r.lost_qty) from ctr_equipment_returns r where r.allocation_id = a.id), 0)`,
    ),
  ]);
  return {
    today: base.today,
    sessionsNext7: upcoming.length,
    guestsNext7: upcoming.reduce((sum, row) => sum + Math.max(row.guestsExpected, row.guestsGuaranteed), 0),
    // Posmic D-817 (C8): overdue is past its day (one due today is not), of an event still open (closed and cancelled are left out above).
    instalmentsOverdue: owed.filter((row) => row.daysOverdue > 0).length,
    owedOverdue: round4(owed.filter((row) => row.daysOverdue > 0).reduce((sum, row) => sum + row.balance, 0)),
    equipmentOverdue: int(overdue[0]?.n),
    revenueThisMonth: round4(months.reduce((sum, row) => sum + row.revenue, 0)),
    eventsClosedThisMonth: months.reduce((sum, row) => sum + row.events, 0),
  };
}
