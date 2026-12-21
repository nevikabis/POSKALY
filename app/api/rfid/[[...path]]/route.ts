import { RFID_CONTRACTS } from "@/lib/contracts/rfid";
import { contractRouter } from "@/lib/contracts/next-router";
import { applyReadToCount, gateRead, listGateEvents, listTags, lookupTags, markTagsSold, readAtBranch, registerTags, voidTags } from "@/lib/rfid/rfid-tags";

/** BT port wave 1 (posmic apps/api/src/modules/rfid): RFID tags, reads and the door gate, the shared `rfid` switch. */
export const { GET, POST, PUT, PATCH, DELETE } = contractRouter({
  area: "rfid",
  feature: "rfid",
  contracts: RFID_CONTRACTS,
  handlers: {
    "rfid.tags.list": ({ query, actor }) =>
      listTags({ locationId: query.locationId ?? null, productId: query.productId ?? null, status: query.status ?? null, limit: query.limit ?? null }, actor),
    "rfid.tags.register": ({ body, actor }) => registerTags(body, actor),
    "rfid.tags.void": ({ body, actor }) => voidTags(body, actor),
    "rfid.tags.sold": ({ body }) => markTagsSold(body),
    "rfid.tags.lookup": ({ body, actor }) => lookupTags(body, actor),
    "rfid.reads.create": ({ body, actor }) => readAtBranch(body, actor),
    "rfid.counts.apply": ({ params, body, actor }) => applyReadToCount(params.id, body, actor),
    "rfid.gate.read": ({ body, actor }) => gateRead(body, actor),
    "rfid.gate.list": ({ query, actor }) =>
      listGateEvents({ locationId: query.locationId ?? null, outcome: query.outcome ?? null, limit: query.limit ?? null }, actor),
  },
});
