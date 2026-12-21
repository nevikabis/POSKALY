import type { PortRequest as FastifyRequest } from "@/lib/port-shims/contract-routes";
import { registerContractRoute, respond } from "@/lib/port-shims/contract-routes";
import {
  CATERING_CONTRACTS,
  cateringCalendarContract,
  cateringEventCancelContract,
  cateringEventConfirmContract,
  cateringEventCreateContract,
  cateringEventGetContract,
  cateringEventProjectContract,
  cateringEventQuoteContract,
  cateringEventsFindContract,
  cateringEventUpdateContract,
  cateringPackageCreateContract,
  cateringPackageGetContract,
  cateringPackagesFindContract,
  cateringPackageStatusContract,
  cateringPackageUpdateContract,
  cateringQuotationEventContract,
  cateringSessionAddContract,
  cateringSessionCancelContract,
  cateringSessionMenuContract,
  cateringSessionMoveContract,
  cateringSessionServedContract,
  cateringSessionUpdateContract,
  cateringSettingsGetContract,
  cateringSettingsSaveContract,
} from "@/lib/catering/contracts";
import { cateringActorOf, type CateringActor } from "@/lib/catering/catering-actor";
import { cateringSettingsFor, saveCateringSettings } from "@/lib/catering/catering-settings";
import { cateringCalendar } from "@/lib/catering/events/calendar";
import { cancelEvent, cancelSession, confirmEvent, ensureEventProject, moveSession } from "@/lib/catering/events/event-lifecycle";
import { setSessionMenu } from "@/lib/catering/events/event-menu";
import { quoteEvent } from "@/lib/catering/events/event-quotation";
import { eventFor, listEvents } from "@/lib/catering/events/event-read";
import { eventBadgeOfQuotation } from "@/lib/catering/events/event-terms";
import { addSession, createEvent, markSessionServed, updateEvent, updateSession } from "@/lib/catering/events/events";
import { createPackage, getPackage, listPackages, setPackageStatus, updatePackage } from "@/lib/catering/packages/packages";
import { API_CACHE_CONTROL } from "@/lib/port-shims/contract-routes";
import { auditContextOf, memberSession } from "@/lib/port-shims/contract-routes";
import { defineModule } from "@/lib/port-shims/contract-routes";

/**
 * BT C1 Catering (D-805; packages/contracts/src/routes/catering.ts): Settings → Catering, menu packages, events and their
 * sessions, the calendar and the quotation link, under the opt-in module `catering` (the contract gate answers 403
 * MODULE_DISABLED while the module or `catering.events` is off). Each route calls a core service with the member's catering
 * actor (id, keys, branches, audit context). HTTP only. Never cached.
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;

async function actorOf(request: FastifyRequest): Promise<CateringActor> {
  const { user } = await memberSession(request);
  return cateringActorOf(user, auditContextOf(request, user));
}

export default defineModule({
  name: "catering",
  contracts: CATERING_CONTRACTS,
  register(app) {
    // Settings → Catering.
    registerContractRoute(app, cateringSettingsGetContract, async ({ request }) => respond(await cateringSettingsFor(await actorOf(request)), NO_STORE));
    registerContractRoute(app, cateringSettingsSaveContract, async ({ request, body }) => respond(await saveCateringSettings(body, await actorOf(request)), NO_STORE));

    // Menu packages.
    registerContractRoute(app, cateringPackagesFindContract, async ({ request, query }) => respond({ packages: await listPackages(await actorOf(request), { includeArchived: query.includeArchived === "true" }) }, NO_STORE));
    registerContractRoute(app, cateringPackageGetContract, async ({ request, params }) => respond(await getPackage(params.id, await actorOf(request)), NO_STORE));
    registerContractRoute(app, cateringPackageCreateContract, async ({ request, body }) => respond(await createPackage(body, await actorOf(request)), { status: 201, ...NO_STORE }));
    registerContractRoute(app, cateringPackageUpdateContract, async ({ request, params, body }) => respond(await updatePackage(params.id, body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, cateringPackageStatusContract, async ({ request, params, body }) => respond(await setPackageStatus(params.id, body.status, await actorOf(request)), NO_STORE));

    // Events.
    registerContractRoute(app, cateringEventsFindContract, async ({ request, query }) => respond({ events: await listEvents(query, await actorOf(request)) }, NO_STORE));
    registerContractRoute(app, cateringEventCreateContract, async ({ request, body }) => respond(await createEvent(body, await actorOf(request)), { status: 201, ...NO_STORE }));
    registerContractRoute(app, cateringEventGetContract, async ({ request, params }) => respond(await eventFor(params.id, await actorOf(request)), NO_STORE));
    registerContractRoute(app, cateringEventUpdateContract, async ({ request, params, body }) => respond(await updateEvent(params.id, body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, cateringEventQuoteContract, async ({ request, params, body }) => respond(await quoteEvent(params.id, body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, cateringEventConfirmContract, async ({ request, params, body }) => respond(await confirmEvent(params.id, body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, cateringEventCancelContract, async ({ request, params, body }) => respond(await cancelEvent(params.id, body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, cateringEventProjectContract, async ({ request, params, body }) => respond(await ensureEventProject(params.id, body, await actorOf(request)), NO_STORE));

    // Sessions.
    registerContractRoute(app, cateringSessionAddContract, async ({ request, params, body }) => respond(await addSession(params.id, body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, cateringSessionUpdateContract, async ({ request, params, body }) => respond(await updateSession(params.id, body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, cateringSessionMenuContract, async ({ request, params, body }) => respond(await setSessionMenu(params.id, body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, cateringSessionMoveContract, async ({ request, params, body }) => respond(await moveSession(params.id, body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, cateringSessionCancelContract, async ({ request, params, body }) => respond(await cancelSession(params.id, body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, cateringSessionServedContract, async ({ request, params, body }) => respond(await markSessionServed(params.id, body, await actorOf(request)), NO_STORE));

    // The calendar and the quotation's badge.
    registerContractRoute(app, cateringCalendarContract, async ({ request, query }) =>
      respond(await cateringCalendar({ from: query.from, to: query.to, locationId: query.locationId ?? null, includeCancelled: query.includeCancelled === "true" }, await actorOf(request)), NO_STORE),
    );
    registerContractRoute(app, cateringQuotationEventContract, async ({ request, params }) => {
      await actorOf(request);
      return respond({ event: await eventBadgeOfQuotation(params.id) }, NO_STORE);
    });
  },
});
