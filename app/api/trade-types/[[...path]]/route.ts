import { TRADE_TYPE_CONTRACTS } from "@/lib/contracts/trade-types";
import { contractRouter } from "@/lib/contracts/next-router";
import { customersByTradeType, listTradeTypes, saveTradeTypeTerms, setCustomerTradeType, tradeTypeOf } from "@/lib/customers/trade-types";

/** BT port wave 1 (posmic price-policy routes, trade types part): customer trade types, the shared `tradetype` switch. */
export const { GET, POST, PUT, PATCH, DELETE } = contractRouter({
  area: "trade-types",
  feature: "tradetype",
  contracts: TRADE_TYPE_CONTRACTS,
  handlers: {
    "tradeTypes.summary": () => customersByTradeType(),
    "tradeTypes.get": () => listTradeTypes(),
    "tradeTypes.terms.save": ({ params, body, audit }) => saveTradeTypeTerms(params.tradeType, body, { audit }),
    "tradeTypes.customers.get": ({ params }) => tradeTypeOf(params.customerId),
    "tradeTypes.customers.save": ({ params, body, audit }) => setCustomerTradeType(params.customerId, body, { audit }),
  },
});
