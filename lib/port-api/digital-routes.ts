import type { PortRequest as FastifyRequest } from "@/lib/restaurant/api/router";
import {
  DIGITAL_CONTRACTS,
  claimGetContract,
  claimOpenContract,
  claimReconciliationContract,
  claimRecoverContract,
  claimRejectContract,
  claimsContract,
  customerBlockAddContract,
  customerBlockLiftContract,
  customerBlocksContract,
  digitalProductGetContract,
  digitalProductListContract,
  digitalProductSaveContract,
  digitalProviderTestContract,
  digitalSecretRollContract,
  fulfilmentGetContract,
  fulfilmentLogContract,
  fulfilmentResendContract,
  marginReportContract,
  poolCodesContract,
  poolCreateContract,
  poolGetContract,
  poolImportContract,
  poolImportsContract,
  poolListContract,
  poolUpdateContract,
  poolVoidContract,
  publicDownloadCountContract,
  publicDownloadGetContract,
  replaceCodeContract,
  replacementsContract,
  reviewApproveContract,
  reviewQueueContract,
  reviewRejectContract,
  reviewRulesGetContract,
  reviewRulesSaveContract,
} from "@/lib/contracts/wave3";
import { registerContractRoute, respond } from "@/lib/restaurant/api/router";
import { hasPermission } from "@/lib/access/permissions";
import { scopeOf } from "@/lib/access/scope";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { createPool, importCodes, listCodes, listImports, listPools, readPool, updatePool, voidCodes } from "@/lib/digital/code-pools";
import type { DigitalActor } from "@/lib/digital/digital-actor";
import { listDigitalProducts, readDigitalItem, rollProviderSecret, saveDigitalItem, testProvider } from "@/lib/digital/digital-items";
import { readDownload, recordDownload } from "@/lib/digital/download";
import { resendFulfilment } from "@/lib/digital/fulfilment";
import { listFulfilmentLog, readLogDetail } from "@/lib/digital/fulfilment-log";
import { approveHeldOrder, listReviewQueue, rejectHeldOrder } from "@/lib/digital/review-queue";
import { readReviewRules, saveReviewRules } from "@/lib/digital/review-rules";
import { blockCustomer, liftCustomerBlock, listCustomerBlocks } from "@/lib/digital/customer-blocks";
import { digitalMarginReport } from "@/lib/digital/digital-costs";
import { listReplacements, replaceDefectiveCode } from "@/lib/digital/replacements";
import { claimReconciliation, getClaim, listClaims, openClaim, recordClaimRecovery, rejectClaim, type ClaimActor } from "@/lib/digital/supplier-claims";
import { API_CACHE_CONTROL } from "@/lib/http-cache-policy";
import { isValidId } from "@/lib/ids";
import { auditContextOf, memberSession } from "@/lib/restaurant/api/access";
import { defineModule } from "@/lib/restaurant/api/router";
import "@/lib/digital/digital-jobs";

/**
 * CG3 W3-T7 (G9.1 to G9.3; packages/contracts/src/routes/digital.ts): digital goods. HTTP only: the pools, the setup, the
 * fulfilment and the download page are core's (`@posify/core/digital/*`). The contract gate has checked the member, the plan
 * feature `digital_goods` and the permission (`digital.manage`; `digital.fulfil` for Resend; BT T2, D-772: `digital.approve` for
 * the review queue, and the type-only feature `digital.review` for its rule). The two public routes are the
 * customer's download link: no sign-in, the business named by `X-Tenant-Handle`.
 *
 * Besides the contracts, one route of its own: `PUT /api/v1/digital/products/:productId/file`, the product's private file as a
 * raw body (the OpenAPI document has no binary body type): it checks the member, `digital.manage` and the size itself, and
 * answers what DG2's save then sends back as `file`.
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;

const pageOf = (cursor: string | undefined) => {
  const page = cursor && /^p\d{1,6}$/.test(cursor) ? Number(cursor.slice(1)) : 1;
  return page > 0 ? page : 1;
};

async function actorOf(request: FastifyRequest): Promise<DigitalActor> {
  const session = await memberSession(request);
  return { audit: auditContextOf(request, session.user), userId: isValidId(session.user.id) ? session.user.id.toLowerCase() : null, name: session.user.name ?? session.user.email ?? null };
}

/** BT T5 (D-762): a claim's money goes into a cash or bank account the member may use (their branches' cash). */
async function claimActorOf(request: FastifyRequest): Promise<ClaimActor> {
  const session = await memberSession(request);
  const user = session.user as typeof session.user & { isOwner?: boolean; locationIds?: string[]; registerIds?: string[] };
  return {
    audit: auditContextOf(request, session.user),
    userId: isValidId(session.user.id) ? session.user.id.toLowerCase() : null,
    name: session.user.name ?? session.user.email ?? null,
    scope: scopeOf({ isOwner: user.isOwner === true, locationIds: user.locationIds ?? [], registerIds: user.registerIds ?? [] }),
  };
}

export default defineModule({
  name: "digital",
  contracts: DIGITAL_CONTRACTS,
  register(app) {
    registerContractRoute(app, digitalProductListContract, async ({ query }) => {
      const page = pageOf(query.cursor);
      const result = await listDigitalProducts({ page, limit: query.limit, ...(query.search ? { search: query.search } : {}), ...(query.readiness ? { readiness: query.readiness } : {}) });
      return respond({ items: result.items, nextCursor: page * query.limit < result.total ? `p${page + 1}` : null, lowPools: result.lowPools }, NO_STORE);
    });
    registerContractRoute(app, digitalProductGetContract, async ({ params }) => respond(await readDigitalItem(params.productId), NO_STORE));
    registerContractRoute(app, digitalProductSaveContract, async ({ request, params, body }) => {
      const { channels, file, ...rest } = body;
      return saveDigitalItem(params.productId, { ...rest, ...(channels ? { channels } : {}), ...(file !== undefined ? { file } : {}) }, await actorOf(request));
    });
    registerContractRoute(app, digitalSecretRollContract, async ({ request, params }) => rollProviderSecret(params.productId, await actorOf(request)));
    registerContractRoute(app, digitalProviderTestContract, async ({ request, params }) => testProvider(params.productId, await actorOf(request)));

    registerContractRoute(app, poolListContract, async () => respond({ items: await listPools() }, NO_STORE));
    registerContractRoute(app, poolGetContract, async ({ params }) => respond(await readPool(params.id), NO_STORE));
    registerContractRoute(app, poolCreateContract, async ({ request, body }) => respond(await createPool(body, await actorOf(request)), { status: 201 }));
    registerContractRoute(app, poolUpdateContract, async ({ request, params, body }) => updatePool(params.id, body, await actorOf(request)));
    registerContractRoute(app, poolCodesContract, async ({ params, query }) => {
      const page = pageOf(query.cursor);
      const result = await listCodes(params.id, { page, limit: query.limit, ...(query.status ? { status: query.status } : {}) });
      return respond({ items: result.items, nextCursor: page * query.limit < result.total ? `p${page + 1}` : null, statusCounts: result.statusCounts }, NO_STORE);
    });
    registerContractRoute(app, poolImportsContract, async ({ params }) => respond({ items: await listImports(params.id) }, NO_STORE));
    registerContractRoute(app, poolImportContract, async ({ request, params, body }) =>
      importCodes(
        params.id,
        {
          text: body.text,
          fileName: body.fileName ?? null,
          batchRef: body.batchRef ?? null,
          dryRun: body.dryRun ?? false,
          // BT T4 (D-762): the batch's supplier and cost.
          supplierId: body.supplierId ?? null,
          currency: body.currency ?? null,
          unitCost: body.unitCost ?? null,
          exchangeRate: body.exchangeRate ?? null,
        },
        await actorOf(request),
      ),
    );
    registerContractRoute(app, poolVoidContract, async ({ request, params, body }) => voidCodes(params.id, body.ids, await actorOf(request)));

    registerContractRoute(app, fulfilmentLogContract, async ({ query }) => {
      const page = pageOf(query.cursor);
      const result = await listFulfilmentLog({ page, limit: query.limit, ...(query.search ? { search: query.search } : {}), ...(query.status ? { status: query.status } : {}), ...(query.range ? { range: query.range } : {}), ...(query.productId ? { productId: query.productId } : {}) });
      return respond({ items: result.items, nextCursor: page * query.limit < result.total ? `p${page + 1}` : null, counts: result.counts, chart: result.chart }, NO_STORE);
    });
    registerContractRoute(app, fulfilmentGetContract, async ({ params }) => respond(await readLogDetail(params.id), NO_STORE));
    registerContractRoute(app, fulfilmentResendContract, async ({ request, params }) => {
      await resendFulfilment(params.id, await actorOf(request));
      return { ok: true as const };
    });

    // BT T2 Digital Goods (D-772): the review rule (type-only feature digital.review) and the queue (digital.approve).
    registerContractRoute(app, reviewRulesGetContract, async () => respond(await readReviewRules(), NO_STORE));
    registerContractRoute(app, reviewRulesSaveContract, async ({ request, body }) => saveReviewRules({ holdOver: body.holdOver, holdFirstOrder: body.holdFirstOrder }, await actorOf(request)));
    registerContractRoute(app, reviewQueueContract, async () => respond(await listReviewQueue(), NO_STORE));
    registerContractRoute(app, reviewApproveContract, async ({ request, params, body }) => {
      const result = await approveHeldOrder(params.saleId, { note: body.note ?? null }, await actorOf(request));
      return { approved: result.approved };
    });
    registerContractRoute(app, reviewRejectContract, async ({ request, params, body }) => {
      const result = await rejectHeldOrder(params.saleId, { note: body.note }, await actorOf(request));
      return { rejected: result.rejected };
    });
    // BT T3 Digital Goods (D-773): customers blocked from digital items (digital.approve, type-only feature digital.review).
    registerContractRoute(app, customerBlocksContract, async ({ query }) => respond(await listCustomerBlocks(query.customerId ? { customerId: query.customerId } : {}), NO_STORE));
    registerContractRoute(app, customerBlockAddContract, async ({ request, body }) => respond(await blockCustomer({ customerId: body.customerId, reason: body.reason }, await actorOf(request)), { status: 201 }));
    registerContractRoute(app, customerBlockLiftContract, async ({ request, params, body }) => liftCustomerBlock(params.id, { note: body.note ?? null }, await actorOf(request)));

    // BT T4 Digital Goods (D-762): the margin report (digital.goods, digital.manage).
    registerContractRoute(app, marginReportContract, async ({ query }) =>
      respond(await digitalMarginReport({ from: query.fromDay, to: query.toDay, by: query.by, productId: query.productId ?? null, supplierId: query.supplierId ?? null }).then(({ from, to, ...rest }) => ({ fromDay: from, toDay: to, ...rest })), NO_STORE),
    );
    // BT T5 Digital Goods (D-762): replacement and supplier claims (digital.claims, type-only feature digital.review).
    registerContractRoute(app, replaceCodeContract, async ({ request, params, body }) => replaceDefectiveCode(params.id, { reason: body.reason, idempotencyKey: body.idempotencyKey }, await actorOf(request)));
    registerContractRoute(app, replacementsContract, async ({ query }) => respond({ replacements: await listReplacements({ ...(query.saleId ? { saleId: query.saleId } : {}), ...(query.fulfilmentId ? { fulfilmentId: query.fulfilmentId } : {}) }) }, NO_STORE));
    registerContractRoute(app, claimsContract, async ({ query }) => respond({ claims: await listClaims({ ...(query.status ? { status: query.status } : {}), ...(query.supplierId ? { supplierId: query.supplierId } : {}) }) }, NO_STORE));
    registerContractRoute(app, claimReconciliationContract, async () => respond(await claimReconciliation(), NO_STORE));
    registerContractRoute(app, claimGetContract, async ({ params }) => respond(await getClaim(params.id), NO_STORE));
    registerContractRoute(app, claimOpenContract, async ({ request, body }) =>
      respond(await openClaim({ importId: body.importId, codeIds: body.codeIds, amount: body.amount ?? null, note: body.note ?? null, idempotencyKey: body.idempotencyKey ?? null }, await actorOf(request)), { status: 201 }),
    );
    registerContractRoute(app, claimRecoverContract, async ({ request, params, body }) =>
      recordClaimRecovery(
        params.id,
        body.kind === "codes"
          ? { kind: "codes", text: body.text, fileName: body.fileName ?? null, batchRef: body.batchRef ?? null, idempotencyKey: body.idempotencyKey }
          : { kind: "money", amount: body.amount, locationId: body.locationId, accountId: body.accountId ?? null, method: body.method ?? null, reference: body.reference ?? null, note: body.note ?? null, receivedAt: body.receivedOn ? new Date(`${body.receivedOn}T00:00:00.000Z`) : null, idempotencyKey: body.idempotencyKey },
        await claimActorOf(request),
      ),
    );
    registerContractRoute(app, claimRejectContract, async ({ request, params, body }) => rejectClaim(params.id, { reason: body.reason }, await actorOf(request)));

    // ── The customer's link ──
    registerContractRoute(app, publicDownloadGetContract, async ({ request, params }) => {
      if (!request.scope?.tenant) throw new NotFoundError("Download");
      return respond(await readDownload(params.token), { headers: { "cache-control": "no-store", "referrer-policy": "no-referrer", "x-robots-tag": "noindex" } });
    });
    registerContractRoute(app, publicDownloadCountContract, async ({ request, params }) => {
      if (!request.scope?.tenant) throw new NotFoundError("Download");
      return respond(await recordDownload(params.token), { headers: { "cache-control": "no-store", "referrer-policy": "no-referrer" } });
    });
  },
});
