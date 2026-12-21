import { FASHION_CONTRACTS } from "@/lib/contracts/fashion";
import { contractRouter } from "@/lib/contracts/next-router";
import { createSizeChart, listSizeCharts, readSizeChart, sizeChartForProduct, updateSizeChart } from "@/lib/fashion/size-charts";
import { FASHION_SIZING } from "@/lib/fashion/size-scale";
import { readStyleAttributes, saveStyleAttributes } from "@/lib/fashion/style-attributes";
import { distributeStyle, readStyle } from "@/lib/fashion/styles";
import { requestKeyOf } from "@/lib/purchasing/purchasing-actor";

/** BT port wave 1 (posmic apps/api/src/modules/fashion): styles, size charts and style attributes, a fashion shop only. */
export const { GET, POST, PUT, PATCH, DELETE } = contractRouter({
  area: "fashion",
  feature: FASHION_SIZING,
  contracts: FASHION_CONTRACTS,
  handlers: {
    "fashion.styles.get": ({ params, query, viewer }) =>
      readStyle(params.id, { locationId: query.locationId ?? null, forPurchase: query.forPurchase !== undefined }, viewer),
    "fashion.distributions.create": ({ request, body, actor }) =>
      distributeStyle(body, actor, requestKeyOf(actor.userId, request.headers.get("idempotency-key")) ?? null),
    "fashion.sizeCharts.list": ({ query }) => listSizeCharts({ status: query.status ?? null }),
    "fashion.sizeCharts.create": ({ body }) => createSizeChart(body),
    "fashion.sizeCharts.get": ({ params }) => readSizeChart(params.id),
    "fashion.sizeCharts.update": ({ params, body }) => updateSizeChart(params.id, body),
    "fashion.styles.attributes.get": ({ params }) => readStyleAttributes(params.id),
    "fashion.styles.attributes.set": ({ params, body }) => saveStyleAttributes(params.id, body),
    "fashion.products.sizeChart": ({ params }) => sizeChartForProduct(params.id),
  },
});
