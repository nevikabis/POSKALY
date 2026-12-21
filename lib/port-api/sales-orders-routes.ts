import type { PortRequest as FastifyRequest } from "@/lib/restaurant/api/router";
import {
  SALES_ORDERS_CONTRACTS,
  deliveryCancelContract,
  deliveryCreateContract,
  deliveryDispatchContract,
  deliveryGetContract,
  deliveryListContract,
  deliveryMarkDeliveredContract,
  placeOptionsContract,
  salesOrderBackordersContract,
  salesOrderCancelContract,
  salesOrderCloseContract,
  salesOrderConfirmContract,
  salesOrderCreateContract,
  salesOrderDeliveryOptionsContract,
  salesOrderCustomersContract,
  salesOrderDuplicateContract,
  salesOrderFormContract,
  salesOrderFromQuotationContract,
  salesOrderPreviewContract,
  salesOrderProductsContract,
  salesOrderGetContract,
  salesOrderInvoiceContract,
  salesOrderListContract,
  salesOrderReleaseContract,
  salesOrderUpdateContract,
} from "@/lib/contracts/wave2";
import { registerContractRoute, respond } from "@/lib/restaurant/api/router";
import { hasPermission } from "@/lib/access/permissions";
import { scopeOf } from "@/lib/access/scope";
import { API_CACHE_CONTROL } from "@/lib/http-cache-policy";
import { isValidId } from "@/lib/ids";
import { cancelDelivery, createDelivery, dispatchDelivery, markDelivered } from "@/lib/sales-orders/delivery-store";
import { orderFormOptions, previewSalesOrder, searchOrderCustomers, searchOrderProducts } from "@/lib/sales-orders/order-form";
import { deliveryOptions, listBackorders, listDeliveries, listSalesOrders, readDelivery, readSalesOrder } from "@/lib/sales-orders/order-read";
import { invoiceSalesOrder } from "@/lib/sales-orders/order-invoices";
import {
  cancelSalesOrder,
  closeSalesOrder,
  confirmSalesOrder,
  convertQuotationToOrder,
  createSalesOrder,
  duplicateSalesOrder,
  releaseSalesOrderReservations,
  updateSalesOrder,
} from "@/lib/sales-orders/order-store";
import { placeOptions } from "@/lib/sales-orders/order-support";
import { auditContextOf, memberSession, principalOf, tillActor } from "@/lib/restaurant/api/access";
import { defineModule } from "@/lib/restaurant/api/router";

/**
 * CG3 W3-T9 (G6.2, G6.3, G6.6, G6.7, G6.9, G16.3): sales orders, their deliveries and invoices, back-orders, warehouses
 * with zones and bins, the places a document can be delivered to, and the account-rep commission line. HTTP only: the
 * services are core's (`@posify/core/sales-orders/*`). The contract gate has checked the member, the key, the plan
 * feature and the permission; a branch outside the member's scope answers 404 from the service.
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;

/** The list's cursor: the next page's number. */
const pageOf = (cursor: string | undefined) => {
  const page = cursor && /^p\d{1,6}$/.test(cursor) ? Number(cursor.slice(1)) : 1;
  return page > 0 ? page : 1;
};

type Session = Awaited<ReturnType<typeof memberSession>>;

/** The branches a member's orders are read and written at (the Owner, and a member with none named, work at every branch). */
function scopeIds(session: Session): readonly string[] | null {
  return scopeOf({ isOwner: session.user.isOwner === true, locationIds: session.user.locationIds ?? [], registerIds: session.user.registerIds ?? [] }).locationIds;
}

async function actorOf(request: FastifyRequest) {
  // CG3 W4-J2 (W4-T13): a rider on a paired phone (an operator token) dispatches, confirms and cancels a delivery with their own
  // rights and branches (only `deliveries.dispatch|markDelivered|cancel` accept the token).
  if ((principalOf(request).kind as string) === "operator") {
    const till = await tillActor(request, { posAccess: false });
    const { operator } = till;
    return {
      audit: till.audit,
      userId: isValidId(operator.id) ? operator.id.toLowerCase() : null,
      permissions: operator.permissions,
      locationIds: scopeOf({ isOwner: operator.isOwner === true, locationIds: operator.locationIds ?? [], registerIds: operator.registerIds ?? [] }).locationIds,
    };
  }
  const session = await memberSession(request);
  return {
    audit: auditContextOf(request, session.user),
    userId: isValidId(session.user.id) ? session.user.id.toLowerCase() : null,
    permissions: session.user.permissions,
    locationIds: scopeIds(session),
  };
}

/** The actor a credit sale runs under: the member as the till's operator, as quotation conversion builds it. */
async function saleActorOf(request: FastifyRequest) {
  const session = await memberSession(request);
  return {
    ...(await actorOf(request)),
    sessionUserId: session.user.id,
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
  };
}

async function canViewCostOf(request: FastifyRequest): Promise<boolean> {
  const session = await memberSession(request);
  return session.user.isOwner === true || hasPermission(session.user.permissions, "products.view_cost");
}

async function scopeOfRequest(request: FastifyRequest) {
  return { locationIds: scopeIds(await memberSession(request)) };
}

export default defineModule({
  name: "sales-orders",
  contracts: SALES_ORDERS_CONTRACTS,
  register(app) {
    // The order form's reads.
    registerContractRoute(app, salesOrderFormContract, async ({ request }) => respond(await orderFormOptions(await scopeOfRequest(request)), NO_STORE));
    registerContractRoute(app, salesOrderCustomersContract, async ({ query }) => respond({ items: await searchOrderCustomers(query.q, query.limit) }, NO_STORE));
    registerContractRoute(app, salesOrderProductsContract, async ({ query }) => respond({ items: await searchOrderProducts(query.q, query.limit) }, NO_STORE));
    registerContractRoute(app, salesOrderPreviewContract, async ({ request, body }) => respond(await previewSalesOrder(body, await actorOf(request)), NO_STORE));

    // Sales orders.
    registerContractRoute(app, salesOrderListContract, async ({ request, query }) => {
      const page = pageOf(query.cursor);
      const result = await listSalesOrders({ ...query, page }, await scopeOfRequest(request));
      return respond({ items: result.items, nextCursor: page * query.limit < result.total ? `p${page + 1}` : null, counts: result.counts }, NO_STORE);
    });
    registerContractRoute(app, salesOrderFromQuotationContract, async ({ request, params, body }) => {
      const made = await convertQuotationToOrder(params.id, body, await actorOf(request));
      return respond(made, { status: made.replayed ? 200 : 201 });
    });
    registerContractRoute(app, salesOrderGetContract, async ({ request, params }) => respond(await readSalesOrder(params.id, await scopeOfRequest(request)), NO_STORE));
    registerContractRoute(app, salesOrderCreateContract, async ({ request, body }) => {
      const made = await createSalesOrder(body, await actorOf(request));
      return respond(made, { status: made.replayed ? 200 : 201 });
    });
    registerContractRoute(app, salesOrderUpdateContract, async ({ request, params, body }) => updateSalesOrder(params.id, body, await actorOf(request)));
    registerContractRoute(app, salesOrderConfirmContract, async ({ request, params, body }) => confirmSalesOrder(params.id, body, await actorOf(request)));
    registerContractRoute(app, salesOrderCloseContract, async ({ request, params, body }) => closeSalesOrder(params.id, body, await actorOf(request)));
    registerContractRoute(app, salesOrderCancelContract, async ({ request, params, body }) => cancelSalesOrder(params.id, body, await actorOf(request)));
    registerContractRoute(app, salesOrderReleaseContract, async ({ request, params }) => releaseSalesOrderReservations(params.id, await actorOf(request)));
    registerContractRoute(app, salesOrderDuplicateContract, async ({ request, params }) => respond(await duplicateSalesOrder(params.id, await actorOf(request)), { status: 201 }));
    registerContractRoute(app, salesOrderDeliveryOptionsContract, async ({ request, params }) => respond(await deliveryOptions(params.id, await scopeOfRequest(request)), NO_STORE));
    registerContractRoute(app, salesOrderInvoiceContract, async ({ request, params, body }) => respond(await invoiceSalesOrder(params.id, body, await saleActorOf(request)), { status: 201 }));
    registerContractRoute(app, salesOrderBackordersContract, async ({ request, query }) => respond(await listBackorders(query, await scopeOfRequest(request)), NO_STORE));

    // Deliveries.
    registerContractRoute(app, deliveryCreateContract, async ({ request, params, body }) => {
      const made = await createDelivery(params.id, body, await actorOf(request));
      return respond(made, { status: made.replayed ? 200 : 201 });
    });
    registerContractRoute(app, deliveryListContract, async ({ request, query }) => {
      const page = pageOf(query.cursor);
      const rows = await listDeliveries({ status: query.status, orderId: query.orderId, search: query.search, limit: query.limit + 1, pageSize: query.limit, page }, await scopeOfRequest(request));
      return respond({ items: rows.slice(0, query.limit), nextCursor: rows.length > query.limit ? `p${page + 1}` : null }, NO_STORE);
    });
    registerContractRoute(app, deliveryGetContract, async ({ request, params }) => respond(await readDelivery(params.id, await scopeOfRequest(request)), NO_STORE));
    registerContractRoute(app, deliveryDispatchContract, async ({ request, params, body }) => dispatchDelivery(params.id, body, await actorOf(request)));
    registerContractRoute(app, deliveryMarkDeliveredContract, async ({ request, params, body }) => markDelivered(params.id, body, await actorOf(request)));
    registerContractRoute(app, deliveryCancelContract, async ({ request, params }) => cancelDelivery(params.id, await actorOf(request)));

    // BT port: posmic's warehouses, zones and bins are not ported.
    registerContractRoute(app, placeOptionsContract, async ({ request }) => respond({ items: await placeOptions(await scopeOfRequest(request)) }, NO_STORE));

  },
});
