import type { PortRequest as FastifyRequest } from "@/lib/port-shims/contract-routes";
import {
  ASSET_MAINTENANCE_CONTRACTS,
  maintenanceAssetContract,
  maintenanceAssetsContract,
  maintenanceAvailabilityContract,
  maintenanceDownContract,
  maintenanceDowntimeCancelContract,
  maintenanceDowntimeEndContract,
  maintenanceDowntimeOpenContract,
  maintenanceLinkContract,
  maintenancePlanCreateContract,
  maintenancePlansDueContract,
  maintenancePlanTicketContract,
  maintenancePlanUpdateContract,
  maintenanceTicketCancelContract,
  maintenanceTicketCloseContract,
  maintenanceTicketGetContract,
  maintenanceTicketOpenContract,
  maintenanceTicketReopenContract,
  maintenanceTicketsFindContract,
  maintenanceTicketUpdateContract,
  maintenanceTechniciansContract,
  maintenanceWarrantyGetContract,
  maintenanceWarrantySaveContract,
  maintenanceWarrantyVoidContract,
} from "@/lib/asset-maintenance/contracts";
import { registerContractRoute, respond } from "@/lib/port-shims/contract-routes";
import { assetAvailability, assetLinkOf, cancelDowntime, downtimesOfAsset, endDowntime, equipmentDown, linkAssetResource, openDowntime, upcomingDowntimes } from "@/lib/asset-maintenance/asset-downtime";
import { listMaintainedAssets } from "@/lib/asset-maintenance/maintenance-overview";
import { maintenanceOn, readAsset } from "@/lib/asset-maintenance/maintenance-store";
import { cancelTicket, closeTicket, listTickets, openTicket, readTicket, reopenTicket, ticketsOfAsset, updateTicket } from "@/lib/asset-maintenance/maintenance-tickets";
import { createServicePlan, duePlans, plansOfAsset, ticketFromPlan, updateServicePlan } from "@/lib/asset-maintenance/service-plans";
import { technicianChoices } from "@/lib/asset-maintenance/technicians";
import { saveWarranty, voidWarranty, warrantyHistory, warrantyOf } from "@/lib/asset-maintenance/warranties";
import { API_CACHE_CONTROL } from "@/lib/port-shims/contract-routes";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { memberSession } from "@/lib/port-shims/contract-routes";
import { defineModule } from "@/lib/port-shims/contract-routes";

/**
 * BT Wave 1 Lane S (D-778; packages/contracts/src/routes/asset-maintenance.ts): maintenance of the fixed assets (the plan feature
 * `assets.maintenance` the contract gate checks; the owner's switch core checks on a write). HTTP only: each route calls a core
 * service with the member's viewer. Never cached.
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;

async function viewerOf(request: FastifyRequest) {
  const session = await memberSession(request);
  return inventoryViewerOf(session.user);
}

const instant = (value: string | undefined | null): Date => (value ? new Date(value) : new Date());

export default defineModule({
  name: "asset-maintenance",
  contracts: ASSET_MAINTENANCE_CONTRACTS,
  register(app) {
    // Assets.
    registerContractRoute(app, maintenanceAssetsContract, async ({ request, query }) => respond({ assets: await listMaintainedAssets(query, await viewerOf(request)), enabled: await maintenanceOn() }, NO_STORE));
    registerContractRoute(app, maintenanceAssetContract, async ({ request, params }) => {
      const viewer = await viewerOf(request);
      const asset = await readAsset(params.assetId, viewer);
      const [link, tickets, plans, downtimes, availability, warranty] = await Promise.all([
        assetLinkOf(asset.id, viewer),
        ticketsOfAsset(asset.id, viewer),
        plansOfAsset(asset.id, viewer),
        downtimesOfAsset(asset.id, viewer),
        assetAvailability(asset.id, new Date(), viewer),
        warrantyOf(asset.id, viewer),
      ]);
      return respond({ asset, link, tickets, plans, downtimes, available: availability.available, warranty }, NO_STORE);
    });
    registerContractRoute(app, maintenanceLinkContract, async ({ request, params, body }) => respond({ link: await linkAssetResource(params.assetId, body.resourceId, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, maintenanceAvailabilityContract, async ({ request, params, query }) => respond(await assetAvailability(params.assetId, instant(query.at), await viewerOf(request)), NO_STORE));

    // Tickets.
    registerContractRoute(app, maintenanceTicketsFindContract, async ({ request, query }) => respond({ tickets: await listTickets(query, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, maintenanceTicketGetContract, async ({ request, params }) => respond(await readTicket(params.ticketId, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, maintenanceTicketOpenContract, async ({ request, body }) => respond(await openTicket(body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, maintenanceTicketUpdateContract, async ({ request, params, body }) => respond(await updateTicket(params.ticketId, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, maintenanceTicketCloseContract, async ({ request, params, body }) => respond(await closeTicket(params.ticketId, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, maintenanceTicketReopenContract, async ({ request, params, body }) => respond(await reopenTicket(params.ticketId, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, maintenanceTicketCancelContract, async ({ request, params, body }) => respond(await cancelTicket(params.ticketId, body, await viewerOf(request)), NO_STORE));

    // Planned service.
    registerContractRoute(app, maintenancePlansDueContract, async ({ request, query }) => respond({ plans: await duePlans(await viewerOf(request), { soonDays: query.soonDays, locationId: query.locationId ?? null }) }, NO_STORE));
    registerContractRoute(app, maintenancePlanCreateContract, async ({ request, body }) => respond(await createServicePlan(body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, maintenancePlanUpdateContract, async ({ request, params, body }) => respond(await updateServicePlan(params.planId, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, maintenancePlanTicketContract, async ({ request, params, body }) => respond(await ticketFromPlan(params.planId, body, await viewerOf(request)), NO_STORE));

    // Downtime.
    registerContractRoute(app, maintenanceDownContract, async ({ request, query }) => {
      const viewer = await viewerOf(request);
      const [down, upcoming] = await Promise.all([equipmentDown({ locationId: query.locationId ?? null, at: query.at ? new Date(query.at) : null }, viewer), upcomingDowntimes(viewer)]);
      return respond({ down, upcoming }, NO_STORE);
    });
    registerContractRoute(app, maintenanceDowntimeOpenContract, async ({ request, body }) => respond(await openDowntime(body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, maintenanceDowntimeEndContract, async ({ request, params }) => respond(await endDowntime(params.downtimeId, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, maintenanceDowntimeCancelContract, async ({ request, params }) => respond(await cancelDowntime(params.downtimeId, await viewerOf(request)), NO_STORE));

    // BT H3 (D-785): warranty and the technician picker.
    registerContractRoute(app, maintenanceWarrantyGetContract, async ({ request, params }) => {
      const viewer = await viewerOf(request);
      const [warranty, history] = await Promise.all([warrantyOf(params.assetId, viewer), warrantyHistory(params.assetId, viewer)]);
      return respond({ warranty, history }, NO_STORE);
    });
    registerContractRoute(app, maintenanceWarrantySaveContract, async ({ request, params, body }) => respond(await saveWarranty(params.assetId, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, maintenanceWarrantyVoidContract, async ({ request, params }) => respond({ warranty: await voidWarranty(params.assetId, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, maintenanceTechniciansContract, async ({ request, query }) => respond({ technicians: await technicianChoices({ locationId: query.locationId ?? null }, await viewerOf(request)) }, NO_STORE));
  },
});
