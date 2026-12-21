import type { PortRequest as FastifyRequest } from "@/lib/port-shims/contract-routes";
import {
  cateringEquipmentAllocateContract,
  cateringEquipmentAvailabilityContract,
  cateringEquipmentOutContract,
  cateringEquipmentPickerContract,
  cateringEquipmentReleaseContract,
  cateringEquipmentReturnContract,
  cateringEventContractContract,
  cateringEventSheetContract,
  cateringLogisticsContracts,
  cateringLogisticsEventContract,
  cateringLogisticsVehiclesContract,
  cateringReportsSummaryContract,
  cateringSessionCostsContract,
  cateringSessionRosterContract,
  cateringSessionStaffAddContract,
  cateringSessionStaffReleaseContract,
  cateringSessionStaffUpdateContract,
  cateringSessionVehicleContract,
} from "@/lib/catering/contracts";
import { registerContractRoute, respond } from "@/lib/port-shims/contract-routes";
import type { CateringActor } from "@/lib/catering/catering-actor";
import { allocateEquipment, equipmentAvailability, equipmentOut, equipmentPicker, releaseAllocation, returnEquipment } from "@/lib/catering/logistics/equipment";
import { eventLogistics } from "@/lib/catering/logistics/event-logistics";
import { postSessionCosts } from "@/lib/catering/logistics/session-costs";
import { addSessionStaff, releaseSessionStaff, rosterShiftsForSession, updateSessionStaff } from "@/lib/catering/logistics/session-staff";
import { setSessionVehicle, vehicleOptions } from "@/lib/catering/logistics/session-vehicle";
import { eventContract, eventSheet } from "@/lib/catering/prints/catering-prints";
import { cateringReportsSummary } from "@/lib/catering/reports/catering-reports-page";
import { API_CACHE_CONTROL } from "@/lib/port-shims/contract-routes";
import { tillActor } from "@/lib/restaurant/api/access";
import { defineModule } from "@/lib/port-shims/contract-routes";

/**
 * BT Catering lane C4 (D-808; packages/contracts/src/routes/catering-logistics.ts): an event's logistics (equipment allocated
 * and returned, vehicle and driver, staff, the costs written to its project), the equipment still out, the reports page's
 * strip and the two prints (event sheet, contract), under the opt-in `catering` module (every contract names it). Each route
 * calls a core service with the member's catering actor. HTTP only. Never cached.
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;

/** The member as catering's actor (C1's `CateringActor`): the till's actor without the till's own key (the contract named catering's keys). */
async function actorOf(request: FastifyRequest): Promise<CateringActor> {
  const actor = await tillActor(request as never, { posAccess: false });
  return {
    operator: { id: actor.operator.id, name: actor.operator.name, isOwner: actor.operator.isOwner, permissions: actor.operator.permissions },
    scope: actor.viewer.scope,
    audit: actor.audit,
  };
}

export default defineModule({
  name: "catering-logistics",
  contracts: cateringLogisticsContracts,
  register(app) {
    // The event's logistics tab.
    registerContractRoute(app, cateringLogisticsEventContract, async ({ request, params }) => respond(await eventLogistics(params.id, await actorOf(request)), NO_STORE));

    // Equipment.
    registerContractRoute(app, cateringEquipmentPickerContract, async ({ request, query }) => respond({ items: await equipmentPicker(query, await actorOf(request)) }, NO_STORE));
    registerContractRoute(app, cateringEquipmentAvailabilityContract, async ({ request, query }) => respond(await equipmentAvailability(query, await actorOf(request)), NO_STORE));
    registerContractRoute(app, cateringEquipmentOutContract, async ({ request, query }) => respond({ rows: await equipmentOut({ locationId: query.locationId ?? null, overdueOnly: query.overdueOnly === true, limit: 500 }, await actorOf(request)) }, NO_STORE));
    registerContractRoute(app, cateringEquipmentAllocateContract, async ({ request, body }) => respond(await allocateEquipment(body, await actorOf(request)), { status: 201, ...NO_STORE }));
    registerContractRoute(app, cateringEquipmentReleaseContract, async ({ request, params, body }) => respond(await releaseAllocation(params.id, body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, cateringEquipmentReturnContract, async ({ request, params, body }) => respond(await returnEquipment(params.id, body, await actorOf(request)), { status: 201, ...NO_STORE }));

    // Vehicle and driver.
    registerContractRoute(app, cateringLogisticsVehiclesContract, async ({ request }) => respond(await vehicleOptions(await actorOf(request)), NO_STORE));
    registerContractRoute(app, cateringSessionVehicleContract, async ({ request, params, body }) => respond(await setSessionVehicle(params.id, body, await actorOf(request)), NO_STORE));

    // Staff.
    registerContractRoute(app, cateringSessionRosterContract, async ({ request, params }) => respond(await rosterShiftsForSession(params.id, await actorOf(request)), NO_STORE));
    registerContractRoute(app, cateringSessionStaffAddContract, async ({ request, params, body }) => respond(await addSessionStaff(params.id, body, await actorOf(request)), { status: 201, ...NO_STORE }));
    registerContractRoute(app, cateringSessionStaffUpdateContract, async ({ request, params, body }) => respond(await updateSessionStaff(params.id, body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, cateringSessionStaffReleaseContract, async ({ request, params }) => respond(await releaseSessionStaff(params.id, await actorOf(request)), NO_STORE));

    // Costs to the event's project.
    registerContractRoute(app, cateringSessionCostsContract, async ({ request, params, body }) => respond({ costs: await postSessionCosts(params.id, body, await actorOf(request)) }, NO_STORE));

    // The reports page and the prints.
    registerContractRoute(app, cateringReportsSummaryContract, async ({ request, query }) => respond(await cateringReportsSummary(query, await actorOf(request)), NO_STORE));
    registerContractRoute(app, cateringEventSheetContract, async ({ request, params }) => respond(await eventSheet(params.id, await actorOf(request)), NO_STORE));
    registerContractRoute(app, cateringEventContractContract, async ({ request, params }) => respond(await eventContract(params.id, await actorOf(request)), NO_STORE));
  },
});
