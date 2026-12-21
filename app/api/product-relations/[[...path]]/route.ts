import { PRODUCT_RELATIONS_CONTRACTS } from "@/lib/contracts/product-relations";
import { contractRouter } from "@/lib/contracts/next-router";
import { addPartNumber, addRelation, lookupPartNumber, readRelations, voidPartNumber, voidRelation } from "@/lib/product-relations/product-relations";

/** BT port wave 1 (posmic apps/api/src/modules/product-relations): compatible, superseding and alternate products, part numbers. Open to every type, as in posmic. */
export const { GET, POST, PUT, PATCH, DELETE } = contractRouter({
  area: "product-relations",
  feature: null,
  contracts: PRODUCT_RELATIONS_CONTRACTS,
  handlers: {
    "productRelations.lookup": ({ query }) => lookupPartNumber({ number: query.number, locationId: query.locationId ?? null }),
    "productRelations.get": ({ params, query }) => readRelations(params.productId, { locationId: query.locationId ?? null }),
    "productRelations.add": ({ body, session }) => addRelation(body, { userId: session.user.id }),
    "productRelations.void": ({ params, session }) => voidRelation(params.id, { userId: session.user.id }),
    "productRelations.partNumbers.add": ({ params, body }) => addPartNumber(params.productId, body),
    "productRelations.partNumbers.void": ({ params }) => voidPartNumber(params.id),
  },
});
