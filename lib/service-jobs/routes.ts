import {
  JOB_CARD_CONTRACTS,
  jobCardAssignContract,
  jobCardAttachmentAddContract,
  jobCardCancelContract,
  jobCardCreateContract,
  jobCardDepositContract,
  jobCardEditContract,
  jobCardGetContract,
  jobCardHandoverContract,
  jobCardLineAddContract,
  jobCardLineRemoveContract,
  jobCardLineUpdateContract,
  jobCardListContract,
  jobCardLookupContract,
  jobCardMoveContract,
  jobCardQuoteAnswerContract,
  jobCardQuoteSendContract,
  jobCardSettleContract,
  jobCardTimerBillContract,
  jobCardTimerStartContract,
  jobCardTimerStopContract,
  jobCardVisitBusyContract,
  jobCardVisitCancelContract,
  jobCardVisitCheckInContract,
  jobCardVisitCheckOutContract,
  jobCardVisitPlanContract,
  jobReportContract,
  jobSettingsGetContract,
  jobSettingsUpdateContract,
  jobsCreateContract,
  jobsListContract,
  jobsUpdateContract,
} from "@/lib/contracts/jobs";
import { registerContractRoute, respond } from "@/lib/port-shims/contract-routes";
import type { PortRequest as FastifyRequest } from "@/lib/port-shims/contract-routes";
import * as z from "zod";
import { ValidationError } from "@/lib/api/errors";
import { documentActorOf, type TillActor } from "@/lib/restaurant/api/access";
import { createServiceJob, listServiceJobs, updateServiceJob, type ServiceJobActor, type ServiceJobView } from "@/lib/service-jobs/jobs";
import type { MoneyMethod } from "@/lib/accounting/money-methods";
import { mayManage, type JobActor } from "@/lib/service-jobs/job-actor";
import { handOverJob, settleJob } from "@/lib/service-jobs/job-handover";
import { findSoldItems, intakeJobWithWarranty } from "@/lib/service-jobs/job-lookup";
import { recordQuoteAnswer, sendQuote } from "@/lib/service-jobs/job-quotes";
import { readJobCardFor, listJobCards } from "@/lib/service-jobs/job-read";
import { jobsReport } from "@/lib/service-jobs/job-report";
import { readJobSettings, updateJobSettings } from "@/lib/service-jobs/job-settings";
import { assignTechnician, cancelJob, editJob, moveJob, takeJobDeposit } from "@/lib/service-jobs/job-store";
import { addJobAttachment, addJobLine, billJobTime, cancelVisit, checkInVisit, checkOutVisit, planVisit, removeJobLine, startJobTimer, stopJobTimer, technicianBusy, updateJobLine } from "@/lib/service-jobs/job-work";
import { AuthorizationError } from "@/lib/api/errors";
import { tillActor } from "@/lib/restaurant/api/access";
import { wire } from "@/lib/port-shims/contract-routes";
import { decodeCursor, encodeCursor } from "@/lib/restaurant/api/list-page";
import { defineModule } from "@/lib/port-shims/contract-routes";

/**
 * Android v1 W13.T5 (needs-server jobs-module): service jobs at the till, for a member at a browser
 * till or a cashier switched in by PIN. The contract gate checks the keys (`jobs.view`, `jobs.create`,
 * `jobs.update`; a cashier's at the till's branch) and, on a create, claims the Idempotency-Key; the
 * service keeps the key on the job too. The money is ordinary sales: the deposit is
 * POST /api/v1/pos/sales with `deposit`, the balance POST /api/v1/till/sales/:id/balance.
 */

/** The jobs list cursor: the last job's id (ids are time-sortable). */
const JobKey = z.object({ id: z.string().regex(/^[0-9a-f]{24}$/) });

/** The request's Idempotency-Key, as sent (the contract gate has required it). */
function idempotencyKeyOf(request: FastifyRequest): string {
  const raw = request.headers.get("idempotency-key");
  return String(raw ?? "").trim();
}

function jobActorOf(actor: TillActor): ServiceJobActor {
  return { id: actor.operator.id, kind: documentActorOf(actor).kind, scope: actor.viewer.scope };
}

/**
 * The branch a paired till stands at (its register's), or null for a browser till. A named branch
 * other than the till's is 400.
 */
async function tillBranchOf(_request: FastifyRequest, _actor: TillActor, _named: string | undefined): Promise<string | null> {
  // BT port wave 4: Posify has no paired tills; a browser till has no branch of its own.
  return null;
}

/** A job as the contract answers it (`ServiceJob`): ISO instants. */
export function jobDto(job: ServiceJobView) {
  return {
    ...job,
    pickupAt: job.pickupAt.toISOString(),
    stageChangedAt: job.stageChangedAt.toISOString(),
    collectedAt: job.collectedAt?.toISOString() ?? null,
    createdAt: job.createdAt.toISOString(),
    updatedAt: job.updatedAt.toISOString(),
  };
}


// ── CG3 W3-T5: job cards (SV14 to SV23) ───────────────────────────────────────────────────────────────────────────────

/** The cursor of the card list: the next page's number. */
const pageOf = (cursor: string | undefined) => {
  const page = cursor && /^p\d{1,6}$/.test(cursor) ? Number(cursor.slice(1)) : 1;
  return page > 0 ? page : 1;
};

/** Who acts on a job card: a member at a browser or a cashier or technician on a paired device (no till key needed). */
async function cardActorOf(request: FastifyRequest): Promise<JobActor> {
  const actor = await tillActor(request as never, { posAccess: false });
  return { operator: actor.operator, sessionUserId: actor.sessionUserId, scope: actor.viewer.scope, audit: actor.audit, kind: documentActorOf(actor).kind, channel: actor.device ? "till" : "web" };
}

const signatureOf = (png: string | null | undefined, signerName: string | null | undefined) => (png ? { png, ...(signerName ? { signerName } : {}), signedAt: new Date().toISOString() } : null);

function registerJobCards(app: Parameters<typeof registerContractRoute>[0]): void {
  registerContractRoute(app, jobCardListContract, async ({ request, query }) => {
    const actor = await cardActorOf(request);
    const page = pageOf(query.cursor);
    const result = await listJobCards({
      scope: actor.scope,
      tab: query.tab,
      search: query.search ?? null,
      technicianId: query.technicianId ?? null,
      priority: query.priority ?? null,
      due: query.due ?? null,
      locationId: query.locationId ?? null,
      customerId: query.customerId ?? null,
      mine: query.mine === "1" ? actor.operator.id : null,
      limit: query.limit,
      page,
    });
    return wire({ items: result.items, nextCursor: page * query.limit < result.total ? `p${page + 1}` : null, total: result.total, counts: result.counts });
  });
  registerContractRoute(app, jobCardGetContract, async ({ request, params }) => ({ job: wire(await readJobCardFor(params.id, (await cardActorOf(request)).scope)) }));
  registerContractRoute(app, jobCardCreateContract, async ({ request, body }) => {
    const actor = await cardActorOf(request);
    const made = await intakeJobWithWarranty(
      {
        locationId: body.locationId,
        customerId: body.customerId,
        itemName: body.itemName ?? null,
        sold: body.sold ? { ...body.sold, variantId: body.sold.variantId ?? null, serial: body.sold.serial ?? null } : null,
        serial: body.serial ?? null,
        accessories: body.accessories ?? [],
        condition: body.condition ?? null,
        complaint: body.complaint,
        ...(body.priority ? { priority: body.priority } : {}),
        dueAt: body.dueAt ? new Date(body.dueAt) : null,
        technicianId: body.technicianId ?? null,
        isField: body.isField ?? false,
        address: body.address ?? null,
        notes: body.notes ?? null,
        openWarrantyClaim: body.openWarrantyClaim ?? false,
        requestKey: idempotencyKeyOf(request),
      },
      actor,
    );
    return respond({ job: wire(made.job) }, { status: made.replayed ? 200 : 201 });
  });
  registerContractRoute(app, jobCardEditContract, async ({ request, params, body }) => {
    const actor = await cardActorOf(request);
    if ((body.dueAt !== undefined || body.priority !== undefined) && !mayManage(actor)) throw new AuthorizationError("You need access to jobs. Ask an owner.");
    const { dueAt, ...rest } = body;
    return { job: wire(await editJob(params.id, { ...rest, ...(dueAt ? { dueAt: new Date(dueAt) } : {}) }, actor)) };
  });
  registerContractRoute(app, jobCardAssignContract, async ({ request, params, body }) => ({ job: wire(await assignTechnician(params.id, body.technicianId, await cardActorOf(request))) }));
  registerContractRoute(app, jobCardMoveContract, async ({ request, params, body }) => ({ job: wire(await moveJob(params.id, { to: body.to, ...(body.skipQuote ? { skipQuote: true } : {}), ...(body.tellCustomer !== undefined ? { tellCustomer: body.tellCustomer } : {}) }, await cardActorOf(request))) }));
  registerContractRoute(app, jobCardCancelContract, async ({ request, params, body }) => ({ job: wire(await cancelJob(params.id, body.reason, await cardActorOf(request))) }));
  registerContractRoute(app, jobCardDepositContract, async ({ request, params, body }) => ({
    job: wire(await takeJobDeposit(params.id, { amount: body.amount, method: body.method as MoneyMethod, reference: body.reference ?? null, registerId: body.registerId ?? null, registerSessionId: body.registerSessionId ?? null, registerSessionKey: body.registerSessionKey ?? null, requestKey: idempotencyKeyOf(request) }, await cardActorOf(request))),
  }));
  registerContractRoute(app, jobCardLineAddContract, async ({ request, params, body }) => ({
    job: wire(await addJobLine(params.id, { kind: body.kind, productId: body.productId ?? null, variantId: body.variantId ?? null, label: body.label ?? null, qty: body.qty, unitPrice: body.unitPrice ?? null }, await cardActorOf(request))),
  }));
  registerContractRoute(app, jobCardLineUpdateContract, async ({ request, params, body }) => ({ job: wire(await updateJobLine(params.id, params.lineId, body, await cardActorOf(request))) }));
  registerContractRoute(app, jobCardLineRemoveContract, async ({ request, params }) => ({ job: wire(await removeJobLine(params.id, params.lineId, await cardActorOf(request))) }));
  registerContractRoute(app, jobCardTimerStartContract, async ({ request, params, body }) => ({ job: wire(await startJobTimer(params.id, body.note ?? null, await cardActorOf(request))) }));
  registerContractRoute(app, jobCardTimerStopContract, async ({ request, params }) => ({ job: wire(await stopJobTimer(params.id, params.timerId, await cardActorOf(request))) }));
  registerContractRoute(app, jobCardTimerBillContract, async ({ request, params, body }) => ({ job: wire(await billJobTime(params.id, body.rate, body.label ?? null, await cardActorOf(request))) }));
  registerContractRoute(app, jobCardAttachmentAddContract, async ({ request, params, body }) => ({ job: wire(await addJobAttachment(params.id, { ...body }, await cardActorOf(request))) }));
  registerContractRoute(app, jobCardVisitPlanContract, async ({ request, params, body }) => {
    const result = await planVisit(params.id, { startsAt: new Date(body.startsAt), endsAt: new Date(body.endsAt), technicianId: body.technicianId ?? null, address: body.address ?? null, note: body.note ?? null, tellCustomer: body.tellCustomer ?? false }, await cardActorOf(request));
    return wire(result);
  });
  registerContractRoute(app, jobCardVisitBusyContract, async ({ request, query }) => {
    await cardActorOf(request);
    return wire({ items: await technicianBusy(query.technicianId, new Date(query.from), new Date(query.to)) });
  });
  registerContractRoute(app, jobCardVisitCheckInContract, async ({ request, params, body }) => ({
    job: wire(await checkInVisit(params.id, params.visitId, body.lat !== undefined && body.lng !== undefined ? { lat: body.lat, lng: body.lng } : null, await cardActorOf(request))),
  }));
  registerContractRoute(app, jobCardVisitCheckOutContract, async ({ request, params, body }) => ({ job: wire(await checkOutVisit(params.id, params.visitId, signatureOf(body.signaturePng, body.signerName), await cardActorOf(request))) }));
  registerContractRoute(app, jobCardVisitCancelContract, async ({ request, params }) => ({ job: wire(await cancelVisit(params.id, params.visitId, await cardActorOf(request))) }));
  registerContractRoute(app, jobCardQuoteSendContract, async ({ request, params, body }) => {
    const sent = await sendQuote(params.id, { validUntil: body.validUntil ? new Date(body.validUntil) : null, depositRequired: body.depositRequired ?? null, note: body.note ?? null, channels: body.channels ?? [] }, await cardActorOf(request));
    return wire({ job: sent.job, quoteId: sent.quoteId, token: sent.token, link: sent.link, delivered: sent.delivered });
  });
  registerContractRoute(app, jobCardQuoteAnswerContract, async ({ request, params, body }) => ({
    job: wire(
      await recordQuoteAnswer(params.id, { answer: body.answer, via: body.via, signature: signatureOf(body.signaturePng, body.signerName), signerName: body.signerName ?? null, note: body.note ?? null, reason: body.reason ?? null, chargeCheckFee: body.chargeCheckFee ?? false }, await cardActorOf(request)),
    ),
  }));
  registerContractRoute(app, jobCardHandoverContract, async ({ request, params, body }) => {
    const result = await handOverJob(params.id, { coveredByWarranty: body.coveredByWarranty, payment: body.payment, warrantyDays: body.warrantyDays ?? null, signature: signatureOf(body.signaturePng, body.signerName), note: body.note ?? null }, await cardActorOf(request));
    return wire(result);
  });
  registerContractRoute(app, jobCardSettleContract, async ({ request, params }) => ({ job: wire(await settleJob(params.id, await cardActorOf(request))) }));
  registerContractRoute(app, jobCardLookupContract, async ({ request, query }) => ({ items: await findSoldItems(query.q, await cardActorOf(request)).then((items) => items.map((item) => ({ ...item, customer: item.customer }))) }));
  registerContractRoute(app, jobSettingsGetContract, async ({ request }) => {
    await cardActorOf(request);
    return readJobSettings();
  });
  registerContractRoute(app, jobSettingsUpdateContract, async ({ request, body }) => updateJobSettings(body, await cardActorOf(request)));
  registerContractRoute(app, jobReportContract, async ({ request, query }) => {
    const actor = await cardActorOf(request);
    const report = await jobsReport({ scope: actor.scope, from: new Date(query.from), to: new Date(query.to), locationId: query.locationId ?? null, technicianId: query.technicianId ?? null, priority: query.priority ?? null });
    return { ...report, serviceLevelDays: Math.round(((await readJobSettings()).normalHours / 24) * 10) / 10 };
  });

}

export default defineModule({
  name: "jobs",
  contracts: [jobsListContract, jobsCreateContract, jobsUpdateContract, ...JOB_CARD_CONTRACTS],
  register(app) {
    registerJobCards(app);
    registerContractRoute(app, jobsListContract, async ({ request, query }) => {
      const actor = await tillActor(request as never);
      // A paired till lists its own branch unless it names another (the scope still filters).
      const locationId = query.locationId ?? null;
      const after = decodeCursor(query.cursor, JobKey);
      const page = await listServiceJobs({
        scope: actor.viewer.scope,
        locationId,
        stage: query.stage ?? null,
        open: query.open === "1",
        customerId: query.customerId ?? null,
        limit: query.limit,
        afterId: after?.id ?? null,
      });
      return { items: page.jobs.map(jobDto), nextCursor: page.next ? encodeCursor({ id: page.next }) : null };
    });

    registerContractRoute(app, jobsCreateContract, async ({ request, body }) => {
      const actor = await tillActor(request as never);
      const locationId = (await tillBranchOf(request, actor, body.locationId)) ?? body.locationId;
      if (!locationId) throw new ValidationError({ locationId: ["Choose the branch that takes the job in"] });
      const { job, replayed } = await createServiceJob(
        {
          locationId,
          customerId: body.customerId ?? null,
          label: body.label,
          price: body.price ?? null,
          pickupAt: new Date(body.pickupAt),
          notes: body.notes ?? null,
          depositSaleId: body.depositSaleId ?? null,
          requestKey: idempotencyKeyOf(request),
        },
        jobActorOf(actor),
      );
      return respond({ job: jobDto(job) }, { status: replayed ? 200 : 201 });
    });

    registerContractRoute(app, jobsUpdateContract, async ({ request, params, body }) => {
      const actor = await tillActor(request as never);
      const job = await updateServiceJob(
        params.id,
        {
          ...(body.stage !== undefined ? { stage: body.stage } : {}),
          ...(body.label !== undefined ? { label: body.label } : {}),
          ...(body.price !== undefined ? { price: body.price } : {}),
          ...(body.pickupAt !== undefined ? { pickupAt: new Date(body.pickupAt) } : {}),
          ...(body.notes !== undefined ? { notes: body.notes } : {}),
          ...(body.balanceSaleId !== undefined ? { balanceSaleId: body.balanceSaleId } : {}),
        },
        jobActorOf(actor),
      );
      return { job: jobDto(job) };
    });
  },
});
