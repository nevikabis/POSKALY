import type { PortRequest as FastifyRequest } from "@/lib/restaurant/api/router";
import {
  HARDWARE_CONTRACTS,
  chargeAddContract,
  chargeSummaryContract,
  chargeVoidContract,
  chargesOfDocContract,
  cutCreateContract,
  cutGetContract,
  cutPreviewContract,
  cutReverseContract,
  cutsFindContract,
  maxStockGetContract,
  maxStockSaveContract,
  overstockAlertSeenContract,
  overstockAlertsContract,
  overstockFindContract,
  pieceGetContract,
  pieceScrapContract,
  piecesFindContract,
  piecesRegisterContract,
  projectCostAddContract,
  projectCostVoidContract,
  projectCreateContract,
  projectGetContract,
  projectLinkContract,
  projectOfDocumentContract,
  projectUpdateContract,
  projectsFindContract,
  vehicleAssignContract,
  vehicleCreateContract,
  vehicleOfDeliveryContract,
  vehicleReleaseContract,
  vehicleTripsContract,
  vehicleUpdateContract,
  vehiclesFindContract,
  weighSlipGetContract,
  weighSlipIssueContract,
  weighSlipPrintedContract,
  weighSlipsOfSaleContract,
} from "@/lib/contracts/wave2";
import { registerContractRoute, respond } from "@/lib/restaurant/api/router";
import { cutPiece, listCutJobs, previewCut, readCutJob, reverseCut } from "@/lib/cut-pieces/cut-jobs";
import { findPieces, readPiece, registerPieces, scrapPiece } from "@/lib/cut-pieces/stock-pieces";
import { assignDeliveryVehicle, createVehicle, deliveryVehicleOf, listVehicles, releaseDeliveryVehicle, updateVehicle, vehicleTrips, readVehicle } from "@/lib/delivery-vehicles/delivery-vehicles";
import { API_CACHE_CONTROL } from "@/lib/http-cache-policy";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { listOverstockAlerts, markOverstockAlertSeen, overstockList, readMaxStock, saveMaxStock } from "@/lib/inventory/max-stock";
import { addPlannedCharge, chargeSummaryByDays, invoiceChargesOn, listDocCharges, voidPlannedCharge } from "@/lib/invoice-charges/invoice-charges";
import { addProjectCost, createProject, linkProjectDocument, listProjects, projectOfDocument, projectStatement, updateProject, voidProjectCost } from "@/lib/projects/projects";
import { issueWeighSlip, markWeighSlipPrinted, readWeighSlip, weighedLinesOf } from "@/lib/weigh-slips/weigh-slips";
import { memberSession } from "@/lib/restaurant/api/access";
import { defineModule } from "@/lib/restaurant/api/router";

/**
 * BT Lane H Hardware (D-776; packages/contracts/src/routes/hardware.ts): cut pieces (the type-only feature the contract gate
 * checks), invoice charges, weigh slips, customer projects, delivery vehicles and maximum stock (shared features whose
 * switches core checks on a write). HTTP only: each route calls a core service with the member's viewer. Never cached.
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;

async function viewerOf(request: FastifyRequest) {
  const session = await memberSession(request);
  return inventoryViewerOf(session.user);
}

export default defineModule({
  name: "hardware",
  contracts: HARDWARE_CONTRACTS,
  register(app) {
    // Cut pieces.
    registerContractRoute(app, piecesFindContract, async ({ request, query }) => respond({ pieces: await findPieces(query, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, pieceGetContract, async ({ request, params }) => respond(await readPiece(params.piece, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, piecesRegisterContract, async ({ request, body }) => respond({ pieces: await registerPieces(body, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, pieceScrapContract, async ({ request, params, body }) => respond(await scrapPiece(params.pieceId, body.note ?? null, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, cutPreviewContract, async ({ request, body }) => respond(await previewCut(body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, cutCreateContract, async ({ request, body }) => respond(await cutPiece(body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, cutsFindContract, async ({ request, query }) => respond({ cuts: await listCutJobs(query, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, cutGetContract, async ({ request, params }) => respond(await readCutJob(params.cutId, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, cutReverseContract, async ({ request, params, body }) => respond(await reverseCut(params.cutId, body.reason ?? null, await viewerOf(request)), NO_STORE));

    // Invoice charges.
    registerContractRoute(app, chargesOfDocContract, async ({ request, params }) => respond({ charges: await listDocCharges(params.docKind, params.docId, await viewerOf(request)), enabled: await invoiceChargesOn() }, NO_STORE));
    registerContractRoute(app, chargeAddContract, async ({ request, body }) => respond({ charges: await addPlannedCharge(body, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, chargeVoidContract, async ({ request, params }) => respond({ charges: await voidPlannedCharge(params.chargeId, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, chargeSummaryContract, async ({ request, query }) => respond({ rows: await chargeSummaryByDays(query, await viewerOf(request)) }, NO_STORE));

    // Weigh slips.
    registerContractRoute(app, weighSlipsOfSaleContract, async ({ request, query }) => respond(await weighedLinesOf(query, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, weighSlipGetContract, async ({ request, params }) => respond(await readWeighSlip(params.slipId, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, weighSlipIssueContract, async ({ request, body }) => respond(await issueWeighSlip(body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, weighSlipPrintedContract, async ({ request, params }) => respond(await markWeighSlipPrinted(params.slipId, await viewerOf(request)), NO_STORE));

    // Customer projects.
    registerContractRoute(app, projectsFindContract, async ({ query }) => respond({ projects: await listProjects(query) }, NO_STORE));
    registerContractRoute(app, projectCreateContract, async ({ request, body }) => respond(await createProject(body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, projectGetContract, async ({ params }) => respond(await projectStatement(params.projectId), NO_STORE));
    registerContractRoute(app, projectUpdateContract, async ({ request, params, body }) => respond(await updateProject(params.projectId, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, projectLinkContract, async ({ request, params, body }) => respond(await linkProjectDocument(params.projectId, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, projectCostAddContract, async ({ request, params, body }) => respond(await addProjectCost(params.projectId, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, projectCostVoidContract, async ({ request, params }) => respond(await voidProjectCost(params.projectId, params.costId, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, projectOfDocumentContract, async ({ params }) => respond({ project: await projectOfDocument(params.docKind, params.docId) }, NO_STORE));

    // Delivery vehicles.
    registerContractRoute(app, vehiclesFindContract, async ({ query }) => respond({ vehicles: await listVehicles(query) }, NO_STORE));
    registerContractRoute(app, vehicleCreateContract, async ({ body }) => respond(await createVehicle(body), NO_STORE));
    registerContractRoute(app, vehicleUpdateContract, async ({ params, body }) => respond(await updateVehicle(params.vehicleId, body), NO_STORE));
    registerContractRoute(app, vehicleTripsContract, async ({ params }) => respond({ vehicle: await readVehicle(params.vehicleId), trips: await vehicleTrips(params.vehicleId) }, NO_STORE));
    registerContractRoute(app, vehicleAssignContract, async ({ request, body }) => respond(await assignDeliveryVehicle(body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, vehicleOfDeliveryContract, async ({ params }) => respond({ assignment: await deliveryVehicleOf(params.deliveryId) }, NO_STORE));
    registerContractRoute(app, vehicleReleaseContract, async ({ request, params }) => respond({ assignment: await releaseDeliveryVehicle(params.deliveryId, await viewerOf(request)) }, NO_STORE));

    // Maximum stock.
    registerContractRoute(app, maxStockGetContract, async ({ request, params, query }) => respond({ levels: await readMaxStock(params.productId, await viewerOf(request), query.variantId ?? null) }, NO_STORE));
    registerContractRoute(app, maxStockSaveContract, async ({ request, params, body }) => respond({ levels: await saveMaxStock(params.productId, body, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, overstockFindContract, async ({ request, query }) => respond({ rows: await overstockList(query, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, overstockAlertsContract, async ({ request, query }) => respond({ alerts: await listOverstockAlerts(query, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, overstockAlertSeenContract, async ({ request, params }) => respond({ alerts: await markOverstockAlertSeen(params.alertId, await viewerOf(request)) }, NO_STORE));
  },
});
