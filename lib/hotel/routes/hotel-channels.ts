import type { PortRequest as FastifyRequest } from "@/lib/port-shims/contract-routes";
import {
  HOTEL_CHANNELS_CONTRACTS,
  hotelAgentCreateContract,
  hotelAgentGetContract,
  hotelAgentPayContract,
  hotelAgentsFindContract,
  hotelAgentStatementContract,
  hotelAgentStatusContract,
  hotelAgentUpdateContract,
  hotelChannelCreateContract,
  hotelChannelGetContract,
  hotelChannelMapContract,
  hotelChannelOtaPrepaidContract,
  hotelChannelPayoutContract,
  hotelChannelProvidersContract,
  hotelChannelPushContract,
  hotelChannelReconciliationContract,
  hotelChannelRenewWebhookContract,
  hotelChannelReviewDismissContract,
  hotelChannelReviewGetContract,
  hotelChannelReviewLinkContract,
  hotelChannelReviewRetryContract,
  hotelChannelReviewsFindContract,
  hotelChannelsFindContract,
  hotelChannelUnmapContract,
  hotelChannelUpdateContract,
} from "@/lib/hotel/contracts";
import { registerContractRoute, respond } from "@/lib/port-shims/contract-routes";
import { agentStatement, findAgents, payAgentCommission, readAgent, saveAgent, setAgentStatus } from "@/lib/hotel/agents/agents";
import type { HotelChannelActor } from "@/lib/hotel/channels/channel-access";
import { recordChannelPayout, recordOtaPrepaid } from "@/lib/hotel/channels/channel-payouts";
import { findChannels, listChannelProviders, readChannel, removeChannelMapping, renewChannelWebhook, saveChannel, saveChannelMapping } from "@/lib/hotel/channels/channels";
import { pushBacklog, pushDirtyNights } from "@/lib/hotel/channels/outbound";
import { channelReconciliation } from "@/lib/hotel/channels/reconciliation";
import { dismissReview, findReviews, linkReview, readReview, retryReview } from "@/lib/hotel/channels/reviews";
import { NotFoundError } from "@/lib/api/errors";
import { API_CACHE_CONTROL } from "@/lib/port-shims/contract-routes";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { auditContextOf, memberSession } from "@/lib/port-shims/contract-routes";
import { defineModule } from "@/lib/port-shims/contract-routes";

/**
 * BT Wave 3 Lane H4 Hotel (D-788; packages/contracts/src/routes/hotel-channels.ts): a hotel's travel agents and their commission,
 * channel manager connections and mappings, the inbound review queue, OTA prepaid amounts and payouts, the reconciliation,
 * under the type-only feature `hotel.pms` (the contract gate answers 403 MODULE_DISABLED for another type), and the channel
 * manager's webhook (no session: the token names the business, core checks the signature before any write). Each member route
 * calls a core service with the member's actor. HTTP only. Never cached.
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;

async function actorOf(request: FastifyRequest): Promise<HotelChannelActor> {
  const session = await memberSession(request);
  return { ...inventoryViewerOf(session.user), audit: auditContextOf(request, session.user) };
}

export default defineModule({
  name: "hotel-channels",
  contracts: HOTEL_CHANNELS_CONTRACTS,
  register(app) {
    // Agents.
    registerContractRoute(app, hotelAgentsFindContract, async ({ request, query }) => respond({ agents: await findAgents(query, await actorOf(request)) }, NO_STORE));
    registerContractRoute(app, hotelAgentGetContract, async ({ request, params }) => respond(await readAgent(params.id, await actorOf(request)), NO_STORE));
    registerContractRoute(app, hotelAgentCreateContract, async ({ request, body }) => respond(await saveAgent(null, body, await actorOf(request)), { status: 201, ...NO_STORE }));
    registerContractRoute(app, hotelAgentUpdateContract, async ({ request, params, body }) => respond(await saveAgent(params.id, body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, hotelAgentStatusContract, async ({ request, params, body }) => respond(await setAgentStatus(params.id, body.status, await actorOf(request)), NO_STORE));
    registerContractRoute(app, hotelAgentStatementContract, async ({ request, params, query }) => respond(await agentStatement(params.id, query, await actorOf(request)), NO_STORE));
    registerContractRoute(app, hotelAgentPayContract, async ({ request, params, body }) => respond(await payAgentCommission(params.id, body, await actorOf(request)), { status: 201, ...NO_STORE }));

    // Channels.
    registerContractRoute(app, hotelChannelProvidersContract, async ({ request }) => respond({ providers: listChannelProviders(await actorOf(request)) }, NO_STORE));
    registerContractRoute(app, hotelChannelsFindContract, async ({ request }) => respond({ channels: await findChannels(await actorOf(request)) }, NO_STORE));
    registerContractRoute(app, hotelChannelGetContract, async ({ request, params }) => {
      const channel = await readChannel(params.id, await actorOf(request));
      return respond({ ...channel, backlog: await pushBacklog(channel.id) }, NO_STORE);
    });
    registerContractRoute(app, hotelChannelCreateContract, async ({ request, body }) => respond(await saveChannel(null, body, await actorOf(request)), { status: 201, ...NO_STORE }));
    registerContractRoute(app, hotelChannelUpdateContract, async ({ request, params, body }) => respond(await saveChannel(params.id, body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, hotelChannelRenewWebhookContract, async ({ request, params }) => respond(await renewChannelWebhook(params.id, await actorOf(request)), NO_STORE));
    registerContractRoute(app, hotelChannelMapContract, async ({ request, params, body }) => respond(await saveChannelMapping(params.id, body, await actorOf(request)), { status: 201, ...NO_STORE }));
    registerContractRoute(app, hotelChannelUnmapContract, async ({ request, params }) => respond(await removeChannelMapping(params.id, params.mappingId, await actorOf(request)), NO_STORE));
    registerContractRoute(app, hotelChannelPushContract, async ({ request, params }) => {
      const channel = await readChannel(params.id, await actorOf(request));
      const pushed = await pushDirtyNights({ channelId: channel.id });
      return respond({ ...pushed, backlog: await pushBacklog(channel.id) }, NO_STORE);
    });

    // The review queue.
    registerContractRoute(app, hotelChannelReviewsFindContract, async ({ request, query }) => respond({ reviews: await findReviews(query, await actorOf(request)) }, NO_STORE));
    registerContractRoute(app, hotelChannelReviewGetContract, async ({ request, params }) => respond(await readReview(params.id, await actorOf(request)), NO_STORE));
    registerContractRoute(app, hotelChannelReviewRetryContract, async ({ request, params }) => respond(await retryReview(params.id, await actorOf(request)), NO_STORE));
    registerContractRoute(app, hotelChannelReviewLinkContract, async ({ request, params, body }) => respond(await linkReview(params.id, body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, hotelChannelReviewDismissContract, async ({ request, params, body }) => respond(await dismissReview(params.id, body, await actorOf(request)), NO_STORE));

    // OTA prepaid, payouts, the reconciliation.
    registerContractRoute(app, hotelChannelOtaPrepaidContract, async ({ request, params, body }) => {
      const folio = await recordOtaPrepaid(params.id, body, await actorOf(request));
      return respond({ folioId: folio.id, number: folio.number, version: folio.version, balance: folio.totals.balance }, NO_STORE);
    });
    registerContractRoute(app, hotelChannelPayoutContract, async ({ request, params, body }) => respond(await recordChannelPayout(params.id, body, await actorOf(request)), { status: 201, ...NO_STORE }));
    registerContractRoute(app, hotelChannelReconciliationContract, async ({ request, query }) =>
      respond(await channelReconciliation({ ...query, onlyProblems: query.onlyProblems === "true" }, await actorOf(request)), NO_STORE),
    );

  },
});
