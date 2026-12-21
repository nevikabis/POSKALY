import type { PortRequest as FastifyRequest } from "@/lib/port-shims/contract-routes";
import { IDEMPOTENCY_KEY_HEADER } from "@/lib/api/idempotency";
import {
  CATERING_PRODUCTION_CONTRACTS,
  cateringProductionDayContract,
  cateringProductionEventContract,
  cateringProductionRequisitionContract,
  cateringProductionRunCloseContract,
  cateringProductionRunCreateContract,
  cateringProductionRunGetContract,
  cateringProductionRunIssueContract,
  cateringProductionRunsListContract,
  cateringProductionRunUpdateContract,
  cateringProductionRunVoidContract,
  cateringProductionStatusContract,
} from "@/lib/catering/contracts";
import { registerContractRoute, respond } from "@/lib/port-shims/contract-routes";
import type { CateringActor } from "@/lib/catering/catering-actor";
import { productionStatus } from "@/lib/catering/production/production-access";
import { eventProductionPlan, productionDay } from "@/lib/catering/production/production-plan";
import {
  closeProductionRun,
  createProductionRun,
  issueProductionRun,
  listProductionRuns,
  readProductionRun,
  updateProductionRun,
  voidProductionRun,
} from "@/lib/catering/production/production-runs";
import { requisitionFromShortages } from "@/lib/catering/production/shortage-requisition";
import { API_CACHE_CONTROL } from "@/lib/port-shims/contract-routes";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { auditContextOf, memberSession } from "@/lib/port-shims/contract-routes";
import { defineModule } from "@/lib/port-shims/contract-routes";

/**
 * BT Catering C3 (D-807; packages/contracts/src/routes/catering-production.ts): a catering business's production plan of a
 * day and of an event, the prep sheet, the shortage forecast and its one-click requisition, and the production runs (make,
 * change, issue, close with returns, void), under the `catering` module and the `catering.production` feature (the contract
 * gate). Each route calls a core service with the member's catering actor (C1's shape: operator, branches, audit context).
 * The Idempotency-Key header is the request key of a create and the issue key of an issue. HTTP only. Never cached.
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;

async function actorOf(request: FastifyRequest): Promise<CateringActor> {
  const session = await memberSession(request);
  const user = session.user;
  return {
    operator: { id: user.id, name: user.name?.trim() || user.email || "", isOwner: user.isOwner === true, permissions: user.permissions },
    scope: { locationIds: inventoryViewerOf(user).scope.locationIds },
    audit: auditContextOf(request, user),
  };
}

function keyOf(request: FastifyRequest): string {
  const raw = request.headers.get(IDEMPOTENCY_KEY_HEADER);
  return String((Array.isArray(raw) ? raw[0] : raw) ?? "").trim();
}

export default defineModule({
  name: "catering-production",
  contracts: CATERING_PRODUCTION_CONTRACTS,
  register(app) {
    // Open or closed (no inventory module), the requisition button, the write key.
    registerContractRoute(app, cateringProductionStatusContract, async ({ request }) => respond(await productionStatus(await actorOf(request)), NO_STORE));

    // Plans: a branch's day (with the prep sheet and the shortages) and an event's sessions.
    registerContractRoute(app, cateringProductionDayContract, async ({ request, query }) => respond(await productionDay(query, await actorOf(request)), NO_STORE));
    registerContractRoute(app, cateringProductionEventContract, async ({ request, params }) => respond(await eventProductionPlan(params.id, await actorOf(request)), NO_STORE));
    registerContractRoute(app, cateringProductionRequisitionContract, async ({ request, body }) =>
      respond(await requisitionFromShortages({ ...body, requestKey: keyOf(request) }, await actorOf(request)), { status: 201, ...NO_STORE }),
    );

    // Runs.
    registerContractRoute(app, cateringProductionRunsListContract, async ({ request, query }) => respond({ runs: await listProductionRuns(query, await actorOf(request)) }, NO_STORE));
    registerContractRoute(app, cateringProductionRunGetContract, async ({ request, params }) => respond(await readProductionRun(params.id, await actorOf(request)), NO_STORE));
    registerContractRoute(app, cateringProductionRunCreateContract, async ({ request, body }) => {
      const result = await createProductionRun({ sessionId: body.sessionId, locationId: body.locationId ?? null, note: body.note ?? null, requestKey: keyOf(request) }, await actorOf(request));
      return respond(result, { status: result.replayed ? 200 : 201, ...NO_STORE });
    });
    registerContractRoute(app, cateringProductionRunUpdateContract, async ({ request, params, body }) => respond(await updateProductionRun(params.id, body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, cateringProductionRunIssueContract, async ({ request, params, body }) =>
      respond(await issueProductionRun(params.id, { lines: body.lines ?? null, note: body.note ?? null, issueKey: keyOf(request) }, await actorOf(request)), NO_STORE),
    );
    registerContractRoute(app, cateringProductionRunCloseContract, async ({ request, params, body }) => respond(await closeProductionRun(params.id, body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, cateringProductionRunVoidContract, async ({ request, params, body }) => respond(await voidProductionRun(params.id, body, await actorOf(request)), NO_STORE));
  },
});
