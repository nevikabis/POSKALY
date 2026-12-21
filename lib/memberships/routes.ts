import type { PortRequest as FastifyRequest } from "@/lib/port-shims/contract-routes";
import {
  MEMBERSHIPS_CONTRACTS,
  customerHoldingsContract,
  holdingCancelContract,
  holdingExtendContract,
  holdingGetContract,
  holdingListContract,
  holdingPauseContract,
  holdingRemindContract,
  holdingResumeContract,
  membershipPlanCreateContract,
  membershipPlanGetContract,
  membershipPlanListContract,
  membershipPlanSaleContract,
  membershipPlanUpdateContract,
} from "@/lib/memberships/contracts";
import { registerContractRoute, respond } from "@/lib/port-shims/contract-routes";
import { API_CACHE_CONTROL } from "@/lib/port-shims/contract-routes";
import { isValidId } from "@/lib/ids";
import { cancelHolding, extendHolding, holdingsOfCustomer, listHoldings, pauseHolding, readHolding, remindHoldings } from "@/lib/memberships/holding-store";
import { createPlan, listPlans, readPlan, setPlanSale, updatePlan, type PlanActor } from "@/lib/memberships/plan-store";
import { auditContextOf, memberSession } from "@/lib/port-shims/contract-routes";
import { defineModule } from "@/lib/port-shims/contract-routes";

/**
 * CG3 W3-T6 (Q46, D-526): memberships and prepaid packages (Customers → Memberships and packages, a customer's card, the till's
 * sheet). HTTP only: the services are core's (`@posify/core/memberships/*`). The contract gate has checked the member, the key,
 * the plan feature `memberships` and the permission (`memberships.view`, `memberships.sell` for the till, `memberships.manage`
 * to change). Using a package is taken with the sale (memberships/sale-hooks.ts), not through a route here.
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;

/** The list's cursor: the next page's number. */
const pageOf = (cursor: string | undefined) => {
  const page = cursor && /^p\d{1,6}$/.test(cursor) ? Number(cursor.slice(1)) : 1;
  return page > 0 ? page : 1;
};

async function actorOf(request: FastifyRequest): Promise<PlanActor> {
  const session = await memberSession(request);
  return { audit: auditContextOf(request, session.user), userId: isValidId(session.user.id) ? session.user.id.toLowerCase() : null };
}

export default defineModule({
  name: "memberships",
  contracts: MEMBERSHIPS_CONTRACTS,
  register(app) {
    registerContractRoute(app, membershipPlanListContract, async ({ query }) => {
      const page = pageOf(query.cursor);
      const result = await listPlans({ page, limit: query.limit, ...(query.kind ? { kind: query.kind } : {}), ...(query.status ? { status: query.status } : {}), ...(query.search ? { search: query.search } : {}) });
      return respond({ items: result.items, nextCursor: page * query.limit < result.total ? `p${page + 1}` : null }, NO_STORE);
    });
    registerContractRoute(app, membershipPlanGetContract, async ({ params }) => respond(await readPlan(params.id), NO_STORE));
    registerContractRoute(app, membershipPlanCreateContract, async ({ request, body }) => respond(await createPlan(body, await actorOf(request)), { status: 201 }));
    registerContractRoute(app, membershipPlanUpdateContract, async ({ request, params, body }) => updatePlan(params.id, body, await actorOf(request)));
    registerContractRoute(app, membershipPlanSaleContract, async ({ request, params, body }) => setPlanSale(params.id, body, await actorOf(request)));

    registerContractRoute(app, holdingListContract, async ({ query }) => {
      const page = pageOf(query.cursor);
      const result = await listHoldings({
        tab: query.tab,
        page,
        limit: query.limit,
        ...(query.kind ? { kind: query.kind } : {}),
        ...(query.status ? { status: query.status } : {}),
        ...(query.planId ? { planId: query.planId } : {}),
        ...(query.customerId ? { customerId: query.customerId } : {}),
        ...(query.search ? { search: query.search } : {}),
      });
      return respond({ items: result.items, nextCursor: page * query.limit < result.total ? `p${page + 1}` : null, endingSoon: result.endingSoon }, NO_STORE);
    });
    registerContractRoute(app, holdingRemindContract, async ({ request, body }) => remindHoldings(body.ids, await actorOf(request)));
    registerContractRoute(app, holdingGetContract, async ({ params }) => respond(await readHolding(params.id), NO_STORE));
    registerContractRoute(app, holdingExtendContract, async ({ request, params, body }) => extendHolding(params.id, body, await actorOf(request)));
    registerContractRoute(app, holdingPauseContract, async ({ request, params, body }) => pauseHolding(params.id, false, await actorOf(request), body ?? undefined));
    registerContractRoute(app, holdingResumeContract, async ({ request, params }) => pauseHolding(params.id, true, await actorOf(request)));
    registerContractRoute(app, holdingCancelContract, async ({ request, params, body }) => cancelHolding(params.id, body, await actorOf(request)));
    registerContractRoute(app, customerHoldingsContract, async ({ params, query }) =>
      respond(
        {
          holdings: await holdingsOfCustomer(params.id, {
            includeEnded: query.includeEnded,
            ...(query.productId ? { cover: { productId: query.productId, variantId: query.variantId ?? null, uses: query.uses ?? 1 } } : {}),
          }),
        },
        NO_STORE,
      ),
    );
  },
});
