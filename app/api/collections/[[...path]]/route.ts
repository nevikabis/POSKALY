import { scopeOf } from "@/lib/access/scope";
import { createCollection, listCollections, makeCollectionOffer, readCollection, updateCollection } from "@/lib/collections/collections";
import { COLLECTIONS_CONTRACTS } from "@/lib/contracts/collections";
import { contractRouter } from "@/lib/contracts/next-router";

/** BT port wave 1 (posmic apps/api/src/modules/collections): seasons and collections, the shared `collection` switch. */
export const { GET, POST, PUT, PATCH, DELETE } = contractRouter({
  area: "collections",
  feature: "collection",
  contracts: COLLECTIONS_CONTRACTS,
  handlers: {
    "collections.list": ({ query }) => listCollections({ status: query.status ?? null }),
    "collections.create": ({ body }) => createCollection(body),
    "collections.get": ({ params }) => readCollection(params.id),
    "collections.update": ({ params, body }) => updateCollection(params.id, body),
    "collections.offer": ({ params, body, session }) =>
      makeCollectionOffer(params.id, body, { userId: session.user.id }, { locationIds: scopeOf(session.user).locationIds ? [...scopeOf(session.user).locationIds!] : null }),
  },
});
