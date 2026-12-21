import type { PortRequest as FastifyRequest } from "@/lib/port-shims/contract-routes";
import {
  HOTEL_OPS_CONTRACTS,
  hotelOpsSettingsGetContract,
  hotelOpsSettingsSaveContract,
  housekeepingBoardContract,
  housekeepingStaffContract,
  housekeepingTaskAssignContract,
  housekeepingTaskCancelContract,
  housekeepingTaskCreateContract,
  housekeepingTaskFinishContract,
  housekeepingTaskGetContract,
  housekeepingTaskInspectContract,
  housekeepingTaskNoteContract,
  housekeepingTaskReopenContract,
  housekeepingTasksListContract,
  housekeepingTaskStartContract,
  lostFoundGetContract,
  lostFoundLetGoContract,
  lostFoundListContract,
  lostFoundMoveContract,
  lostFoundRecordContract,
  lostFoundReturnContract,
  outOfOrderBoardContract,
  outOfOrderRetryContract,
  pmsReportContract,
  roomAssetsGetContract,
  roomAssetsLinkContract,
  roomAssetsUnlinkContract,
  // BT H6 (D-790).
  folioReconciliationContract,
  roomChecklistAddContract,
  roomChecklistArchiveContract,
  roomChecklistGetContract,
} from "@/lib/hotel/contracts";
import { registerContractRoute, respond } from "@/lib/port-shims/contract-routes";
import {
  assignTask,
  cancelTask,
  createTask,
  findTasks,
  finishTask,
  housekeepers,
  housekeepingBoard,
  inspectTask,
  noteTask,
  readTask,
  reopenTask,
  startTask,
} from "@/lib/hotel/housekeeping/housekeeping-tasks";
import { readHotelOpsSettings, saveHotelOpsSettings, type HotelOpsActor } from "@/lib/hotel/housekeeping/ops-access";
import { findLostItems, letGoLostItem, moveLostItem, readLostItem, recordFoundItem, returnLostItem } from "@/lib/hotel/lost-found/lost-found";
import { pmsReport } from "@/lib/hotel/reports/pms-reports";
import { folioReconciliation } from "@/lib/hotel/reports/folio-reconciliation";
import { addChecklistItem, archiveChecklistItem, roomTypeChecklist } from "@/lib/hotel/housekeeping/checklists";
import { linkRoomAsset, outOfOrderBoard, retryRoomBlock, roomAssets, unlinkRoomAsset } from "@/lib/hotel/rooms/room-assets";
import { API_CACHE_CONTROL } from "@/lib/port-shims/contract-routes";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { auditContextOf, memberSession } from "@/lib/port-shims/contract-routes";
import { defineModule } from "@/lib/port-shims/contract-routes";

/**
 * BT Wave 2 Lane H3 (D-785; packages/contracts/src/routes/hotel-ops.ts): a hotel's housekeeping board and tasks, lost and found,
 * a room's assets and the out-of-order board, the PMS report and the operations settings, under the type-only feature
 * `hotel.pms` (the contract gate answers 403 MODULE_DISABLED for another type). Each route calls a core service with the
 * member's actor (id, keys, branches and the request's audit context). HTTP only. Never cached.
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;

async function actorOf(request: FastifyRequest): Promise<HotelOpsActor> {
  const session = await memberSession(request);
  return { ...inventoryViewerOf(session.user), audit: auditContextOf(request, session.user) };
}

export default defineModule({
  name: "hotel-ops",
  contracts: HOTEL_OPS_CONTRACTS,
  register(app) {
    // Settings.
    registerContractRoute(app, hotelOpsSettingsGetContract, async ({ request }) => respond(await readHotelOpsSettings(await actorOf(request)), NO_STORE));
    registerContractRoute(app, hotelOpsSettingsSaveContract, async ({ request, body }) => respond(await saveHotelOpsSettings(body, await actorOf(request)), NO_STORE));

    // Housekeeping.
    registerContractRoute(app, housekeepingBoardContract, async ({ request, query }) => respond(await housekeepingBoard(query, await actorOf(request)), NO_STORE));
    registerContractRoute(app, housekeepingStaffContract, async ({ request, query }) => respond({ staff: await housekeepers(query.locationId, await actorOf(request)) }, NO_STORE));
    registerContractRoute(app, housekeepingTasksListContract, async ({ request, query }) => respond(await findTasks(query, await actorOf(request)), NO_STORE));
    registerContractRoute(app, housekeepingTaskGetContract, async ({ request, params }) => respond(await readTask(params.id, await actorOf(request)), NO_STORE));
    registerContractRoute(app, housekeepingTaskCreateContract, async ({ request, body }) => respond(await createTask(body, await actorOf(request)), { status: 201, ...NO_STORE }));
    registerContractRoute(app, housekeepingTaskAssignContract, async ({ request, params, body }) => respond(await assignTask(params.id, body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, housekeepingTaskStartContract, async ({ request, params }) => respond(await startTask(params.id, await actorOf(request)), NO_STORE));
    registerContractRoute(app, housekeepingTaskFinishContract, async ({ request, params, body }) => respond(await finishTask(params.id, body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, housekeepingTaskInspectContract, async ({ request, params, body }) => respond(await inspectTask(params.id, body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, housekeepingTaskReopenContract, async ({ request, params, body }) => respond(await reopenTask(params.id, body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, housekeepingTaskCancelContract, async ({ request, params, body }) => respond(await cancelTask(params.id, body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, housekeepingTaskNoteContract, async ({ request, params, body }) => respond(await noteTask(params.id, body, await actorOf(request)), NO_STORE));

    // Lost and found.
    registerContractRoute(app, lostFoundListContract, async ({ request, query }) =>
      respond(await findLostItems({ ...query, dueToGo: query.dueToGo === "true" }, await actorOf(request)), NO_STORE),
    );
    registerContractRoute(app, lostFoundGetContract, async ({ request, params }) => respond(await readLostItem(params.id, await actorOf(request)), NO_STORE));
    registerContractRoute(app, lostFoundRecordContract, async ({ request, body }) => respond(await recordFoundItem(body, await actorOf(request)), { status: 201, ...NO_STORE }));
    registerContractRoute(app, lostFoundMoveContract, async ({ request, params, body }) => respond(await moveLostItem(params.id, body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, lostFoundReturnContract, async ({ request, params, body }) => respond(await returnLostItem(params.id, body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, lostFoundLetGoContract, async ({ request, params, body }) => respond(await letGoLostItem(params.id, body, await actorOf(request)), NO_STORE));

    // A room's assets and the out-of-order board.
    registerContractRoute(app, roomAssetsGetContract, async ({ request, params }) => respond({ assets: await roomAssets(params.id, await actorOf(request)) }, NO_STORE));
    registerContractRoute(app, roomAssetsLinkContract, async ({ request, params, body }) => respond({ assets: await linkRoomAsset(params.id, body.assetId, await actorOf(request)) }, NO_STORE));
    registerContractRoute(app, roomAssetsUnlinkContract, async ({ request, params }) => respond({ assets: await unlinkRoomAsset(params.id, params.assetId, await actorOf(request)) }, NO_STORE));
    registerContractRoute(app, outOfOrderBoardContract, async ({ request, query }) => respond({ blocks: await outOfOrderBoard(query, await actorOf(request)) }, NO_STORE));
    registerContractRoute(app, outOfOrderRetryContract, async ({ request, params }) => respond(await retryRoomBlock(params.id, await actorOf(request)), NO_STORE));

    // The PMS report.
    registerContractRoute(app, pmsReportContract, async ({ request, query }) => respond(await pmsReport(query, await actorOf(request)), NO_STORE));

    // BT H6 (D-790): room checklists and the folio reconciliation.
    registerContractRoute(app, roomChecklistGetContract, async ({ request, params }) => respond({ checklist: await roomTypeChecklist(params.id, await actorOf(request)) }, NO_STORE));
    registerContractRoute(app, roomChecklistAddContract, async ({ request, params, body }) => respond({ checklist: await addChecklistItem(params.id, body, await actorOf(request)) }, { status: 201, ...NO_STORE }));
    registerContractRoute(app, roomChecklistArchiveContract, async ({ request, params }) => respond({ checklist: await archiveChecklistItem(params.id, await actorOf(request)) }, NO_STORE));
    registerContractRoute(app, folioReconciliationContract, async ({ request, query }) => respond(await folioReconciliation(query, await actorOf(request)), NO_STORE));
  },
});
