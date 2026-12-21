import { inArray, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { cateringEquipmentAllocations } from "@/lib/pg/schema";
import { tenantHasModule } from "@/lib/port-shims/entitlements";
import type { CateringActor } from "../catering-actor";
import { allocationViews, defaultWindow, type AllocationView } from "./equipment";
import { CATERING_LOGISTICS_KEYS, eventFor, LOGISTICS_READERS, mayCatering, requireCatering, rowsOf, sessionsOf, type SessionFacts } from "./logistics-access";
import { postedLogisticsCosts, type PostedCost } from "./session-costs";
import { HRM_MODULE, staffOfSessions, type SessionStaffView } from "./session-staff";

/**
 * BT Catering lane C4 (D-808): the event page's Logistics tab in one read: each session with its vehicle and driver (names),
 * the equipment allocated to it with what came back, its staff; the logistics costs already written to the event's project;
 * whether HR's roster is there to pick from; and what this person may do.
 */

export interface SessionLogisticsView extends SessionFacts {
  vehicleName: string | null;
  driverName: string | null;
  defaultOutAt: string;
  defaultDueBackAt: string;
  equipment: AllocationView[];
  staff: SessionStaffView[];
  staffCost: number;
}

export interface EventLogisticsView {
  eventId: string;
  number: string;
  status: string;
  locationId: string;
  projectId: string | null;
  hrOn: boolean;
  sessions: SessionLogisticsView[];
  costs: PostedCost[];
  can: { allocate: boolean; override: boolean; logistics: boolean };
}

export async function eventLogistics(eventId: string, actor: CateringActor): Promise<EventLogisticsView> {
  requireCatering(actor, LOGISTICS_READERS);
  const event = await eventFor(db, eventId, actor);
  const sessions = await sessionsOf(db, event.id);
  const sessionIds = sessions.map((session) => session.id);
  const [equipment, staff, costs, hrOn] = await Promise.all([
    sessionIds.length ? allocationViews(db, inArray(cateringEquipmentAllocations.sessionId, sessionIds)) : Promise.resolve([] as AllocationView[]),
    staffOfSessions(db, sessionIds),
    postedLogisticsCosts(db, event.projectId),
    tenantHasModule(HRM_MODULE),
  ]);
  const vehicleIds = [...new Set(sessions.map((session) => session.vehicleId).filter((id): id is string => Boolean(id)))];
  const driverIds = [...new Set(sessions.map((session) => session.driverStaffId).filter((id): id is string => Boolean(id)))];
  const vehicles = new Map<string, string>();
  const drivers = new Map<string, string>();
  if (vehicleIds.length) {
    for (const row of await rowsOf(db, sql`select id, registration, name from delivery_vehicles where id in (${sql.join(vehicleIds.map((id) => sql`${id}`), sql`, `)})`)) {
      vehicles.set(String(row.id), [row.registration, row.name].filter(Boolean).join(" · "));
    }
  }
  if (driverIds.length) {
    for (const row of await rowsOf(db, sql`select id, name from staff where id in (${sql.join(driverIds.map((id) => sql`${id}`), sql`, `)})`)) drivers.set(String(row.id), String(row.name));
  }
  const logistics = mayCatering(actor, CATERING_LOGISTICS_KEYS.logistics);
  return {
    eventId: event.id,
    number: event.number,
    status: event.status,
    locationId: event.locationId,
    projectId: event.projectId,
    hrOn,
    sessions: sessions.map((session) => {
      const window = defaultWindow(session);
      const mine = staff.filter((row) => row.sessionId === session.id);
      return {
        ...session,
        vehicleName: session.vehicleId ? (vehicles.get(session.vehicleId) ?? null) : null,
        driverName: session.driverStaffId ? (drivers.get(session.driverStaffId) ?? null) : null,
        defaultOutAt: window.outAt,
        defaultDueBackAt: window.dueBackAt,
        equipment: equipment.filter((row) => row.sessionId === session.id),
        staff: mine,
        staffCost: Math.round(mine.filter((row) => row.status === "active").reduce((sum, row) => sum + row.cost, 0) * 10_000) / 10_000,
      };
    }),
    costs,
    can: { allocate: logistics || mayCatering(actor, CATERING_LOGISTICS_KEYS.manage), override: logistics, logistics },
  };
}
