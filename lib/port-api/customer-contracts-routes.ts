import type { PortRequest as FastifyRequest } from "@/lib/restaurant/api/router";
import {
  CUSTOMER_CONTRACTS_CONTRACTS,
  customerContractAssignContract,
  customerContractCreateContract,
  customerContractGetContract,
  customerContractItemsContract,
  customerContractListContract,
  customerContractsOfCustomerContract,
  customerContractStatusContract,
  customerContractUnassignContract,
  customerContractUpdateContract,
} from "@/lib/contracts/wave3";
import { registerContractRoute, respond } from "@/lib/restaurant/api/router";
import { API_CACHE_CONTROL } from "@/lib/http-cache-policy";
import {
  assignContractCustomers,
  contractItemOptions,
  contractsOfCustomer,
  createContract,
  listContracts,
  readContract,
  removeContractCustomer,
  setContractStatus,
  updateContract,
  type ContractActor,
} from "@/lib/customers/contracts/contract-store";
import { isValidId } from "@/lib/ids";
import { auditContextOf, memberSession } from "@/lib/restaurant/api/access";
import { defineModule } from "@/lib/restaurant/api/router";

/**
 * CG-43 (D-496): customer contract prices (Customers → Contracts, a customer's page). HTTP only: the services are core's
 * (`@posify/core/customers/contracts/contract-store`). The contract gate has checked the member and the key
 * (`customers.view` to read, `customers.contracts` to write).
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;

/** The list's cursor: the next page's number. */
const pageOf = (cursor: string | undefined) => {
  const page = cursor && /^p\d{1,6}$/.test(cursor) ? Number(cursor.slice(1)) : 1;
  return page > 0 ? page : 1;
};

async function actorOf(request: FastifyRequest): Promise<ContractActor> {
  const session = await memberSession(request);
  return { audit: auditContextOf(request, session.user), userId: isValidId(session.user.id) ? session.user.id.toLowerCase() : null };
}

export default defineModule({
  name: "customer-contracts",
  contracts: CUSTOMER_CONTRACTS_CONTRACTS,
  register(app) {
    registerContractRoute(app, customerContractListContract, async ({ query }) => {
      const page = pageOf(query.cursor);
      const result = await listContracts({ page, limit: query.limit, status: query.status, ...(query.search ? { search: query.search } : {}), ...(query.customerId ? { customerId: query.customerId } : {}) });
      return respond({ items: result.items, nextCursor: page * query.limit < result.total ? `p${page + 1}` : null }, NO_STORE);
    });
    registerContractRoute(app, customerContractItemsContract, async ({ query }) => respond({ products: await contractItemOptions(query.q ?? null) }, NO_STORE));
    registerContractRoute(app, customerContractGetContract, async ({ params }) => respond(await readContract(params.id), NO_STORE));
    registerContractRoute(app, customerContractCreateContract, async ({ request, body }) => respond(await createContract(body, await actorOf(request)), { status: 201 }));
    registerContractRoute(app, customerContractUpdateContract, async ({ request, params, body }) => updateContract(params.id, body, await actorOf(request)));
    registerContractRoute(app, customerContractStatusContract, async ({ request, params, body }) => setContractStatus(params.id, body, await actorOf(request)));
    registerContractRoute(app, customerContractAssignContract, async ({ request, params, body }) => assignContractCustomers(params.id, body, await actorOf(request)));
    registerContractRoute(app, customerContractUnassignContract, async ({ request, params, body }) => removeContractCustomer(params.id, params.customerId, body, await actorOf(request)));
    registerContractRoute(app, customerContractsOfCustomerContract, async ({ params }) => respond({ contracts: await contractsOfCustomer(params.id) }, NO_STORE));
  },
});
