import { sql } from "drizzle-orm";
import type { Executor } from "@/lib/pg/transaction";
import { hasPermission } from "@/lib/access/permissions";
import { canAccessLocation } from "@/lib/access/scope";
import { AuthorizationError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { businessDay, resolveTimeZone } from "@/lib/dates/business-time";
import { isValidId } from "@/lib/ids";
import { getSettingsLean } from "@/lib/settings/settings-store";
import type { CateringActor } from "../catering-actor";

/**
 * BT Catering lane C4 (D-808): what the logistics, reports and prints share. C1's event and session tables are read by raw
 * SQL here (their columns are the lane contract's, 19-catering.md §9.4), so this lane does not lean on C1's Drizzle names.
 *
 * Keys (C1 registers them): `catering.view` reads; `catering.logistics` allocates equipment (and alone may go over what is
 * available, with a reason), records returns, staff, vehicle and costs; `catering.manage` may also allocate within what is
 * available; `catering.reports` reads the reports. Another branch's event is 404.
 */

export const CATERING_LOGISTICS_KEYS = {
  view: "catering.view",
  manage: "catering.manage",
  logistics: "catering.logistics",
  reports: "catering.reports",
} as const;

export const LOGISTICS_READERS = [CATERING_LOGISTICS_KEYS.view, CATERING_LOGISTICS_KEYS.manage, CATERING_LOGISTICS_KEYS.logistics] as const;
export const LOGISTICS_WRITERS = [CATERING_LOGISTICS_KEYS.logistics] as const;
export const ALLOCATORS = [CATERING_LOGISTICS_KEYS.logistics, CATERING_LOGISTICS_KEYS.manage] as const;

export function mayCatering(actor: CateringActor, key: string): boolean {
  return actor.operator.isOwner || hasPermission(actor.operator.permissions, key);
}

export function requireCatering(actor: CateringActor, keys: readonly string[]): void {
  if (keys.some((key) => mayCatering(actor, key))) return;
  const refusal = new AuthorizationError("You do not have permission to do this");
  refusal.details = { permissions: [...keys] };
  throw refusal;
}

export const isId = (value: unknown): value is string => typeof value === "string" && isValidId(value);

export function idOrNotFound(id: unknown, what = "Not found"): string {
  if (!isId(id)) throw new NotFoundError(what);
  return id.toLowerCase();
}

export const clean = (value: unknown): string => (typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "");
export const textOrNull = (value: unknown, max = 500): string | null => {
  const text = clean(value).slice(0, max);
  return text ? text : null;
};

export function problemsBag() {
  const problems: Record<string, string[]> = {};
  const add = (field: string, message: string) => (problems[field] ??= []).push(message);
  return { problems, add };
}

export function failIf(problems: Record<string, string[]>): void {
  if (Object.keys(problems).length > 0) throw new ValidationError(problems);
}

export const round4 = (value: number) => Math.round(value * 10_000) / 10_000;
export const round6 = (value: number) => Math.round(value * 1_000_000) / 1_000_000;
export const num = (value: unknown): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};
export const money4 = (value: number) => round4(value).toFixed(4);
export const qty6 = (value: number) => round6(value).toFixed(6).replace(/\.?0+$/, "") || "0";

/** The shop's business day now (its time zone). */
export async function shopToday(at: Date = new Date()): Promise<string> {
  const timeZone = resolveTimeZone((await getSettingsLean()).general?.timezone);
  return businessDay(at, timeZone);
}

export const isDay = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));

export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + Math.trunc(days));
  return date.toISOString().slice(0, 10);
}

/**
 * A database instant read as text (`timestamptz::text`, "2026-12-07 12:00:00+00") or a clock time of a day ("18:30:00"), as
 * an ISO instant; null when there is none.
 */
export function instantOf(value: unknown, day?: string | null): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) return value.toISOString();
  const text = String(value).trim();
  if (/^\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(text)) return day ? new Date(`${day}T${text.length === 5 ? `${text}:00` : text.slice(0, 8)}Z`).toISOString() : null;
  const normal = text.replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00");
  const parsed = Date.parse(normal);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

// ── C1's event and session, read by the contract's columns ──────────────────────────────────

export interface EventFacts {
  id: string;
  number: string;
  customerId: string | null;
  customerName: string | null;
  customerPhone: string | null;
  locationId: string;
  locationName: string | null;
  contactName: string | null;
  contactPhone: string | null;
  eventType: string | null;
  status: string;
  quotationId: string | null;
  termsId: string | null;
  projectId: string | null;
  saleId: string | null;
  contractTotal: number;
  createdAt: string | null;
}

export interface SessionFacts {
  id: string;
  eventId: string;
  name: string;
  serveDate: string;
  serveAt: string | null;
  endsAt: string | null;
  venue: string | null;
  address: string | null;
  guestsExpected: number | null;
  guestsGuaranteed: number | null;
  guestsServed: number | null;
  status: string;
  vehicleId: string | null;
  driverStaffId: string | null;
  departAt: string | null;
  sortOrder: number;
}

type RawRow = Record<string, unknown>;

const str = (value: unknown): string | null => (value === null || value === undefined ? null : String(value));
const int = (value: unknown): number | null => (value === null || value === undefined ? null : Math.trunc(Number(value)));

export function eventOfRow(row: RawRow): EventFacts {
  return {
    id: String(row.id),
    number: String(row.number ?? ""),
    customerId: str(row.customer_id),
    customerName: str(row.customer_name),
    customerPhone: str(row.customer_phone),
    locationId: String(row.location_id),
    locationName: str(row.location_name),
    contactName: str(row.contact_name),
    contactPhone: str(row.contact_phone),
    eventType: str(row.event_type),
    status: String(row.status),
    quotationId: str(row.quotation_id),
    termsId: str(row.terms_id),
    projectId: str(row.project_id),
    saleId: str(row.sale_id),
    contractTotal: num(row.contract_total),
    createdAt: instantOf(row.created_at),
  };
}

export function sessionOfRow(row: RawRow): SessionFacts {
  const serveDate = String(row.serve_date ?? "").slice(0, 10);
  return {
    id: String(row.id),
    eventId: String(row.event_id),
    name: String(row.name ?? ""),
    serveDate,
    serveAt: instantOf(row.serve_at, serveDate),
    endsAt: instantOf(row.ends_at, serveDate),
    venue: str(row.venue),
    address: str(row.address),
    guestsExpected: int(row.guests_expected),
    guestsGuaranteed: int(row.guests_guaranteed),
    guestsServed: int(row.guests_served),
    status: String(row.status),
    vehicleId: str(row.vehicle_id),
    driverStaffId: str(row.driver_staff_id),
    departAt: instantOf(row.depart_at, serveDate),
    sortOrder: int(row.sort_order) ?? 0,
  };
}

export const EVENT_COLUMNS = sql.raw(`e.id, e.number, e.customer_id, c.name as customer_name, c.phone as customer_phone, e.location_id, l.name as location_name, e.contact_name,
  e.contact_phone, e.event_type, e.status, e.quotation_id, e.terms_id, e.project_id, e.sale_id, e.contract_total::text as contract_total, e.created_at::text as created_at`);
export const EVENT_FROM = sql.raw(`ctr_events e left join customers c on c.id = e.customer_id left join locations l on l.id = e.location_id`);
export const SESSION_COLUMNS = sql.raw(`s.id, s.event_id, s.name, s.serve_date::text as serve_date, s.serve_at::text as serve_at, s.ends_at::text as ends_at, s.venue, s.address,
  s.guests_expected, s.guests_guaranteed, s.guests_served, s.status, s.vehicle_id, s.driver_staff_id, s.depart_at::text as depart_at, s.sort_order`);

export async function rowsOf<T extends RawRow = RawRow>(executor: Executor, query: ReturnType<typeof sql>): Promise<T[]> {
  const result = (await executor.execute(query)) as unknown as { rows?: T[] } | T[];
  return Array.isArray(result) ? result : (result.rows ?? []);
}

/** An event the actor may see (another branch's, or none: 404). */
export async function eventFor(executor: Executor, eventId: string, actor: CateringActor): Promise<EventFacts> {
  const id = idOrNotFound(eventId, "Event not found");
  const [row] = await rowsOf(executor, sql`select ${EVENT_COLUMNS} from ${EVENT_FROM} where e.id = ${id} limit 1`);
  if (!row) throw new NotFoundError("Event not found");
  const event = eventOfRow(row);
  if (!canAccessLocation({ locationIds: actor.scope.locationIds, registerIds: null }, event.locationId)) throw new NotFoundError("Event not found");
  return event;
}

export async function sessionsOf(executor: Executor, eventId: string): Promise<SessionFacts[]> {
  const rows = await rowsOf(executor, sql`select ${SESSION_COLUMNS} from ctr_event_sessions s where s.event_id = ${eventId} order by s.serve_date, s.sort_order, s.id`);
  return rows.map(sessionOfRow);
}

/** A session with its event, both the actor's to see. */
export async function sessionFor(executor: Executor, sessionId: string, actor: CateringActor): Promise<{ session: SessionFacts; event: EventFacts }> {
  const id = idOrNotFound(sessionId, "Session not found");
  const [row] = await rowsOf(executor, sql`select ${SESSION_COLUMNS} from ctr_event_sessions s where s.id = ${id} limit 1`);
  if (!row) throw new NotFoundError("Session not found");
  const session = sessionOfRow(row);
  const event = await eventFor(executor, session.eventId, actor).catch(() => {
    throw new NotFoundError("Session not found");
  });
  return { session, event };
}

/** Event statuses whose logistics may still change. */
export const OPEN_EVENT_STATUSES = ["inquiry", "quoted", "confirmed", "in_production", "served"] as const;
export const isOpenEvent = (status: string) => (OPEN_EVENT_STATUSES as readonly string[]).includes(status);

/** A branch filter for the actor's scope, as SQL over `column` (true when the actor sees every branch). */
export function scopeSql(actor: Pick<CateringActor, "scope">, column: string) {
  const ids = actor.scope.locationIds;
  if (ids === null) return sql`true`;
  if (ids.length === 0) return sql`false`;
  return sql`${sql.raw(column)} in (${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )})`;
}
