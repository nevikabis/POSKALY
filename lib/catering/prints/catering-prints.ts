import { inArray, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { cateringEquipmentAllocations } from "@/lib/pg/schema";
import { getSettingsLean } from "@/lib/settings/settings-store";
import type { CateringActor } from "../catering-actor";
import { readCateringSettings } from "../catering-settings";
import { allocationViews, type AllocationView } from "../logistics/equipment";
import { CATERING_LOGISTICS_KEYS, eventFor, num, requireCatering, round4, rowsOf, sessionsOf, shopToday, type EventFacts, type SessionFacts } from "../logistics/logistics-access";
import { staffOfSessions, type SessionStaffView } from "../logistics/session-staff";

/**
 * BT Catering lane C4 (D-808; 19-catering.md §২ row 18): the two papers of an event, as data the web page lays out and the
 * browser prints (A4):
 *
 * - The event sheet (BEO, banquet event order): for the kitchen, the hall and the drivers. Each session that is not cancelled
 *   with its day, times, venue and address, guests, vehicle, driver and departure, its menu (packages with the dishes chosen,
 *   dishes and extras, portions per guest and quantities), the equipment allocated to it and its staff. No prices.
 * - The customer's contract: the business, the customer, the sessions, the accepted terms' snapshot (`ctr_event_terms`, the
 *   event's `terms_id`, else its latest revision: the lines, the terms text and the total), the instalment schedule (C2's
 *   `ctr_payment_schedule`, columns as catering-report-data.ts reads them) and the cancellation steps from Settings → Catering
 *   (C1's `readCateringSettings`), with places to sign.
 *
 * Who: anyone who reads the event (`catering.view`, `catering.manage`, `catering.logistics`, `catering.payments`). Another
 * branch's event is 404.
 */

const PRINT_READERS = [CATERING_LOGISTICS_KEYS.view, CATERING_LOGISTICS_KEYS.manage, CATERING_LOGISTICS_KEYS.logistics, "catering.payments"] as const;

export interface PrintBusiness {
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
}

export interface PrintMenuLine {
  id: string;
  sessionId: string;
  kind: string;
  packageName: string | null;
  sectionName: string | null;
  itemName: string | null;
  portionPerGuest: number | null;
  qty: number;
  unit: string | null;
}

export interface EventSheetSession extends SessionFacts {
  vehicleName: string | null;
  driverName: string | null;
  menu: PrintMenuLine[];
  equipment: AllocationView[];
  staff: SessionStaffView[];
}

export interface EventSheet {
  business: PrintBusiness;
  printedOn: string;
  event: EventFacts;
  sessions: EventSheetSession[];
}

export interface ContractLine {
  description: string;
  qty: number | null;
  unitPrice: number | null;
  amount: number | null;
}

export interface ContractInstalment {
  dueDate: string;
  amount: number;
  waived: boolean;
}

export interface EventContract {
  business: PrintBusiness;
  printedOn: string;
  event: EventFacts;
  sessions: SessionFacts[];
  terms: { revision: number | null; acceptedAt: string | null; lines: ContractLine[]; text: string | null; total: number } | null;
  instalments: ContractInstalment[];
  cancelSteps: Array<{ daysBefore: number; keepPercent: number }>;
}

async function businessOf(): Promise<PrintBusiness> {
  const general = ((await getSettingsLean()).general ?? {}) as { storeName?: string; storePhone?: string; storeEmail?: string; storeAddress?: string };
  const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);
  return { name: text(general.storeName) ?? "", phone: text(general.storePhone), email: text(general.storeEmail), address: text(general.storeAddress) };
}

const idList = (ids: readonly string[]) => sql.join(ids.map((id) => sql`${id}`), sql`, `);

/** The sessions' menu lines with the names of their package, section and dish (C1's columns, §9.4). */
async function menuOf(sessionIds: readonly string[]): Promise<PrintMenuLine[]> {
  if (sessionIds.length === 0) return [];
  const rows = await rowsOf(
    db,
    sql`select m.id, m.session_id, m.kind, pk.name as package_name, ps.name as section_name,
          p.name || coalesce(' · ' || v.name, '') as item_name, m.portion_per_guest::text as portion_per_guest, m.qty::text as qty, u.symbol as unit
        from ctr_session_menu_lines m
        left join ctr_packages pk on pk.id = m.package_id
        left join ctr_package_sections ps on ps.id = m.section_id
        left join products p on p.id = m.product_id
        left join product_variants v on v.id = m.variant_id
        left join units u on u.id = p.unit_id
        where m.session_id in (${idList(sessionIds)})
        order by m.session_id, case m.kind when 'package' then 0 when 'dish' then 1 else 2 end, pk.name nulls last, ps.name nulls last, m.id`,
  );
  return rows.map((row) => ({
    id: String(row.id),
    sessionId: String(row.session_id),
    kind: String(row.kind),
    packageName: row.package_name ? String(row.package_name) : null,
    sectionName: row.section_name ? String(row.section_name) : null,
    itemName: row.item_name ? String(row.item_name) : null,
    portionPerGuest: row.portion_per_guest === null || row.portion_per_guest === undefined ? null : num(row.portion_per_guest),
    qty: num(row.qty),
    unit: row.unit ? String(row.unit) : null,
  }));
}

export async function eventSheet(eventId: string, actor: CateringActor): Promise<EventSheet> {
  requireCatering(actor, PRINT_READERS);
  const event = await eventFor(db, eventId, actor);
  const sessions = (await sessionsOf(db, event.id)).filter((session) => session.status !== "cancelled");
  const ids = sessions.map((session) => session.id);
  const [business, printedOn, menu, equipment, staff] = await Promise.all([
    businessOf(),
    shopToday(),
    menuOf(ids),
    ids.length ? allocationViews(db, inArray(cateringEquipmentAllocations.sessionId, ids)) : Promise.resolve([] as AllocationView[]),
    staffOfSessions(db, ids),
  ]);
  const vehicleIds = [...new Set(sessions.map((session) => session.vehicleId).filter((id): id is string => Boolean(id)))];
  const driverIds = [...new Set(sessions.map((session) => session.driverStaffId).filter((id): id is string => Boolean(id)))];
  const vehicles = new Map<string, string>();
  const drivers = new Map<string, string>();
  if (vehicleIds.length) for (const row of await rowsOf(db, sql`select id, registration, name from delivery_vehicles where id in (${idList(vehicleIds)})`)) vehicles.set(String(row.id), [row.registration, row.name].filter(Boolean).join(" · "));
  if (driverIds.length) for (const row of await rowsOf(db, sql`select id, name from staff where id in (${idList(driverIds)})`)) drivers.set(String(row.id), String(row.name));
  return {
    business,
    printedOn,
    event,
    sessions: sessions.map((session) => ({
      ...session,
      vehicleName: session.vehicleId ? (vehicles.get(session.vehicleId) ?? null) : null,
      driverName: session.driverStaffId ? (drivers.get(session.driverStaffId) ?? null) : null,
      menu: menu.filter((line) => line.sessionId === session.id),
      equipment: equipment.filter((row) => row.sessionId === session.id && row.status !== "released"),
      staff: staff.filter((row) => row.sessionId === session.id && row.status === "active"),
    })),
  };
}

/** A terms snapshot's line (jsonb whose shape is C1's): read by the names a quotation line carries. */
function contractLineOf(raw: unknown): ContractLine | null {
  if (!raw || typeof raw !== "object") return null;
  const line = raw as Record<string, unknown>;
  const description = [line.description, line.name, line.productName, line.title].find((value) => typeof value === "string" && value.trim());
  if (!description) return null;
  const maybe = (...values: unknown[]) => {
    const found = values.find((value) => value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value)));
    return found === undefined ? null : round4(Number(found));
  };
  const qty = maybe(line.qty, line.quantity, line.guests);
  const unitPrice = maybe(line.unitPrice, line.price, line.rate);
  const amount = maybe(line.total, line.amount, line.lineTotal) ?? (qty !== null && unitPrice !== null ? round4(qty * unitPrice) : null);
  return { description: String(description).trim(), qty, unitPrice, amount };
}

export async function eventContract(eventId: string, actor: CateringActor): Promise<EventContract> {
  requireCatering(actor, PRINT_READERS);
  const event = await eventFor(db, eventId, actor);
  const [business, printedOn, sessions, settings] = await Promise.all([businessOf(), shopToday(), sessionsOf(db, event.id), readCateringSettings()]);
  const [termsRow] = await rowsOf(
    db,
    sql`select t.revision, t.accepted_at::text as accepted_at, t.lines, t.terms, t.total::text as total from ctr_event_terms t
        where t.event_id = ${event.id} ${event.termsId ? sql`and t.id = ${event.termsId}` : sql``}
        order by t.revision desc limit 1`,
  );
  const scheduleRows = await rowsOf(db, sql`select p.due_day::text as due_date, p.amount::text as amount, (p.waived_at is not null) as waived from ctr_payment_schedule p where p.event_id = ${event.id} and p.state = 'active' order by p.seq`);
  const rawLines = termsRow ? (typeof termsRow.lines === "string" ? (JSON.parse(termsRow.lines) as unknown) : termsRow.lines) : [];
  const steps = (settings as { cancelSteps?: Array<{ daysBefore: number; keepPercent: number }> }).cancelSteps ?? [];
  return {
    business,
    printedOn,
    event,
    sessions: sessions.filter((session) => session.status !== "cancelled"),
    terms: termsRow
      ? {
          revision: termsRow.revision === null || termsRow.revision === undefined ? null : Math.trunc(num(termsRow.revision)),
          acceptedAt: termsRow.accepted_at ? String(termsRow.accepted_at) : null,
          lines: (Array.isArray(rawLines) ? rawLines : []).map(contractLineOf).filter((line): line is ContractLine => line !== null),
          text: termsRow.terms ? String(termsRow.terms) : null,
          total: round4(num(termsRow.total)),
        }
      : null,
    instalments: scheduleRows.map((row) => ({ dueDate: String(row.due_date).slice(0, 10), amount: round4(num(row.amount)), waived: row.waived === true })),
    cancelSteps: [...steps].map((step) => ({ daysBefore: Math.trunc(num(step.daysBefore)), keepPercent: num(step.keepPercent) })).sort((a, b) => b.daysBefore - a.daysBefore),
  };
}
