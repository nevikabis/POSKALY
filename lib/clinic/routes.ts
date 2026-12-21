import type { PortRequest as FastifyRequest } from "@/lib/port-shims/contract-routes";
import {
  CLINIC_CONTRACTS,
  clinicLabItemCancelContract,
  clinicLabItemCollectContract,
  clinicLabItemReportContract,
  clinicLabItemResultContract,
  clinicLabOrderCartContract,
  clinicLabPatientCartContract,
  clinicLabTestsContract,
  clinicLabOrderReleaseContract,
  clinicLabOrdersCreateContract,
  clinicLabOrdersGetContract,
  clinicLabOrdersListContract,
  clinicPatientCardContract,
  clinicPatientTimelineContract,
  clinicSettlementCloseContract,
  clinicSettlementPayContract,
  clinicSettlementsMonthContract,
  clinicSettlementStatementContract,
  clinicSettlementVoidContract,
  clinicVisitAmendContract,
  clinicVisitNoteContract,
  clinicVisitOfAppointmentContract,
  clinicVisitPrescriptionSheetContract,
  clinicVisitRevisionsContract,
  clinicVisitSignContract,
  clinicVisitsGetContract,
  clinicVisitsListContract,
  clinicVisitsOpenContract,
  clinicVisitVitalsContract,
  clinicVisitVoidContract,
} from "@/lib/clinic/contracts";
import { registerContractRoute, respond } from "@/lib/port-shims/contract-routes";
import { scopeOf } from "@/lib/access/scope";
import type { ClinicActor } from "@/lib/clinic/clinic-access";
import { closeDoctorMonth, doctorSettlementsOfMonth, doctorStatement, payDoctorSettlement, voidDoctorSettlement } from "@/lib/clinic/doctor-settlements";
import { amendEncounter, encounterOfAppointment, encounterRevisions, getEncounter, openEncounter, saveNote, saveVitals, signEncounter, voidEncounter } from "@/lib/clinic/encounters";
import { cancelLabItem, collectLabItem, createLabOrder, getLabOrder, labCart, labCartOfPatient, labReportFileId, labTestChoices, listLabOrders, releaseLabItems, resultLabItem } from "@/lib/clinic/lab-orders";
import { patientCard, prescriptionSheet } from "@/lib/clinic/patient-card";
import { openVisits, patientTimeline } from "@/lib/clinic/patient-timeline";
import { API_CACHE_CONTROL } from "@/lib/port-shims/contract-routes";
import { NotFoundError } from "@/lib/api/errors";
import { auditContextOf, memberSession } from "@/lib/port-shims/contract-routes";
import { defineModule } from "@/lib/port-shims/contract-routes";
import { wire } from "@/lib/port-shims/contract-routes";

/**
 * BT T3 Clinic (D-756; packages/contracts/src/routes/clinic.ts): a clinic's visit records, lab and doctors' settlement. HTTP
 * only: the rules are core's (packages/core/src/clinic). Never cached: clinical data.
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;

async function actorOf(request: FastifyRequest): Promise<ClinicActor> {
  const { user } = await memberSession(request);
  return {
    userId: user.id,
    name: user.name?.trim() || user.email || "",
    permissions: user.permissions,
    scope: scopeOf({ isOwner: user.isOwner === true, locationIds: user.locationIds ?? [], registerIds: user.registerIds ?? [] }),
    audit: auditContextOf(request, user),
    kind: "member",
  };
}

export default defineModule({
  name: "clinic",
  contracts: CLINIC_CONTRACTS,
  register(app) {
    // ── Visits ──
    registerContractRoute(app, clinicVisitsOpenContract, async ({ request, body }) => {
      const { encounter, created } = await openEncounter(await actorOf(request), body);
      return respond(wire(encounter), { status: created ? 201 : 200, ...NO_STORE });
    });
    registerContractRoute(app, clinicVisitsListContract, async ({ request, query }) => respond(wire({ items: await openVisits(await actorOf(request), { locationId: query.locationId ?? null, doctorEmployeeId: query.doctorEmployeeId ?? null }) }), NO_STORE));
    registerContractRoute(app, clinicVisitsGetContract, async ({ request, params }) => respond(wire(await getEncounter(await actorOf(request), params.id)), NO_STORE));
    registerContractRoute(app, clinicVisitOfAppointmentContract, async ({ request, params }) => respond(wire({ visit: await encounterOfAppointment(await actorOf(request), params.id) }), NO_STORE));
    registerContractRoute(app, clinicVisitVitalsContract, async ({ request, params, body }) => respond(wire(await saveVitals(await actorOf(request), params.id, body)), NO_STORE));
    registerContractRoute(app, clinicVisitNoteContract, async ({ request, params, body }) =>
      respond(wire(await saveNote(await actorOf(request), params.id, { ...body, prescription: body.prescription?.map((line) => ({ medicine: line.medicine, productId: line.productId ?? null, dose: line.dose ?? null, frequency: line.frequency ?? null, durationDays: line.durationDays ?? null, instructions: line.instructions ?? null })) })), NO_STORE),
    );
    registerContractRoute(app, clinicVisitSignContract, async ({ request, params, body }) => respond(wire(await signEncounter(await actorOf(request), params.id, body)), NO_STORE));
    registerContractRoute(app, clinicVisitAmendContract, async ({ request, params, body }) =>
      respond(
        wire(
          await amendEncounter(await actorOf(request), params.id, {
            version: body.version,
            reason: body.reason,
            ...(body.vitals ? { vitals: body.vitals } : {}),
            ...(body.note ? { note: { ...body.note, prescription: body.note.prescription?.map((line) => ({ medicine: line.medicine, productId: line.productId ?? null, dose: line.dose ?? null, frequency: line.frequency ?? null, durationDays: line.durationDays ?? null, instructions: line.instructions ?? null })) } } : {}),
          }),
        ),
        NO_STORE,
      ),
    );
    registerContractRoute(app, clinicVisitVoidContract, async ({ request, params, body }) => respond(wire(await voidEncounter(await actorOf(request), params.id, body)), NO_STORE));
    registerContractRoute(app, clinicVisitRevisionsContract, async ({ request, params }) => respond(wire({ items: await encounterRevisions(await actorOf(request), params.id) }), NO_STORE));
    registerContractRoute(app, clinicPatientTimelineContract, async ({ request, params }) => respond(wire(await patientTimeline(await actorOf(request), params.id)), NO_STORE));
    // CLN-C (D-943): the patient's card (allergies, conditions, age, sex) and the printed prescription's header.
    registerContractRoute(app, clinicPatientCardContract, async ({ request, params }) => respond(wire(await patientCard(await actorOf(request), params.id)), NO_STORE));
    registerContractRoute(app, clinicVisitPrescriptionSheetContract, async ({ request, params }) => respond(wire(await prescriptionSheet(await actorOf(request), params.id)), NO_STORE));

    // ── Lab ──
    registerContractRoute(app, clinicLabOrdersListContract, async ({ request, query }) =>
      respond(wire({ items: await listLabOrders(await actorOf(request), { state: query.state ?? "all", customerId: query.customerId ?? null, encounterId: query.encounterId ?? null, locationId: query.locationId ?? null }) }), NO_STORE),
    );
    registerContractRoute(app, clinicLabOrdersCreateContract, async ({ request, body }) => respond(wire(await createLabOrder(await actorOf(request), body)), { status: 201, ...NO_STORE }));
    registerContractRoute(app, clinicLabOrdersGetContract, async ({ request, params }) => respond(wire(await getLabOrder(await actorOf(request), params.id)), NO_STORE));
    registerContractRoute(app, clinicLabOrderCartContract, async ({ request, params }) => respond(wire(await labCart(await actorOf(request), params.id)), NO_STORE));
    // CLN-B (D-942): one bill per patient, and the tests to order (the lab's first).
    registerContractRoute(app, clinicLabPatientCartContract, async ({ request, query }) =>
      respond(wire(await labCartOfPatient(await actorOf(request), { customerId: query.customerId, locationId: query.locationId ?? null, encounterId: query.encounterId ?? null })), NO_STORE),
    );
    registerContractRoute(app, clinicLabTestsContract, async ({ request }) => respond(wire({ items: await labTestChoices(await actorOf(request)) }), NO_STORE));
    registerContractRoute(app, clinicLabOrderReleaseContract, async ({ request, params, body }) => respond(wire(await releaseLabItems(await actorOf(request), params.id, body.itemIds ? { itemIds: body.itemIds } : {})), NO_STORE));
    registerContractRoute(app, clinicLabItemCollectContract, async ({ request, params }) => respond(wire(await collectLabItem(await actorOf(request), params.id)), NO_STORE));
    registerContractRoute(app, clinicLabItemResultContract, async ({ request, params, body }) => respond(wire(await resultLabItem(await actorOf(request), params.id, body)), NO_STORE));
    registerContractRoute(app, clinicLabItemCancelContract, async ({ request, params }) => respond(wire(await cancelLabItem(await actorOf(request), params.id)), NO_STORE));
    registerContractRoute(app, clinicLabItemReportContract, async ({ request, params }) => {
      const actor = await actorOf(request);
      await labReportFileId(actor, params.id);
      // BT port: Posify keeps no uploaded report files (lib/port-shims/uploads.ts): results are text.
      throw new NotFoundError("Report");
    });

    // ── Doctors' settlement ──
    registerContractRoute(app, clinicSettlementsMonthContract, async ({ request, query }) => respond(wire({ items: await doctorSettlementsOfMonth(await actorOf(request), query.month) }), NO_STORE));
    registerContractRoute(app, clinicSettlementStatementContract, async ({ request, params, query }) => respond(wire(await doctorStatement(await actorOf(request), params.employeeId, query.month)), NO_STORE));
    registerContractRoute(app, clinicSettlementCloseContract, async ({ request, params, body }) => respond(wire(await closeDoctorMonth(await actorOf(request), params.employeeId, body.month)), { status: 201, ...NO_STORE }));
    registerContractRoute(app, clinicSettlementPayContract, async ({ request, params, body }) => respond(wire(await payDoctorSettlement(await actorOf(request), params.id, body)), NO_STORE));
    registerContractRoute(app, clinicSettlementVoidContract, async ({ request, params }) => respond(wire(await voidDoctorSettlement(await actorOf(request), params.id)), NO_STORE));
  },
});
