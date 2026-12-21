import type { PortRequest as FastifyRequest } from "@/lib/port-shims/contract-routes";
import {
  LAUNDRY_CONTRACTS,
  laundryAddressCreateContract,
  laundryAddressStatusContract,
  laundryAddressUpdateContract,
  laundryBatchCancelContract,
  laundryBatchCreateContract,
  laundryBatchesFindContract,
  laundryBatchFailContract,
  laundryBatchFinishContract,
  laundryBatchGetContract,
  laundryBatchRecoverContract,
  laundryBatchStartContract,
  laundryBatchUpdateContract,
  laundryComplaintCreateContract,
  laundryComplaintGetContract,
  laundryComplaintRejectContract,
  laundryComplaintsFindContract,
  laundryComplaintSettleContract,
  laundryCustomerGetContract,
  laundryCustomerSaveContract,
  laundryDeliveriesFindContract,
  laundryDeliveryCreateContract,
  laundryGarmentByNumberContract,
  laundryGarmentGetContract,
  laundryGarmentsFindContract,
  laundryGarmentsIntakeContract,
  laundryGarmentsMoveContract,
  laundryGarmentUpdateContract,
  laundryGarmentVoidContract,
  laundryJobGarmentsGetContract,
  laundryJobProfileSaveContract,
  laundryMarkAddContract,
  laundryMarkVoidContract,
  laundryPackageCreateContract,
  laundryPackagesFindContract,
  laundryPackageStatusContract,
  laundryPackageUpdateContract,
  laundryQcRecordContract,
  laundryQueueGetContract,
  laundryRouteCreateContract,
  laundryRoutesFindContract,
  laundryRouteStatusContract,
  laundryRouteUpdateContract,
  laundrySettingsGetContract,
  laundrySettingsSaveContract,
  laundryErrandCancelContract,
  laundryErrandCompleteContract,
  laundryErrandCreateContract,
  laundryErrandFailContract,
  laundryErrandGetContract,
  laundryErrandOtpContract,
  laundryErrandOutContract,
  laundryErrandRunsContract,
  laundryErrandsFindContract,
  laundryErrandUpdateContract,
  laundryGarmentLabelsContract,
  laundryGarmentScanContract,
  laundryMachineAssetsContract,
  laundryMachineBreakdownContract,
  laundryMachineCreateContract,
  laundryMachineGetContract,
  laundryMachinesFindContract,
  laundryMachineStatusContract,
  laundryMachineUpdateContract,
  laundryOperationsReportContract,
  laundryRiderCashDrawersContract,
  laundryRiderCashGetContract,
  laundryRiderCashHandInContract,
  laundryRiderCashReportContract,
  laundryRiderCreateContract,
  laundryRunMoveContract,
  laundryRidersFindContract,
  laundryRiderStatusContract,
  laundryRiderUpdateContract,
} from "@/lib/laundry/contracts";
import { registerContractRoute, respond } from "@/lib/port-shims/contract-routes";
import { API_CACHE_CONTROL } from "@/lib/port-shims/contract-routes";
import { cancelBatch, createBatch, failBatch, finishBatch, listBatches, readBatch, recoverBatch, startBatch, updateBatch } from "@/lib/laundry/batches/wash-batches";
import { listComplaints, openComplaint, readComplaint, rejectComplaint, settleComplaint } from "@/lib/laundry/complaints/laundry-complaints";
import { listPackages, packageMembers, readLaundryCustomer, saveAddress, saveLaundryCustomer, savePackage, setAddressStatus, setPackageStatus, type LaundryPackageView } from "@/lib/laundry/customers/laundry-customers";
import { deliverGarments, jobDeliveries } from "@/lib/laundry/garments/garment-handover";
import { addMark, voidMark } from "@/lib/laundry/garments/garment-marks";
import { departmentQueue, garmentHistory, moveGarments, recordQc } from "@/lib/laundry/garments/garment-stages";
import { editGarment, findGarmentByNumber, findGarments, intakeGarments, jobGarments, saveJobProfile, voidGarment } from "@/lib/laundry/garments/garments";
import { listRoutes, readLaundrySettings, saveLaundrySettings, saveRoute, setRouteStatus } from "@/lib/laundry/laundry-settings";
import { cancelErrand, completeErrand, failErrand, listErrands, markErrandOut, readErrand, requestErrand, resendErrandOtp, riderRunList, updateErrand } from "@/lib/laundry/delivery/errands";
import { listRiders, saveRider, setRiderStatus } from "@/lib/laundry/delivery/riders";
import { handInRiderCash, openDrawers, riderCashEntries, riderCashOf, riderCashReport } from "@/lib/laundry/delivery/rider-cash";
import { moveErrandInRun } from "@/lib/laundry/delivery/run-orders";
import { listMachines, machineAssetChoices, readMachine, reportBreakdown, saveMachine, setMachineStatus } from "@/lib/laundry/machines/machines";
import { operationsReport } from "@/lib/laundry/reports/operations-report";
// BT L2 (D-783): also registers the tag registry's `garment` subject when the module loads.
import { printGarmentLabels, scanGarmentCode } from "@/lib/laundry/tags/garment-tags";
import type { TicketView } from "@/lib/asset-maintenance/maintenance-tickets";
import { documentActorOf } from "@/lib/restaurant/api/access";
import type { JobActor } from "@/lib/service-jobs/job-actor";
import { tillActor } from "@/lib/restaurant/api/access";
import { defineModule } from "@/lib/port-shims/contract-routes";
import { wire } from "@/lib/port-shims/contract-routes";

/**
 * BT L Laundry (D-780; packages/contracts/src/routes/laundry.ts): garments on job lines, routes and department queues,
 * stains and damage, QC, partial delivery, packages, a customer's addresses and preferences, complaints
 * (`laundry.garments`); wash batches and their chemicals (`laundry.batches`). The contract gate checks the keys and the
 * type-only feature (403 MODULE_DISABLED for another type); each route calls a core service with the job card's actor (a
 * member at a browser or someone on a paired till, their branches). HTTP only. Never cached.
 *
 * BT L2 (D-783): garment tags (scan, labels), the machine register and breakdowns, riders, pickups and drop-offs, the
 * operations report.
 *
 * BT L3 (D-787): the door code sent (booking, out, the one resend), cash on delivery, a rider's cash and its hand-in at a
 * register, the run list's order.
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;

/** Who acts: the job cards' actor (a member, or a cashier or operator on a paired device), as the jobs module builds it. */
async function actorOf(request: FastifyRequest): Promise<JobActor> {
  const actor = await tillActor(request as never, { posAccess: false });
  return { operator: actor.operator, sessionUserId: actor.sessionUserId, scope: actor.viewer.scope, audit: actor.audit, kind: documentActorOf(actor).kind, channel: actor.device ? "till" : "web" };
}

/** The request's Idempotency-Key, as sent (the contract gate has required it). */
function keyOf(request: FastifyRequest): string {
  const raw = request.headers.get("idempotency-key");
  return String(raw ?? "").trim();
}

const signatureOf = (png: string | null | undefined, signerName: string | null | undefined) => (png ? { png, ...(signerName ? { signerName } : {}), signedAt: new Date().toISOString() } : null);

const ticketOf = (ticket: TicketView) => ({ id: ticket.id, number: ticket.number, status: ticket.status, priority: ticket.priority, title: ticket.title, problem: ticket.problem, openedAt: ticket.openedAt, closedAt: ticket.closedAt });

async function packagesWithMembers(packages: LaundryPackageView[]) {
  const members = await packageMembers();
  return packages.map((pack) => ({ ...pack, members: members[pack.id] ?? 0 }));
}

export default defineModule({
  name: "laundry",
  contracts: LAUNDRY_CONTRACTS,
  register(app) {
    // Settings and routes.
    registerContractRoute(app, laundrySettingsGetContract, async () => respond(await readLaundrySettings(), NO_STORE));
    registerContractRoute(app, laundrySettingsSaveContract, async ({ request, body }) => respond(await saveLaundrySettings(body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, laundryRoutesFindContract, async ({ query }) => respond({ routes: await listRoutes({ includeArchived: query.includeArchived === "1" }) }, NO_STORE));
    registerContractRoute(app, laundryRouteCreateContract, async ({ request, body }) => respond(await saveRoute(null, body, await actorOf(request)), { status: 201, ...NO_STORE }));
    registerContractRoute(app, laundryRouteUpdateContract, async ({ request, params, body }) => respond(await saveRoute(params.id, body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, laundryRouteStatusContract, async ({ request, params, body }) => respond(await setRouteStatus(params.id, body.status, await actorOf(request)), NO_STORE));

    // A job's garments, its laundry details and deliveries.
    registerContractRoute(app, laundryJobGarmentsGetContract, async ({ request, params }) => respond(wire(await jobGarments(params.jobId, await actorOf(request))), NO_STORE));
    registerContractRoute(app, laundryGarmentsIntakeContract, async ({ request, params, body }) =>
      respond(wire(await intakeGarments(params.jobId, { garments: body.garments, requestKey: keyOf(request) }, await actorOf(request))), { status: 201, ...NO_STORE }),
    );
    registerContractRoute(app, laundryJobProfileSaveContract, async ({ request, params, body }) => respond(await saveJobProfile(params.jobId, body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, laundryDeliveryCreateContract, async ({ request, params, body }) => {
      const result = await deliverGarments(
        params.jobId,
        { garmentIds: body.garmentIds, receiverName: body.receiverName ?? null, signature: signatureOf(body.signaturePng, body.receiverName), note: body.note ?? null, requestKey: keyOf(request) },
        await actorOf(request),
      );
      return respond(wire(result), { status: 201, ...NO_STORE });
    });
    registerContractRoute(app, laundryDeliveriesFindContract, async ({ request, params }) => respond(wire({ deliveries: await jobDeliveries(params.jobId, await actorOf(request)) }), NO_STORE));

    // Garments.
    registerContractRoute(app, laundryGarmentsFindContract, async ({ request, query }) => respond(wire({ garments: await findGarments(query, await actorOf(request)) }), NO_STORE));
    registerContractRoute(app, laundryGarmentByNumberContract, async ({ request, params }) => respond(wire(await findGarmentByNumber(params.number, await actorOf(request))), NO_STORE));
    registerContractRoute(app, laundryGarmentGetContract, async ({ request, params }) => respond(wire(await garmentHistory(params.id, await actorOf(request))), NO_STORE));
    registerContractRoute(app, laundryGarmentUpdateContract, async ({ request, params, body }) => respond(wire(await editGarment(params.id, body, await actorOf(request))), NO_STORE));
    registerContractRoute(app, laundryGarmentVoidContract, async ({ request, params, body }) => respond(wire(await voidGarment(params.id, body.reason, await actorOf(request))), NO_STORE));
    registerContractRoute(app, laundryMarkAddContract, async ({ request, params, body }) => respond(wire({ marks: await addMark(params.id, body, await actorOf(request)) }), NO_STORE));
    registerContractRoute(app, laundryMarkVoidContract, async ({ request, params }) => respond(wire({ marks: await voidMark(params.id, params.markId, await actorOf(request)) }), NO_STORE));
    registerContractRoute(app, laundryGarmentsMoveContract, async ({ request, body }) => respond(wire({ garments: await moveGarments(body, await actorOf(request)) }), NO_STORE));
    registerContractRoute(app, laundryQcRecordContract, async ({ request, params, body }) => respond(wire(await recordQc(params.id, body, await actorOf(request))), NO_STORE));
    registerContractRoute(app, laundryQueueGetContract, async ({ request, params, query }) => respond(wire(await departmentQueue({ department: params.department, locationId: query.locationId ?? null }, await actorOf(request))), NO_STORE));

    // Packages, a customer's preferences and addresses.
    registerContractRoute(app, laundryPackagesFindContract, async ({ query }) => respond({ packages: await packagesWithMembers(await listPackages(query)) }, NO_STORE));
    registerContractRoute(app, laundryPackageCreateContract, async ({ request, body }) => respond((await packagesWithMembers([await savePackage(null, body, await actorOf(request))]))[0]!, { status: 201, ...NO_STORE }));
    registerContractRoute(app, laundryPackageUpdateContract, async ({ request, params, body }) => respond((await packagesWithMembers([await savePackage(params.id, body, await actorOf(request))]))[0]!, NO_STORE));
    registerContractRoute(app, laundryPackageStatusContract, async ({ request, params, body }) => respond((await packagesWithMembers([await setPackageStatus(params.id, body.status, await actorOf(request))]))[0]!, NO_STORE));
    registerContractRoute(app, laundryCustomerGetContract, async ({ params }) => respond(await readLaundryCustomer(params.customerId), NO_STORE));
    registerContractRoute(app, laundryCustomerSaveContract, async ({ request, params, body }) => respond(await saveLaundryCustomer(params.customerId, body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, laundryAddressCreateContract, async ({ request, params, body }) => respond(await saveAddress(params.customerId, null, body, await actorOf(request)), { status: 201, ...NO_STORE }));
    registerContractRoute(app, laundryAddressUpdateContract, async ({ request, params, body }) => respond(await saveAddress(params.customerId, params.id, body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, laundryAddressStatusContract, async ({ request, params, body }) => respond(await setAddressStatus(params.customerId, params.id, body.status, await actorOf(request)), NO_STORE));

    // Complaints.
    registerContractRoute(app, laundryComplaintsFindContract, async ({ request, query }) => respond(wire({ complaints: await listComplaints(query, await actorOf(request)) }), NO_STORE));
    registerContractRoute(app, laundryComplaintCreateContract, async ({ request, body }) => respond(wire(await openComplaint({ ...body, requestKey: keyOf(request) }, await actorOf(request))), { status: 201, ...NO_STORE }));
    registerContractRoute(app, laundryComplaintGetContract, async ({ request, params }) => respond(wire(await readComplaint(params.id, await actorOf(request))), NO_STORE));
    registerContractRoute(app, laundryComplaintSettleContract, async ({ request, params, body }) => respond(wire(await settleComplaint(params.id, body, await actorOf(request))), NO_STORE));
    registerContractRoute(app, laundryComplaintRejectContract, async ({ request, params, body }) => respond(wire(await rejectComplaint(params.id, body.reason, await actorOf(request))), NO_STORE));

    // Wash batches (`laundry.batches`).
    registerContractRoute(app, laundryBatchesFindContract, async ({ request, query }) => respond(wire({ batches: await listBatches(query, await actorOf(request)) }), NO_STORE));
    registerContractRoute(app, laundryBatchCreateContract, async ({ request, body }) => respond(wire(await createBatch({ ...body, requestKey: keyOf(request) }, await actorOf(request))), { status: 201, ...NO_STORE }));
    registerContractRoute(app, laundryBatchGetContract, async ({ request, params }) => respond(wire(await readBatch(params.id, await actorOf(request))), NO_STORE));
    registerContractRoute(app, laundryBatchUpdateContract, async ({ request, params, body }) => respond(wire(await updateBatch(params.id, body, await actorOf(request))), NO_STORE));
    registerContractRoute(app, laundryBatchStartContract, async ({ request, params, body }) => respond(wire(await startBatch(params.id, body, await actorOf(request))), NO_STORE));
    registerContractRoute(app, laundryBatchFinishContract, async ({ request, params }) => respond(wire(await finishBatch(params.id, await actorOf(request))), NO_STORE));
    registerContractRoute(app, laundryBatchFailContract, async ({ request, params, body }) => respond(wire(await failBatch(params.id, body.reason, await actorOf(request))), NO_STORE));
    registerContractRoute(app, laundryBatchRecoverContract, async ({ request, params, body }) => respond(wire(await recoverBatch(params.id, { ...body, requestKey: keyOf(request) }, await actorOf(request))), { status: 201, ...NO_STORE }));
    registerContractRoute(app, laundryBatchCancelContract, async ({ request, params }) => respond(wire(await cancelBatch(params.id, await actorOf(request))), NO_STORE));

    // BT L2 (D-783): garment tags.
    registerContractRoute(app, laundryGarmentScanContract, async ({ request, query }) => {
      const actor = await actorOf(request);
      const scan = await scanGarmentCode(query.code, { locationId: query.locationId ?? null }, actor);
      const { garment } = await garmentHistory(scan.garmentId, actor);
      return respond(wire({ scan, garment }), NO_STORE);
    });
    registerContractRoute(app, laundryGarmentLabelsContract, async ({ request, body }) => respond(wire(await printGarmentLabels(body, await actorOf(request))), NO_STORE));

    // BT L2 (D-783): the machine register (`laundry.batches`).
    registerContractRoute(app, laundryMachinesFindContract, async ({ request, query }) =>
      respond(wire({ machines: await listMachines({ locationId: query.locationId ?? null, machineType: query.machineType ?? null, includeArchived: query.includeArchived === "1" }, await actorOf(request)) }), NO_STORE),
    );
    registerContractRoute(app, laundryMachineAssetsContract, async ({ request }) => respond(wire({ assets: await machineAssetChoices(await actorOf(request)) }), NO_STORE));
    registerContractRoute(app, laundryMachineGetContract, async ({ request, params }) => {
      const machine = await readMachine(params.id, await actorOf(request));
      return respond(wire({ ...machine, tickets: machine.tickets.map(ticketOf) }), NO_STORE);
    });
    registerContractRoute(app, laundryMachineCreateContract, async ({ request, body }) => respond(wire(await saveMachine(null, body, await actorOf(request))), { status: 201, ...NO_STORE }));
    registerContractRoute(app, laundryMachineUpdateContract, async ({ request, params, body }) => respond(wire(await saveMachine(params.id, body, await actorOf(request))), NO_STORE));
    registerContractRoute(app, laundryMachineStatusContract, async ({ request, params, body }) => respond(wire(await setMachineStatus(params.id, body.status, await actorOf(request))), NO_STORE));
    registerContractRoute(app, laundryMachineBreakdownContract, async ({ request, params, body }) => {
      const result = await reportBreakdown(params.id, { problem: body.problem, priority: body.priority, technicianName: body.technicianName ?? null, requestKey: keyOf(request) }, await actorOf(request));
      return respond(wire({ machine: result.machine, ticket: ticketOf(result.ticket) }), { status: 201, ...NO_STORE });
    });

    // BT L2 (D-783): riders, pickups and drop-offs.
    registerContractRoute(app, laundryRidersFindContract, async ({ request, query }) => respond(wire({ riders: await listRiders({ locationId: query.locationId ?? null, includeArchived: query.includeArchived === "1" }, await actorOf(request)) }), NO_STORE));
    registerContractRoute(app, laundryRiderCreateContract, async ({ request, body }) => respond(wire(await saveRider(null, body, await actorOf(request))), { status: 201, ...NO_STORE }));
    registerContractRoute(app, laundryRiderUpdateContract, async ({ request, params, body }) => respond(wire(await saveRider(params.id, body, await actorOf(request))), NO_STORE));
    registerContractRoute(app, laundryRiderStatusContract, async ({ request, params, body }) => respond(wire(await setRiderStatus(params.id, body.status, await actorOf(request))), NO_STORE));
    registerContractRoute(app, laundryErrandsFindContract, async ({ request, query }) =>
      respond(wire({ errands: await listErrands({ ...query, open: query.open === "1" }, await actorOf(request)) }), NO_STORE),
    );
    registerContractRoute(app, laundryErrandCreateContract, async ({ request, body }) => respond(wire(await requestErrand({ ...body, requestKey: keyOf(request) }, await actorOf(request))), { status: 201, ...NO_STORE }));
    registerContractRoute(app, laundryErrandRunsContract, async ({ request, query }) => respond(wire(await riderRunList({ riderId: query.riderId ?? null, day: query.day ?? null }, await actorOf(request))), NO_STORE));
    registerContractRoute(app, laundryErrandGetContract, async ({ request, params }) => respond(wire(await readErrand(params.id, await actorOf(request))), NO_STORE));
    registerContractRoute(app, laundryErrandUpdateContract, async ({ request, params, body }) => respond(wire(await updateErrand(params.id, body, await actorOf(request))), NO_STORE));
    registerContractRoute(app, laundryErrandOutContract, async ({ request, params }) => respond(wire(await markErrandOut(params.id, await actorOf(request))), NO_STORE));
    registerContractRoute(app, laundryErrandCompleteContract, async ({ request, params, body }) =>
      respond(
        wire(
          await completeErrand(
            params.id,
            { otp: body.otp ?? null, signature: signatureOf(body.signaturePng, body.receiverName), receiverName: body.receiverName ?? null, garmentCount: body.garmentCount ?? null, note: body.note ?? null, collectCash: body.collectCash ?? null },
            await actorOf(request),
          ),
        ),
        NO_STORE,
      ),
    );
    registerContractRoute(app, laundryErrandFailContract, async ({ request, params, body }) => respond(wire(await failErrand(params.id, { reason: body.reason, note: body.note ?? null }, await actorOf(request))), NO_STORE));
    registerContractRoute(app, laundryErrandCancelContract, async ({ request, params, body }) => respond(wire(await cancelErrand(params.id, body.reason, await actorOf(request))), NO_STORE));
    registerContractRoute(app, laundryErrandOtpContract, async ({ request, params }) => respond(wire(await resendErrandOtp(params.id, await actorOf(request))), NO_STORE));

    // BT L3 (D-787): the run list's order, a rider's cash and its hand-in at a register.
    registerContractRoute(app, laundryRunMoveContract, async ({ request, body }) => respond(wire(await moveErrandInRun({ riderId: body.riderId ?? null, day: body.day ?? null, errandId: body.errandId, direction: body.direction }, await actorOf(request))), NO_STORE));
    registerContractRoute(app, laundryRiderCashReportContract, async ({ request, query }) => respond(wire(await riderCashReport({ locationId: query.locationId ?? null, includeEmpty: query.includeEmpty === "1" }, await actorOf(request))), NO_STORE));
    registerContractRoute(app, laundryRiderCashDrawersContract, async ({ request }) => respond(wire({ drawers: await openDrawers(await actorOf(request)) }), NO_STORE));
    registerContractRoute(app, laundryRiderCashGetContract, async ({ request, params, query }) => {
      const actor = await actorOf(request);
      return respond(wire({ rider: await riderCashOf(params.id, actor), entries: await riderCashEntries(params.id, actor, query.limit ?? 100) }), NO_STORE);
    });
    registerContractRoute(app, laundryRiderCashHandInContract, async ({ request, params, body }) =>
      respond(wire(await handInRiderCash({ riderId: params.id, registerSessionId: body.registerSessionId, amount: body.amount, note: body.note ?? null, requestKey: keyOf(request) }, await actorOf(request))), { status: 201, ...NO_STORE }),
    );

    // BT L2 (D-783): the operations report.
    registerContractRoute(app, laundryOperationsReportContract, async ({ request, query }) =>
      respond(wire(await operationsReport({ fromDay: query.fromDay ?? null, toDay: query.toDay ?? null, locationId: query.locationId ?? null }, await actorOf(request))), NO_STORE),
    );
  },
});
