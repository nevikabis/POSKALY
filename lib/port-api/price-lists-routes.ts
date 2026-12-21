import type { PortRequest as FastifyRequest } from "@/lib/restaurant/api/router";
import {
  PRICE_LISTS_CONTRACTS,
  priceListAssignContract,
  priceListBulkItemsContract,
  priceListCheckContract,
  priceListCreateContract,
  priceListDuplicateContract,
  priceListGetContract,
  priceListItemsContract,
  priceListListContract,
  priceListOfProductContract,
  priceListRemoveItemsContract,
  priceListSaveItemsContract,
  priceListStatusContract,
  priceListUpdateContract,
  supplierItemAddContract,
  supplierItemLineHintsContract,
  supplierItemListContract,
  supplierItemPreferredContract,
  supplierItemRemoveContract,
  supplierItemUpdateContract,
} from "@/lib/contracts/wave2";
import { registerContractRoute, respond } from "@/lib/restaurant/api/router";
import { hasPermission } from "@/lib/access/permissions";
import { API_CACHE_CONTROL } from "@/lib/http-cache-policy";
import { isValidId } from "@/lib/ids";
import {
  bulkChangePriceListItems,
  checkPrice,
  createPriceList,
  duplicatePriceList,
  listPriceListItems,
  listPriceLists,
  priceListTiersOfProduct,
  readPriceList,
  removePriceListItems,
  savePriceListItems,
  setPriceListAssignments,
  setPriceListStatus,
  updatePriceList,
  type PriceListActor,
} from "@/lib/price-lists/price-list-store";
import {
  addSupplierItem,
  listSupplierItems,
  purchaseLineHints,
  removeSupplierItem,
  setSupplierItemPreferred,
  updateSupplierItem,
  type SupplierItemActor,
} from "@/lib/suppliers/supplier-items";
import { auditContextOf, memberSession } from "@/lib/restaurant/api/access";
import { defineModule } from "@/lib/restaurant/api/router";

/**
 * CG3 W2-T4 (Q39): price lists (Products → Price lists, a product's Quantity prices card) and the supplier catalogue (a
 * supplier's Catalogue tab, the purchase order picker). HTTP only: the services are core's
 * (`@posify/core/price-lists/price-list-store`, `@posify/core/suppliers/supplier-items`). The contract gate has checked the
 * member, the key and the plan feature (`price_lists.view|manage`, `suppliers.view|edit`); costs go only to a member who
 * holds `products.view_cost`.
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;

/** The list's cursor: the next page's number. */
const pageOf = (cursor: string | undefined) => {
  const page = cursor && /^p\d{1,6}$/.test(cursor) ? Number(cursor.slice(1)) : 1;
  return page > 0 ? page : 1;
};

async function actorOf(request: FastifyRequest): Promise<PriceListActor & SupplierItemActor> {
  const session = await memberSession(request);
  return { audit: auditContextOf(request, session.user), userId: isValidId(session.user.id) ? session.user.id.toLowerCase() : null };
}

async function canViewCostOf(request: FastifyRequest): Promise<boolean> {
  const session = await memberSession(request);
  return session.user.isOwner === true || hasPermission(session.user.permissions, "products.view_cost");
}

export default defineModule({
  name: "price-lists",
  contracts: PRICE_LISTS_CONTRACTS,
  register(app) {
    registerContractRoute(app, priceListListContract, async ({ query }) => {
      const page = pageOf(query.cursor);
      const result = await listPriceLists({ tab: query.tab, page, limit: query.limit, ...(query.search ? { search: query.search } : {}), ...(query.kind ? { kind: query.kind } : {}), ...(query.currency ? { currency: query.currency } : {}) });
      return respond({ items: result.items, nextCursor: page * query.limit < result.total ? `p${page + 1}` : null, counts: result.counts }, NO_STORE);
    });
    registerContractRoute(app, priceListOfProductContract, async ({ params }) => respond({ lists: await priceListTiersOfProduct(params.id) }, NO_STORE));
    registerContractRoute(app, priceListCheckContract, async ({ body }) => respond(await checkPrice(body), NO_STORE));
    registerContractRoute(app, priceListGetContract, async ({ params }) => respond(await readPriceList(params.id), NO_STORE));
    registerContractRoute(app, priceListCreateContract, async ({ request, body }) => respond(await createPriceList(body, await actorOf(request)), { status: 201 }));
    registerContractRoute(app, priceListUpdateContract, async ({ request, params, body }) => updatePriceList(params.id, body, await actorOf(request)));
    registerContractRoute(app, priceListStatusContract, async ({ request, params, body }) => setPriceListStatus(params.id, body, await actorOf(request)));
    registerContractRoute(app, priceListDuplicateContract, async ({ request, params, body }) => respond(await duplicatePriceList(params.id, body, await actorOf(request)), { status: 201 }));
    registerContractRoute(app, priceListAssignContract, async ({ request, params, body }) => setPriceListAssignments(params.id, body, await actorOf(request)));
    registerContractRoute(app, priceListItemsContract, async ({ params, query }) => {
      const page = pageOf(query.cursor);
      const result = await listPriceListItems(params.id, { page, limit: query.limit, hasTiers: query.hasTiers, ...(query.search ? { search: query.search } : {}), ...(query.categoryId ? { categoryId: query.categoryId } : {}) });
      return respond({ items: result.items, nextCursor: page * query.limit < result.total ? `p${page + 1}` : null }, NO_STORE);
    });
    registerContractRoute(app, priceListSaveItemsContract, async ({ request, params, body }) => savePriceListItems(params.id, body, await actorOf(request)));
    registerContractRoute(app, priceListBulkItemsContract, async ({ request, params, body }) => bulkChangePriceListItems(params.id, body, await actorOf(request)));
    registerContractRoute(app, priceListRemoveItemsContract, async ({ request, params, body }) => removePriceListItems(params.id, body, await actorOf(request)));

    registerContractRoute(app, supplierItemListContract, async ({ request, params, query }) => {
      const page = pageOf(query.cursor);
      const result = await listSupplierItems(params.id, { page, limit: query.limit, preferredOnly: query.preferredOnly, canViewCost: await canViewCostOf(request), ...(query.search ? { search: query.search } : {}) });
      return respond({ items: result.items, nextCursor: page * query.limit < result.total ? `p${page + 1}` : null }, NO_STORE);
    });
    registerContractRoute(app, supplierItemAddContract, async ({ request, params, body }) =>
      respond(await addSupplierItem(params.id, body, await actorOf(request), { canViewCost: await canViewCostOf(request) }), { status: 201 }),
    );
    registerContractRoute(app, supplierItemUpdateContract, async ({ request, params, body }) => updateSupplierItem(params.id, body, await actorOf(request), { canViewCost: await canViewCostOf(request) }));
    registerContractRoute(app, supplierItemPreferredContract, async ({ request, params, body }) => setSupplierItemPreferred(params.id, body, await actorOf(request), { canViewCost: await canViewCostOf(request) }));
    registerContractRoute(app, supplierItemRemoveContract, async ({ request, params }) => removeSupplierItem(params.id, await actorOf(request)));
    registerContractRoute(app, supplierItemLineHintsContract, async ({ request, params, body }) =>
      respond({ lines: await purchaseLineHints(params.id, body.lines, { canViewCost: await canViewCostOf(request) }) }, NO_STORE),
    );
  },
});
