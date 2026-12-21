import type { PortRequest as FastifyRequest } from "@/lib/restaurant/api/router";
import {
  AUTO_PARTS_CONTRACTS,
  autoPartsSettingsGetContract,
  autoPartsSettingsSaveContract,
  coreChargeContract,
  coreDepositEventsContract,
  coreDepositsFindContract,
  coreForfeitContract,
  coreReturnContract,
  coreRuleGetContract,
  coreRuleSaveContract,
  coreRulesListContract,
  customerVehicleCreateContract,
  customerVehicleGetContract,
  customerVehicleHistoryContract,
  customerVehicleOdometerContract,
  customerVehicleServiceContract,
  customerVehicleStatusContract,
  customerVehiclesFindContract,
  customerVehicleUpdateContract,
  diagramCreateContract,
  diagramGetContract,
  diagramsFindContract,
  diagramStatusContract,
  diagramUpdateContract,
  fitmentCascadeContract,
  partNumberImportContract,
  partNumberLookupContract,
  fitmentSnapshotContract,
  fitmentsGetContract,
  fitmentsSaveContract,
  fleetCostContract,
  fleetCreateContract,
  fleetGetContract,
  fleetMaintenanceContract,
  fleetPlanCreateContract,
  fleetPlanStatusContract,
  fleetPlanUpdateContract,
  fleetsFindContract,
  fleetStatusContract,
  fleetUpdateContract,
  jobVehicleGetContract,
  jobVehicleLinkContract,
  remindersFindContract,
  returnFindContract,
  returnVehicleLinkContract,
  saleVehicleGetContract,
  saleVehicleLinkContract,
  shelfLabelsContract,
  vehicleModelCreateContract,
  vehicleModelsFindContract,
  vehicleModelStatusContract,
  vehicleModelUpdateContract,
  wrongFitReportContract,
} from "@/lib/contracts/wave2";
import { registerContractRoute, respond } from "@/lib/restaurant/api/router";
import { readAutoPartsSettings, saveAutoPartsSettings } from "@/lib/auto-parts/auto-parts-settings";
import { activeCoreRules, chargeCoreDeposits, coreDepositEventsOf, findCoreDeposits, forfeitCoreDeposit, readCoreRule, returnCore, saveCoreRule } from "@/lib/auto-parts/core-deposits/core-deposits";
import { findCustomerVehicles, readCustomerVehicle, recordOdometer, recordService, saveCustomerVehicle, setCustomerVehicleStatus, vehicleHistory } from "@/lib/auto-parts/customer-vehicles/customer-vehicles";
import { findReturnForVehicle, linkReturnVehicle, linkSaleVehicle, linkServiceJobVehicle, saleVehicles, serviceJobVehicle, wrongFitDemand } from "@/lib/auto-parts/customer-vehicles/vehicle-lines";
import { findDiagrams, readDiagram, saveDiagram, setDiagramStatus, shelfLabelItems } from "@/lib/auto-parts/diagrams/part-diagrams";
import { fitmentCascade, fitmentSnapshot, productFitments, saveProductFitments } from "@/lib/auto-parts/fitment/part-fitments";
import { findVehicleModels, saveVehicleModel, setVehicleModelStatus } from "@/lib/auto-parts/fitment/vehicle-models";
import { fleetCost, findFleets, readFleet, recordMaintenance, saveFleet, saveMaintenancePlan, setFleetStatus, setMaintenancePlanStatus } from "@/lib/auto-parts/fleets/fleets";
import { recentServiceReminders, vehiclesDueSoon } from "@/lib/auto-parts/service-reminders/service-reminders";
import { API_CACHE_CONTROL } from "@/lib/http-cache-policy";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { importNumberChains } from "@/lib/auto-parts/numbers/number-import";
import { tillPartLookup } from "@/lib/auto-parts/numbers/till-part-lookup";
import { isValidId } from "@/lib/ids";
import { auditContextOf, memberSession } from "@/lib/restaurant/api/access";
import { defineModule } from "@/lib/restaurant/api/router";

/**
 * BT P Auto Parts (D-777; packages/contracts/src/routes/auto-parts.ts): vehicles and fitment, customer vehicles, the vehicle on
 * lines, the wrong-fit demand, reminders and settings, diagrams and shelf labels (`autoparts.vehicles`); core deposits
 * (`autoparts.cores`); fleets (`autoparts.fleets`). The contract gate checks the type-only feature (403 MODULE_DISABLED
 * for another type); each route calls a core service with the member's viewer. HTTP only. Never cached.
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;

async function viewerOf(request: FastifyRequest) {
  const session = await memberSession(request);
  return inventoryViewerOf(session.user);
}

export default defineModule({
  name: "autoParts",
  contracts: AUTO_PARTS_CONTRACTS,
  register(app) {
    // BT HP2 (D-750): part numbers: the till's lookup (condition and spec on each part) and the bulk import of chains.
    registerContractRoute(app, partNumberLookupContract, async ({ query }) => respond(await tillPartLookup({ number: query.number, locationId: query.locationId ?? null }), NO_STORE));
    registerContractRoute(app, partNumberImportContract, async ({ request, body }) => {
      const session = await memberSession(request);
      const actor = { userId: isValidId(session.user.id) ? session.user.id.toLowerCase() : null, audit: auditContextOf(request, session.user) };
      return respond(await importNumberChains({ text: body.text, dryRun: body.dryRun }, actor), NO_STORE);
    });
    // The vehicle master and fitment.
    registerContractRoute(app, vehicleModelsFindContract, async ({ request, query }) => respond({ models: await findVehicleModels(query, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, vehicleModelCreateContract, async ({ request, body }) => respond(await saveVehicleModel(null, body, await viewerOf(request)), { status: 201, ...NO_STORE }));
    registerContractRoute(app, vehicleModelUpdateContract, async ({ request, params, body }) => respond(await saveVehicleModel(params.id, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, vehicleModelStatusContract, async ({ request, params, body }) => respond(await setVehicleModelStatus(params.id, body.status, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, fitmentsGetContract, async ({ request, params }) => respond(await productFitments(params.productId, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, fitmentsSaveContract, async ({ request, params, body }) => respond(await saveProductFitments(params.productId, body.fitments, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, fitmentCascadeContract, async ({ request, query }) => respond(await fitmentCascade(query, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, fitmentSnapshotContract, async ({ request }) => respond(await fitmentSnapshot(await viewerOf(request)), NO_STORE));

    // Customers' vehicles.
    registerContractRoute(app, customerVehiclesFindContract, async ({ request, query }) => respond({ vehicles: await findCustomerVehicles(query, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, customerVehicleCreateContract, async ({ request, body }) => respond(await saveCustomerVehicle(null, body, await viewerOf(request)), { status: 201, ...NO_STORE }));
    registerContractRoute(app, customerVehicleGetContract, async ({ request, params }) => respond(await readCustomerVehicle(params.id, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, customerVehicleUpdateContract, async ({ request, params, body }) => respond(await saveCustomerVehicle(params.id, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, customerVehicleStatusContract, async ({ request, params, body }) => respond(await setCustomerVehicleStatus(params.id, body.status, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, customerVehicleOdometerContract, async ({ request, params, body }) => respond(await recordOdometer(params.id, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, customerVehicleServiceContract, async ({ request, params, body }) => respond(await recordService(params.id, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, customerVehicleHistoryContract, async ({ request, params }) => respond(await vehicleHistory(params.id, await viewerOf(request)), NO_STORE));

    // The vehicle on lines; the wrong-fit demand.
    registerContractRoute(app, saleVehicleLinkContract, async ({ request, params, body }) => respond(await linkSaleVehicle(params.saleId, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, saleVehicleGetContract, async ({ request, params }) => respond({ lines: await saleVehicles(params.saleId, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, returnFindContract, async ({ request, query }) => respond(await findReturnForVehicle(query.number, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, returnVehicleLinkContract, async ({ request, params, body }) => respond(await linkReturnVehicle(params.returnId, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, jobVehicleLinkContract, async ({ request, params, body }) => respond(await linkServiceJobVehicle(params.jobId, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, jobVehicleGetContract, async ({ request, params }) => respond({ vehicle: await serviceJobVehicle(params.jobId, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, wrongFitReportContract, async ({ request, query }) =>
      respond({ rows: await wrongFitDemand({ from: query.fromDay, to: query.toDay, ...(query.make ? { make: query.make } : {}) }, await viewerOf(request)) }, NO_STORE),
    );

    // Reminders and settings.
    registerContractRoute(app, remindersFindContract, async ({ request }) => {
      const viewer = await viewerOf(request);
      const [reminders, dueSoon] = await Promise.all([recentServiceReminders(viewer), vehiclesDueSoon(viewer)]);
      return respond({ reminders, dueSoon }, NO_STORE);
    });
    registerContractRoute(app, autoPartsSettingsGetContract, async () => respond(await readAutoPartsSettings(), NO_STORE));
    registerContractRoute(app, autoPartsSettingsSaveContract, async ({ body }) => respond(await saveAutoPartsSettings(body), NO_STORE));

    // Diagrams and shelf labels.
    registerContractRoute(app, diagramsFindContract, async ({ request, query }) => respond({ diagrams: await findDiagrams(query, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, diagramCreateContract, async ({ request, body }) => {
      const { hotspots, ...diagram } = body;
      return respond(await saveDiagram(null, diagram, hotspots, await viewerOf(request)), { status: 201, ...NO_STORE });
    });
    registerContractRoute(app, diagramGetContract, async ({ request, params, query }) => respond(await readDiagram(params.id, await viewerOf(request), query.locationId), NO_STORE));
    registerContractRoute(app, diagramUpdateContract, async ({ request, params, body }) => {
      const { hotspots, ...diagram } = body;
      return respond(await saveDiagram(params.id, diagram, hotspots, await viewerOf(request)), NO_STORE);
    });
    registerContractRoute(app, diagramStatusContract, async ({ request, params, body }) => respond(await setDiagramStatus(params.id, body.status, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, shelfLabelsContract, async ({ request, body }) => respond({ labels: await shelfLabelItems(body.productIds, body.locationId, await viewerOf(request)) }, NO_STORE));

    // Core deposits.
    registerContractRoute(app, coreRulesListContract, async ({ request }) => respond({ rules: await activeCoreRules(await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, coreRuleGetContract, async ({ request, params }) => respond(await readCoreRule(params.productId, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, coreRuleSaveContract, async ({ request, params, body }) => respond(await saveCoreRule(params.productId, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, coreChargeContract, async ({ request, body }) => {
      const { saleId, ...input } = body;
      return respond(await chargeCoreDeposits(saleId, input, await viewerOf(request)), NO_STORE);
    });
    registerContractRoute(app, coreDepositsFindContract, async ({ request, query }) => respond(await findCoreDeposits(query, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, coreDepositEventsContract, async ({ request, params }) => respond({ events: await coreDepositEventsOf(params.id, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, coreReturnContract, async ({ request, params, body }) => respond(await returnCore(params.id, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, coreForfeitContract, async ({ request, params, body }) => respond(await forfeitCoreDeposit(params.id, body, await viewerOf(request)), NO_STORE));

    // Fleets.
    registerContractRoute(app, fleetsFindContract, async ({ request, query }) => respond({ fleets: await findFleets(query, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, fleetCreateContract, async ({ request, body }) => respond(await saveFleet(null, body, await viewerOf(request)), { status: 201, ...NO_STORE }));
    registerContractRoute(app, fleetGetContract, async ({ request, params }) => respond(await readFleet(params.id, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, fleetUpdateContract, async ({ request, params, body }) => respond(await saveFleet(params.id, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, fleetStatusContract, async ({ request, params, body }) => respond(await setFleetStatus(params.id, body.status, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, fleetPlanCreateContract, async ({ request, params, body }) => respond(await saveMaintenancePlan(params.id, null, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, fleetPlanUpdateContract, async ({ request, params, body }) => {
      const { fleetId, ...plan } = body;
      return respond(await saveMaintenancePlan(fleetId, params.planId, plan, await viewerOf(request)), NO_STORE);
    });
    registerContractRoute(app, fleetPlanStatusContract, async ({ request, params, body }) => respond(await setMaintenancePlanStatus(params.planId, body.status, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, fleetMaintenanceContract, async ({ request, params, body }) => respond(await recordMaintenance(params.planId, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, fleetCostContract, async ({ request, params, query }) => respond(await fleetCost(params.id, { from: query.fromDay, to: query.toDay }, await viewerOf(request)), NO_STORE));
  },
});
