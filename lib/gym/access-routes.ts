import type { PortRequest as FastifyRequest } from "@/lib/port-shims/contract-routes";
import {
  GYM_ACCESS_CONTRACTS,
  gymAccessAbsentContract,
  gymAccessAttendanceContract,
  gymAccessCheckContract,
  gymAccessCheckInContract,
  gymAccessCheckOutContract,
  gymAccessClassFillContract,
  gymAccessCredentialAddContract,
  gymAccessCredentialRemoveContract,
  gymAccessCredentialsContract,
  gymAccessEntriesContract,
  gymAccessEquipmentContract,
  gymAccessEquipmentGetContract,
  gymAccessEquipmentReportContract,
  gymAccessEquipmentReportsContract,
  gymAccessEventsReportContract,
  gymAccessMembersReportContract,
  gymAccessFacilitiesContract,
  gymAccessFacilitiesReportContract,
  gymAccessFacilityCreateContract,
  gymAccessFacilityEquipmentContract,
  gymAccessFacilityGetContract,
  gymAccessFacilityRemoveContract,
  gymAccessFacilityUpdateContract,
  gymAccessMemberPhotoContract,
  gymAccessGuestPassQrContract,
  gymAccessGuestsReportContract,
  gymAccessInsideContract,
  gymAccessLockerAssignContract,
  gymAccessLockerAssignmentsContract,
  gymAccessLockerReleaseContract,
  gymAccessLockerRemoveContract,
  gymAccessLockersContract,
  gymAccessLockersCreateContract,
  gymAccessLockerUpdateContract,
  gymAccessOverrideContract,
  gymAccessPeakHoursContract,
  gymAccessPlanGetContract,
  gymAccessPlansContract,
  gymAccessPlanSaveContract,
  gymAccessSettingsGetContract,
  gymAccessSettingsSaveContract,
  gymAccessVisitCheckOutContract,
  gymAccessVisitsOfContract,
  gymCardIssueContract,
  gymCardPrintContract,
  gymCardReplaceContract,
  gymCardsOfContract,
} from "@/lib/gym/access-contracts";
import { registerContractRoute, respond } from "@/lib/port-shims/contract-routes";
import { listPlanAccess, readAccessSettings, readPlanAccess, saveAccessSettings, savePlanAccess } from "@/lib/gym/access/access-settings";
import { addCredential, credentialsOf, removeCredential } from "@/lib/gym/access/credentials";
import { checkOutVisit, deskCheck, listEntries, overrideEntry, previewAccess, visitsOf, whoIsIn } from "@/lib/gym/access/gate";
import { gymEquipment, gymEquipmentItem, listFacilities, readFacility, removeFacility, reportEquipmentProblem, saveFacility, setFacilityEquipment } from "@/lib/gym/facilities/facilities";
import { assignLocker, createLockers, listLockerAssignments, listLockers, releaseLocker, removeLocker, updateLocker } from "@/lib/gym/facilities/lockers";
import { setMemberPhoto } from "@/lib/gym/members/member-photos";
import { guestPassQr, issueMemberCard, memberCardsOf, printMemberCards, replaceMemberCard } from "@/lib/gym/members/member-cards";
import { absentReport, attendanceReport, classFillReport, equipmentReport, eventsReport, facilitiesReport, guestsReport, membersReport, peakHoursReport } from "@/lib/gym/reports/gym-reports";
import { API_CACHE_CONTROL } from "@/lib/port-shims/contract-routes";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { memberSession } from "@/lib/port-shims/contract-routes";
import { defineModule } from "@/lib/port-shims/contract-routes";

/**
 * BT Wave 2 G2 Gym & Club (D-782; packages/contracts/src/routes/gym-access.ts): the gate and attendance, facilities,
 * lockers, the gym's equipment and reports (`gym.access`), the member card (`gym.members`), and a paired gate device's own
 * routes. HTTP only: the gym's services are core's (packages/core/src/gym/access, facilities, reports, members/member-cards),
 * the device and its pairing the platform's. The contract gate checks the type-only feature (403 MODULE_DISABLED for
 * another type) and a gym key; a gate device's token reaches `/gym/gate/*` alone, its branch read from the device row.
 * Never cached.
 *
 * BT port wave 6: Posify pairs no devices, so the gate devices (the gates list, a gate made, renewed, read or set, and a
 * paired reader's own pair, config, scan and offline routes) are left out: members check in at the desk.
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;
const CREATED = { status: 201, ...NO_STORE } as const;

async function viewerOf(request: FastifyRequest) {
  const session = await memberSession(request);
  return inventoryViewerOf(session.user);
}

export default defineModule({
  name: "gym-access",
  contracts: GYM_ACCESS_CONTRACTS,
  register(app) {
    // The desk.
    registerContractRoute(app, gymAccessCheckContract, async ({ request, body }) => respond(await previewAccess(body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymAccessCheckInContract, async ({ request, body }) => respond(await deskCheck("in", body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymAccessCheckOutContract, async ({ request, body }) => respond(await deskCheck("out", body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymAccessOverrideContract, async ({ request, body }) => respond(await overrideEntry(body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymAccessVisitCheckOutContract, async ({ request, params }) => respond(await checkOutVisit(params.id, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymAccessEntriesContract, async ({ request, query }) => respond(await listEntries(query, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymAccessInsideContract, async ({ request, query }) => respond(await whoIsIn(query, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymAccessVisitsOfContract, async ({ request, params }) => respond({ visits: await visitsOf(params.customerId, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, gymAccessGuestPassQrContract, async ({ request, params }) => {
      await viewerOf(request);
      return respond({ code: guestPassQr(params.id) }, NO_STORE);
    });

    // Settings, a plan's access, readers' ids.
    registerContractRoute(app, gymAccessSettingsGetContract, async ({ request }) => respond(await readAccessSettings(await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymAccessSettingsSaveContract, async ({ request, body }) => respond(await saveAccessSettings(body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymAccessPlansContract, async ({ request }) => respond({ plans: await listPlanAccess(await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, gymAccessPlanGetContract, async ({ request, params }) => respond(await readPlanAccess(params.planId, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymAccessPlanSaveContract, async ({ request, params, body }) => respond(await savePlanAccess(params.planId, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymAccessCredentialsContract, async ({ request, params }) => respond({ credentials: await credentialsOf(params.customerId, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, gymAccessCredentialAddContract, async ({ request, params, body }) => respond(await addCredential(params.customerId, body, await viewerOf(request)), CREATED));
    registerContractRoute(app, gymAccessCredentialRemoveContract, async ({ request, params }) => respond(await removeCredential(params.id, await viewerOf(request)), NO_STORE));

    registerContractRoute(app, gymAccessMemberPhotoContract, async ({ request, params, body }) => respond(await setMemberPhoto(params.customerId, body, await viewerOf(request)), NO_STORE));

    // Facilities and the equipment page.
    registerContractRoute(app, gymAccessFacilitiesContract, async ({ request, query }) => respond({ facilities: await listFacilities(query, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, gymAccessFacilityCreateContract, async ({ request, body }) => respond(await saveFacility(null, body, await viewerOf(request)), CREATED));
    registerContractRoute(app, gymAccessFacilityGetContract, async ({ request, params }) => respond(await readFacility(params.id, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymAccessFacilityUpdateContract, async ({ request, params, body }) => respond(await saveFacility(params.id, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymAccessFacilityRemoveContract, async ({ request, params }) => respond(await removeFacility(params.id, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymAccessFacilityEquipmentContract, async ({ request, params, body }) => respond(await setFacilityEquipment(params.id, body.assetIds, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymAccessEquipmentContract, async ({ request, query }) => respond({ equipment: await gymEquipment(query, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, gymAccessEquipmentGetContract, async ({ request, params }) => respond(await gymEquipmentItem(params.assetId, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymAccessEquipmentReportContract, async ({ request, params, body }) => respond(await reportEquipmentProblem(params.assetId, body, await viewerOf(request)), CREATED));

    // Lockers.
    registerContractRoute(app, gymAccessLockersContract, async ({ request, query }) => respond({ lockers: await listLockers(query, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, gymAccessLockersCreateContract, async ({ request, body }) => respond({ lockers: await createLockers(body, await viewerOf(request)) }, CREATED));
    registerContractRoute(app, gymAccessLockerUpdateContract, async ({ request, params, body }) => respond(await updateLocker(params.id, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymAccessLockerRemoveContract, async ({ request, params }) => respond(await removeLocker(params.id, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymAccessLockerAssignContract, async ({ request, params, body }) => respond(await assignLocker(params.id, body, await viewerOf(request)), CREATED));
    registerContractRoute(app, gymAccessLockerReleaseContract, async ({ request, params, body }) => respond(await releaseLocker(params.id, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymAccessLockerAssignmentsContract, async ({ request, query }) => respond({ assignments: await listLockerAssignments(query, await viewerOf(request)) }, NO_STORE));

    // Reports.
    registerContractRoute(app, gymAccessAttendanceContract, async ({ request, query }) => respond(await attendanceReport(query, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymAccessPeakHoursContract, async ({ request, query }) => respond(await peakHoursReport(query, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymAccessAbsentContract, async ({ request, query }) => respond(await absentReport(query, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymAccessClassFillContract, async ({ request, query }) => respond(await classFillReport(query, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymAccessFacilitiesReportContract, async ({ request, query }) => respond(await facilitiesReport(query, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymAccessEquipmentReportsContract, async ({ request, query }) => respond(await equipmentReport(query, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymAccessGuestsReportContract, async ({ request, query }) => respond(await guestsReport(query, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymAccessEventsReportContract, async ({ request, query }) => respond(await eventsReport(query, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymAccessMembersReportContract, async ({ request, query }) => respond(await membersReport(query, await viewerOf(request)), NO_STORE));

    // The member card.
    registerContractRoute(app, gymCardsOfContract, async ({ request, params }) => respond({ cards: await memberCardsOf(params.customerId, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, gymCardIssueContract, async ({ request, params, body }) => respond(await issueMemberCard(params.customerId, body, await viewerOf(request)), CREATED));
    registerContractRoute(app, gymCardReplaceContract, async ({ request, params, body }) => respond(await replaceMemberCard(params.tagId, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gymCardPrintContract, async ({ request, body }) => respond(await printMemberCards(body, await viewerOf(request)), NO_STORE));

  },
});
