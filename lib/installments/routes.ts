import type { PortRequest as FastifyRequest } from "@/lib/port-shims/contract-routes";
import {
  INSTALLMENTS_CONTRACTS,
  installmentAllocateContract,
  installmentApplicationApproveContract,
  installmentApplicationCheckContract,
  installmentApplicationCreateContract,
  installmentApplicationDeclineContract,
  installmentApplicationDocumentContract,
  installmentApplicationDocumentRemoveContract,
  installmentApplicationGetContract,
  installmentApplicationListContract,
  installmentApplicationSendBackContract,
  installmentApplicationSubmitContract,
  installmentApplicationUpdateContract,
  installmentApplicationWithdrawContract,
  installmentBadgesContract,
  installmentCallContract,
  installmentCancelContract,
  installmentCollectionsContract,
  installmentContractDocumentContract,
  installmentContractGetContract,
  installmentContractListContract,
  installmentDownPaymentContract,
  installmentNoteContract,
  installmentPaymentContract,
  installmentPaymentReverseContract,
  installmentPayoffContract,
  installmentPayoffQuoteContract,
  installmentPlanCreateContract,
  installmentPlanDuplicateContract,
  installmentPlanGetContract,
  installmentPlanListContract,
  installmentPlanPreviewContract,
  installmentPlanRulesContract,
  installmentPlanStatusContract,
  installmentPlanUpdateContract,
  installmentReceiptBlockContract,
  installmentReschedulePreviewContract,
  installmentRescheduleContract,
  installmentSettingsGetContract,
  installmentSettingsUpdateContract,
  installmentWaiveContract,
  installmentWriteOffContract,
} from "@/lib/contracts/installments";
import { registerContractRoute, respond } from "@/lib/port-shims/contract-routes";
import { scopeOf } from "@/lib/access/scope";
import { API_CACHE_CONTROL } from "@/lib/port-shims/contract-routes";
import { isValidId } from "@/lib/ids";
import {
  addApplicationDocument,
  approveApplication,
  createApplication,
  declineApplication,
  listApplications,
  readApplication,
  recheckApplication,
  removeApplicationDocument,
  sendBackApplication,
  submitApplication,
  updateApplication,
  withdrawApplication,
} from "@/lib/installments/application-store";
import { addContractDocument, addNote, cancelContract, installmentBadges, listCollections, listContracts, logCall, readContract } from "@/lib/installments/contract-store";
import { allocatePreview, payoffQuote, recordDownPayment, recordPayment, recordPayoff, reschedule, reschedulePreview, reversePayment, waiveLateFee, writeOffContract } from "@/lib/installments/contract-money";
import type { InstallmentActor } from "@/lib/installments/installment-gate";
import { installmentReceiptBlock } from "@/lib/installments/installment-messages";
import { readSettings, updateSettings } from "@/lib/installments/installment-settings";
import { createPlan, duplicatePlan, listPlans, planChargeRules, previewPlans, readPlan, setPlanStatus, updatePlan } from "@/lib/installments/plan-store";
import { auditContextOf, memberSession } from "@/lib/port-shims/contract-routes";
import { defineModule } from "@/lib/port-shims/contract-routes";
import { wire } from "@/lib/port-shims/contract-routes";

/**
 * CG3 W3-T1 (G7.1–G7.8; Q1 = A, Q2 = A; D-523): installments: plans, settings, applications, contracts and their money,
 * collections, the receipt's block and the customer's portal pages. HTTP only: the services are core's
 * (`@posify/core/installments/*`). The contract gate has checked the member, the key, the plan feature
 * (`sales.installments`) and the permission; the services check the licence for new business, the branch scope (404
 * outside it) and the state. The sale on installments at the till goes through the till's own sale route (the tender
 * `installment`, installment-tender.ts), not through a route here.
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;

/** Dates become ISO strings, as the response schemas read them (`wire`, typed as it converts). */
const ok = <T>(value: T) => respond(wire(value), NO_STORE);

const pageOf = (cursor: string | undefined) => {
  const page = cursor && /^p\d{1,6}$/.test(cursor) ? Number(cursor.slice(1)) : 1;
  return page > 0 ? page : 1;
};
const nextCursor = (page: number, limit: number, total: number) => (page * limit < total ? `p${page + 1}` : null);

type Session = Awaited<ReturnType<typeof memberSession>>;

function actorFrom(request: FastifyRequest, session: Session): InstallmentActor {
  return {
    userId: isValidId(session.user.id) ? session.user.id.toLowerCase() : null,
    name: session.user.name ?? session.user.email ?? "Staff",
    permissions: [...session.user.permissions],
    scope: scopeOf({ isOwner: session.user.isOwner === true, locationIds: session.user.locationIds ?? [], registerIds: session.user.registerIds ?? [] }),
    audit: auditContextOf(request, session.user),
    kind: "member",
  };
}

async function actorOf(request: FastifyRequest): Promise<InstallmentActor> {
  return actorFrom(request, await memberSession(request));
}

/** The member as the till's operator, for the contract's sale made from the back office (as quotation conversion builds it). */
async function saleActorOf(request: FastifyRequest) {
  const session = await memberSession(request);
  return {
    ...actorFrom(request, session),
    saleActor: {
      sessionUserId: session.user.id,
      audit: auditContextOf(request, session.user),
      operator: {
        id: session.user.id,
        name: session.user.name ?? session.user.email ?? "Staff",
        email: session.user.email ?? "",
        isOwner: session.user.isOwner === true,
        roleSlug: session.user.roleSlug ?? null,
        permissions: [...session.user.permissions],
        locationIds: [...(session.user.locationIds ?? [])],
        registerIds: [...(session.user.registerIds ?? [])],
        switched: false,
      },
    },
  };
}

export default defineModule({
  name: "installments",
  contracts: INSTALLMENTS_CONTRACTS,
  register(app) {
    // Plans (IN12, IN13).
    registerContractRoute(app, installmentPlanListContract, async ({ query }) => {
      const page = pageOf(query.cursor);
      const result = await listPlans({ page, limit: query.limit, ...(query.status ? { status: query.status } : {}), ...(query.search ? { search: query.search } : {}) });
      return ok({ items: result.items, nextCursor: nextCursor(page, query.limit, result.total) });
    });
    registerContractRoute(app, installmentPlanRulesContract, async () => ok(await planChargeRules()));
    registerContractRoute(app, installmentPlanPreviewContract, async ({ body }) => ok(await previewPlans(body as never)));
    registerContractRoute(app, installmentPlanGetContract, async ({ params }) => ok(await readPlan(params.id)));
    registerContractRoute(app, installmentPlanCreateContract, async ({ request, body }) => respond(wire(await createPlan(body as never, await actorOf(request))), { status: 201 }));
    registerContractRoute(app, installmentPlanUpdateContract, async ({ request, params, body }) => ok(await updatePlan(params.id, body as never, await actorOf(request))));
    registerContractRoute(app, installmentPlanStatusContract, async ({ request, params, body }) => ok(await setPlanStatus(params.id, body.status, await actorOf(request))));
    registerContractRoute(app, installmentPlanDuplicateContract, async ({ request, params }) => respond(wire(await duplicatePlan(params.id, await actorOf(request))), { status: 201 }));

    // Settings and the licence (IN14, IN15).
    registerContractRoute(app, installmentSettingsGetContract, async () => ok(await readSettings()));
    registerContractRoute(app, installmentSettingsUpdateContract, async ({ request, body }) => ok(await updateSettings(body as never, await actorOf(request))));

    // Applications (IN8–IN10).
    registerContractRoute(app, installmentApplicationListContract, async ({ request, query }) => {
      const page = pageOf(query.cursor);
      const result = await listApplications({ page, limit: query.limit, ...(query.tab ? { tab: query.tab } : {}), ...(query.search ? { search: query.search } : {}), ...(query.locationId ? { locationId: query.locationId } : {}) }, await actorOf(request));
      return ok({ items: result.items, nextCursor: nextCursor(page, query.limit, result.total), counts: result.counts });
    });
    registerContractRoute(app, installmentApplicationGetContract, async ({ request, params }) => ok(await readApplication(params.id, await actorOf(request))));
    registerContractRoute(app, installmentApplicationCreateContract, async ({ request, body }) => respond(wire(await createApplication(body as never, await actorOf(request))), { status: 201 }));
    registerContractRoute(app, installmentApplicationUpdateContract, async ({ request, params, body }) => ok(await updateApplication(params.id, body as never, await actorOf(request))));
    registerContractRoute(app, installmentApplicationCheckContract, async ({ request, params }) => ok(await recheckApplication(params.id, await actorOf(request))));
    registerContractRoute(app, installmentApplicationDocumentContract, async ({ request, params, body }) => ok(await addApplicationDocument(params.id, body, await actorOf(request))));
    registerContractRoute(app, installmentApplicationDocumentRemoveContract, async ({ request, params }) => ok(await removeApplicationDocument(params.id, params.documentId, await actorOf(request))));
    registerContractRoute(app, installmentApplicationSubmitContract, async ({ request, params, body }) => ok(await submitApplication(params.id, body, await actorOf(request))));
    registerContractRoute(app, installmentApplicationApproveContract, async ({ request, params, body }) => ok(await approveApplication(params.id, body, await actorOf(request))));
    registerContractRoute(app, installmentApplicationDeclineContract, async ({ request, params, body }) => ok(await declineApplication(params.id, body, await actorOf(request))));
    registerContractRoute(app, installmentApplicationWithdrawContract, async ({ request, params, body }) => ok(await withdrawApplication(params.id, body, await actorOf(request))));
    registerContractRoute(app, installmentApplicationSendBackContract, async ({ request, params, body }) => ok(await sendBackApplication(params.id, body, await actorOf(request))));

    // Contracts (IN1, IN2, IN11) and their money (IN3–IN7).
    registerContractRoute(app, installmentContractListContract, async ({ request, query }) => {
      const page = pageOf(query.cursor);
      const result = await listContracts(
        {
          page,
          limit: query.limit,
          ...(query.tab ? { tab: query.tab } : {}),
          ...(query.search ? { search: query.search } : {}),
          ...(query.planId ? { planId: query.planId } : {}),
          ...(query.locationId ? { locationId: query.locationId } : {}),
          ...(query.customerId ? { customerId: query.customerId } : {}),
          ...(query.dueFrom ? { dueFrom: query.dueFrom } : {}),
          ...(query.dueTo ? { dueTo: query.dueTo } : {}),
        },
        await actorOf(request),
      );
      return ok({ items: result.items, nextCursor: nextCursor(page, query.limit, result.total), counts: result.counts });
    });
    registerContractRoute(app, installmentBadgesContract, async ({ request }) => ok(await installmentBadges(await actorOf(request))));
    registerContractRoute(app, installmentContractGetContract, async ({ request, params }) => ok(await readContract(params.id, await actorOf(request))));
    registerContractRoute(app, installmentAllocateContract, async ({ request, params, body }) => ok(await allocatePreview(params.id, body.amount, await actorOf(request))));
    registerContractRoute(app, installmentPaymentContract, async ({ request, params, body }) => {
      const { channel, ...input } = body;
      const result = await recordPayment(params.id, input as never, await actorOf(request), { channel: channel ?? "backoffice" });
      return respond(wire(result), { status: result.replayed ? 200 : 201 });
    });
    registerContractRoute(app, installmentDownPaymentContract, async ({ request, params, body }) => {
      const result = await recordDownPayment(params.id, body as never, await saleActorOf(request));
      return respond(wire(result), { status: result.replayed ? 200 : 201 });
    });
    registerContractRoute(app, installmentPayoffQuoteContract, async ({ request, params }) => ok(await payoffQuote(params.id, await actorOf(request))));
    registerContractRoute(app, installmentPayoffContract, async ({ request, params, body }) => {
      const result = await recordPayoff(params.id, body as never, await actorOf(request));
      return respond(wire(result), { status: result.replayed ? 200 : 201 });
    });
    registerContractRoute(app, installmentReschedulePreviewContract, async ({ request, params, body }) => ok(await reschedulePreview(params.id, body as never, await actorOf(request))));
    registerContractRoute(app, installmentRescheduleContract, async ({ request, params, body }) => ok(await reschedule(params.id, body as never, await actorOf(request))));
    registerContractRoute(app, installmentWaiveContract, async ({ request, params, body }) => ok(await waiveLateFee(params.id, params.lineId, body, await actorOf(request))));
    registerContractRoute(app, installmentWriteOffContract, async ({ request, params, body }) => {
      // BT port wave 4: Posify has no write-off approvals (posmic receivables/write-off-approvals): the holder of installments.write_off writes it off.
      return ok((await writeOffContract(params.id, body, await actorOf(request))) as never);
    });
    registerContractRoute(app, installmentPaymentReverseContract, async ({ request, params, body }) => ok(await reversePayment(params.id, params.paymentId, body, await actorOf(request))));
    registerContractRoute(app, installmentCancelContract, async ({ request, params, body }) => ok(await cancelContract(params.id, body, await actorOf(request))));
    registerContractRoute(app, installmentContractDocumentContract, async ({ request, params, body }) => ok(await addContractDocument(params.id, body, await actorOf(request))));
    registerContractRoute(app, installmentCallContract, async ({ request, params, body }) => ok(await logCall(params.id, body as never, await actorOf(request))));
    registerContractRoute(app, installmentNoteContract, async ({ request, params, body }) => ok(await addNote(params.id, body, await actorOf(request))));
    registerContractRoute(app, installmentCollectionsContract, async ({ request, query }) =>
      ok(await listCollections({ ...(query.search ? { search: query.search } : {}), ...(query.locationId ? { locationId: query.locationId } : {}), ...(query.planId ? { planId: query.planId } : {}), hasPromise: query.hasPromise }, await actorOf(request))),
    );
    registerContractRoute(app, installmentReceiptBlockContract, async ({ params }) => ok({ block: await installmentReceiptBlock(params.saleId) }));

  },
});
