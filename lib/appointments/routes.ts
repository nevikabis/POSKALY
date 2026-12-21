import type { PortRequest as FastifyRequest } from "@/lib/port-shims/contract-routes";
import {
  APPOINTMENTS_CONTRACTS,
  appointmentReportLeadTimeContract,
  appointmentReportNoShowsContract,
  appointmentReportPeopleContract,
  appointmentReportUtilisationContract,
  appointmentResourceBlockContract,
  appointmentResourcesCreateContract,
  appointmentResourcesListContract,
  appointmentResourcesUpdateContract,
  appointmentResourceUnblockContract,
  appointmentServiceGetContract,
  appointmentServiceSaveContract,
  appointmentSkillsContract,
  appointmentStarterServicesAddContract,
  appointmentDoctorsListContract,
  appointmentDoctorSaveContract,
  appointmentConsultationFeeContract,
  appointmentStarterServicesContract,
  appointmentStaffListContract,
  appointmentStaffMatrixContract,
  appointmentStaffSaveContract,
  appointmentsCalendarContract,
  appointmentsCancelContract,
  appointmentsCancelPreviewContract,
  appointmentsCheckInContract,
  appointmentsCompleteContract,
  appointmentsConfirmContract,
  appointmentsCreateContract,
  appointmentsGetContract,
  appointmentsListContract,
  appointmentsNoShowContract,
  appointmentsNotesContract,
  appointmentsRescheduleContract,
  appointmentsSlotsContract,
  appointmentsStartContract,
  appointmentWaitlistAddContract,
  appointmentWaitlistListContract,
  appointmentWaitlistOfferContract,
  appointmentWaitlistRemoveContract,
} from "@/lib/appointments/contracts";
import { registerContractRoute, respond } from "@/lib/port-shims/contract-routes";
import { scopeOf } from "@/lib/access/scope";
import { ValidationError } from "@/lib/api/errors";
import type { AppointmentActor } from "@/lib/appointments/appointment-actor";
import { cancelAppointment, calendarOf, checkInAppointment, confirmAppointment, createAppointment, getAppointment, listAppointments, mayActOnAppointment, markNoShow, previewCancellation, rescheduleAppointment, startAppointment, updateAppointmentNotes } from "@/lib/appointments/appointments";
import { completeAppointment } from "@/lib/appointments/appointment-sale";
import { blockResourceTime, createResource, futureUsesOfResource, getServiceBooking, listResources, listSkillNames, listStaffSetup, saveServiceBooking, saveStaffMatrix, saveStaffSetup, unblockResourceTime, updateResource } from "@/lib/appointments/service-setup";
import { SlotRangeError, findSlots } from "@/lib/appointments/slots";
import { addStarterServices, starterServicesOf, type StarterService } from "@/lib/appointments/starter-services";
import { quoteConsultation } from "@/lib/clinic/consultation-pricing";
import { doctorProfilesOn, listDoctorProfiles, saveDoctorProfile } from "@/lib/clinic/doctor-profiles";
import { joinWaitlist, listWaitlist, offerTime, removeFromWaitlist } from "@/lib/appointments/waitlist";
import { API_CACHE_CONTROL } from "@/lib/port-shims/contract-routes";
import { leadTimeReport, noShowReport, peopleReport, utilisationReport } from "@/lib/reports/appointments/appointment-reports";
import { auditContextOf, memberSession } from "@/lib/port-shims/contract-routes";
import { findBusinessType, getBusinessType } from "@/lib/business-type";
import "@/lib/appointments/appointment-jobs";
import { defineModule } from "@/lib/port-shims/contract-routes";
import { wire } from "@/lib/port-shims/contract-routes";

/**
 * CG3 W3-T3 (G8.1 to G8.3, G8.5, G17.2; packages/contracts/src/routes/appointments.ts): appointments. HTTP only: the
 * slot engine, the writes, the deposit, the waiting list, the reports and the customer's links are core's
 * (packages/core/src/appointments, packages/core/src/reports/appointments). Never cached.
 *
 * Besides the contracts, one route of its own: the calendar file of a manage link (`.../manage/:token/calendar.ics`),
 * which answers `text/calendar`, not the JSON envelope.
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;

async function actorOf(request: FastifyRequest): Promise<AppointmentActor> {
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

const STATUS_WORDS = ["requested", "confirmed", "checked_in", "in_progress", "completed", "no_show", "cancelled"] as const;

function statusesOf(value: string | undefined): Array<(typeof STATUS_WORDS)[number]> | null {
  if (!value) return null;
  if (value === "live") return ["requested", "confirmed", "checked_in", "in_progress"];
  const words = value.split(",").map((word) => word.trim()).filter(Boolean);
  if (words.some((word) => !(STATUS_WORDS as readonly string[]).includes(word))) throw new ValidationError({ status: ["Not an appointment status"] });
  return words as Array<(typeof STATUS_WORDS)[number]>;
}

const date = (value: string | undefined): Date | null => (value ? new Date(value) : null);

/** BT port: the starter services of the shop's business type (posmic read them off the tenant's industry). */
async function starterServicesOfShop() {
  return (findBusinessType(await getBusinessType())?.preset.starterServices ?? []) as readonly StarterService[];
}

export default defineModule({
  name: "appointments",
  contracts: APPOINTMENTS_CONTRACTS,
  register(app) {
    // ── The calendar, the list, one appointment ──
    registerContractRoute(app, appointmentsListContract, async ({ request, query }) => {
      const page = await listAppointments(await actorOf(request), {
        locationId: query.locationId ?? null,
        from: date(query.from),
        to: date(query.to),
        statuses: statusesOf(query.status),
        employeeId: query.employeeId ?? null,
        customerId: query.customerId ?? null,
        q: query.q ?? null,
        source: query.source ?? null,
        deposit: query.deposit ?? null,
        order: query.order ?? "asc",
        limit: query.limit,
        cursor: query.cursor ?? null,
      });
      return respond(wire(page), NO_STORE);
    });
    registerContractRoute(app, appointmentsCalendarContract, async ({ request, query }) => respond(wire(await calendarOf(await actorOf(request), { locationId: query.locationId, from: new Date(query.from), to: new Date(query.to), employeeId: query.employeeId ?? null })), NO_STORE));
    registerContractRoute(app, appointmentsSlotsContract, async ({ request, query }) => {
      await actorOf(request);
      try {
        // `items` names every service of the appointment (`productId[:employeeId]`, comma-separated).
        const items = query.items ? query.items.split(",").map((entry) => { const [productId, employeeId] = entry.split(":"); return { productId: productId!, employeeId: employeeId ?? null }; }) : null;
        const found = await findSlots({ locationId: query.locationId, productId: query.productId, fromDay: query.fromDay, toDay: query.toDay, employeeId: query.employeeId ?? null, resourceId: query.resourceId ?? null, exceptAppointmentId: query.exceptAppointmentId ?? null, ignoreNotice: true, items });
        return respond(wire({ zone: found.zone, days: found.days }), NO_STORE);
      } catch (error) {
        if (error instanceof SlotRangeError) throw new ValidationError({ toDay: [error.message] });
        throw error;
      }
    });
    // Clinic port fixes: with `mayAct`, so the drawer offers no step the server would refuse (another doctor's patient).
    registerContractRoute(app, appointmentsGetContract, async ({ request, params }) => {
      const actor = await actorOf(request);
      const view = await getAppointment(actor, params.id);
      return respond(wire({ ...view, mayAct: await mayActOnAppointment(actor, view) }), NO_STORE);
    });

    // ── Writes ──
    registerContractRoute(app, appointmentsCreateContract, async ({ request, body }) => {
      const result = await createAppointment(await actorOf(request), { ...body, startsAt: body.startsAt, source: "staff" });
      return respond(wire(result), { status: result.replayed ? 200 : 201, ...NO_STORE });
    });
    registerContractRoute(app, appointmentsNotesContract, async ({ request, params, body }) => respond(wire(await updateAppointmentNotes(await actorOf(request), params.id, body)), NO_STORE));
    registerContractRoute(app, appointmentsRescheduleContract, async ({ request, params, body }) => respond(wire({ appointments: await rescheduleAppointment(await actorOf(request), params.id, body) }), NO_STORE));
    registerContractRoute(app, appointmentsConfirmContract, async ({ request, params }) => respond(wire(await confirmAppointment(await actorOf(request), params.id)), NO_STORE));
    registerContractRoute(app, appointmentsCheckInContract, async ({ request, params }) => respond(wire(await checkInAppointment(await actorOf(request), params.id)), NO_STORE));
    registerContractRoute(app, appointmentsStartContract, async ({ request, params }) => respond(wire(await startAppointment(await actorOf(request), params.id)), NO_STORE));
    registerContractRoute(app, appointmentsCompleteContract, async ({ request, params, body }) => respond(wire(await completeAppointment(await actorOf(request), params.id, { mode: body.mode })), NO_STORE));
    registerContractRoute(app, appointmentsCancelPreviewContract, async ({ request, params, query }) => respond(wire(await previewCancellation(await actorOf(request), params.id, { byShop: query.byShop === "true" })), NO_STORE));
    registerContractRoute(app, appointmentsCancelContract, async ({ request, params, body }) => respond(wire({ appointments: await cancelAppointment(await actorOf(request), params.id, body) }), NO_STORE));
    registerContractRoute(app, appointmentsNoShowContract, async ({ request, params }) => respond(wire(await markNoShow(await actorOf(request), params.id)), NO_STORE));
    // ── Requests and the waiting list ──
    registerContractRoute(app, appointmentWaitlistListContract, async ({ request, query }) => respond(wire({ items: await listWaitlist(await actorOf(request), { locationId: query.locationId ?? null, status: query.status ?? "open" }) }), NO_STORE));
    registerContractRoute(app, appointmentWaitlistAddContract, async ({ request, body }) => respond(wire(await joinWaitlist(await actorOf(request), body)), { status: 201, ...NO_STORE }));
    registerContractRoute(app, appointmentWaitlistOfferContract, async ({ request, params, body }) => respond(wire(await offerTime(await actorOf(request), params.id, { startsAt: body.startsAt, employeeId: body.employeeId ?? null })), NO_STORE));
    registerContractRoute(app, appointmentWaitlistRemoveContract, async ({ request, params }) => {
      await removeFromWaitlist(await actorOf(request), params.id);
      return respond({ removed: true as const }, NO_STORE);
    });

    // ── Set-up ──
    registerContractRoute(app, appointmentServiceGetContract, async ({ request, params }) => respond(wire(await getServiceBooking(await actorOf(request), params.productId)), NO_STORE));
    registerContractRoute(app, appointmentServiceSaveContract, async ({ request, params, body }) => respond(wire(await saveServiceBooking(await actorOf(request), params.productId, { ...body, colour: body.colour ?? null, levelPrices: body.levelPrices, resources: body.resources })), NO_STORE));
    // BT T2 (D-753): the starter services the business's type offers, and adding the owner's picks.
    registerContractRoute(app, appointmentStarterServicesContract, async ({ request }) => {
      const actor = await actorOf(request);
      return respond(wire({ items: await starterServicesOf(actor, await starterServicesOfShop()) }), NO_STORE);
    });
    registerContractRoute(app, appointmentStarterServicesAddContract, async ({ request, body }) => {
      const actor = await actorOf(request);
      return respond(wire(await addStarterServices(actor, await starterServicesOfShop(), body.picks)), NO_STORE);
    });
    // BT T2 Clinic (D-755): doctors' profiles, and what a consultation would cost a patient.
    // CLN-A (D-941): with the doctors' switch, which a clinic manager (appointments.settings, no settings.* key) cannot read in the settings document.
    registerContractRoute(app, appointmentDoctorsListContract, async ({ request }) => respond(wire({ items: await listDoctorProfiles(await actorOf(request)), enabled: await doctorProfilesOn() }), NO_STORE));
    registerContractRoute(app, appointmentDoctorSaveContract, async ({ request, params, body }) => respond(wire(await saveDoctorProfile(await actorOf(request), params.employeeId, body)), NO_STORE));
    registerContractRoute(app, appointmentConsultationFeeContract, async ({ request, query }) => respond(wire({ quote: await quoteConsultation(await actorOf(request), { ...query, visitKind: query.visitKind ?? null }) }), NO_STORE));
    registerContractRoute(app, appointmentSkillsContract, async ({ request }) => {
      await actorOf(request);
      return respond({ items: await listSkillNames() }, NO_STORE);
    });
    registerContractRoute(app, appointmentResourcesListContract, async ({ request, query }) => {
      const actor = await actorOf(request);
      const items = await listResources(actor, { locationId: query.locationId ?? null, resourceType: query.resourceType ?? null });
      return respond(wire({ items: await Promise.all(items.map(async (item) => ({ ...item, futureUses: await futureUsesOfResource(item.id) }))) }), NO_STORE);
    });
    registerContractRoute(app, appointmentResourcesCreateContract, async ({ request, body }) => respond(wire(await createResource(await actorOf(request), body)), { status: 201, ...NO_STORE }));
    registerContractRoute(app, appointmentResourcesUpdateContract, async ({ request, params, body }) => {
      const view = await updateResource(await actorOf(request), params.id, body);
      return respond(wire({ ...view, futureUses: await futureUsesOfResource(view.id) }), NO_STORE);
    });
    registerContractRoute(app, appointmentResourceBlockContract, async ({ request, params, body }) => respond(wire(await blockResourceTime(await actorOf(request), params.id, { from: new Date(body.from), to: new Date(body.to), reason: body.reason, repeat: body.repeat })), NO_STORE));
    registerContractRoute(app, appointmentResourceUnblockContract, async ({ request, params }) => respond(wire(await unblockResourceTime(await actorOf(request), params.id, params.blockId)), NO_STORE));
    registerContractRoute(app, appointmentStaffListContract, async ({ request, query }) => respond(wire({ items: await listStaffSetup(await actorOf(request), { locationId: query.locationId ?? null }) }), NO_STORE));
    registerContractRoute(app, appointmentStaffSaveContract, async ({ request, params, body }) => respond(wire(await saveStaffSetup(await actorOf(request), params.employeeId, body)), NO_STORE));
    registerContractRoute(app, appointmentStaffMatrixContract, async ({ request, body }) => respond(wire({ items: await saveStaffMatrix(await actorOf(request), body.changes) }), NO_STORE));

    // ── Reports ──
    const reportQuery = (query: { locationId?: string; from: string; to: string; employeeId?: string; productId?: string }) => ({ locationId: query.locationId ?? null, from: new Date(query.from), to: new Date(query.to), employeeId: query.employeeId ?? null, productId: query.productId ?? null });
    registerContractRoute(app, appointmentReportUtilisationContract, async ({ request, query }) => respond(await utilisationReport(await actorOf(request), reportQuery(query)), NO_STORE));
    registerContractRoute(app, appointmentReportNoShowsContract, async ({ request, query }) => respond(await noShowReport(await actorOf(request), reportQuery(query)), NO_STORE));
    registerContractRoute(app, appointmentReportPeopleContract, async ({ request, query }) => respond(await peopleReport(await actorOf(request), reportQuery(query)), NO_STORE));
    registerContractRoute(app, appointmentReportLeadTimeContract, async ({ request, query }) => respond(await leadTimeReport(await actorOf(request), reportQuery(query)), NO_STORE));

    // BT port: the public booking page, the manage link, its calendar file and the portal's list are not ported.
  },
});

