import type { PortRequest as FastifyRequest } from "@/lib/port-shims/contract-routes";
import {
  QUEUE_CONTRACTS,
  queueBoardContract,
  queueCallNextContract,
  queueChoicesContract,
  queueConsoleContract,
  queueCounterCloseContract,
  queueCounterCreateContract,
  queueCounterOpenContract,
  queueCounterUpdateContract,
  queueIssueStaffContract,
  queueNoShowContract,
  queueOptionsContract,
  queuePublicIssueContract,
  queuePublicLeaveContract,
  queuePublicTicketContract,
  queueRecallContract,
  queueServiceCreateContract,
  queueServiceUpdateContract,
  queueSettingsUpdateContract,
  queueSetupGetContract,
  queueTransferContract,
} from "@/lib/queue/contracts";
import { registerContractRoute, respond } from "@/lib/port-shims/contract-routes";
import { scopeOf } from "@/lib/access/scope";
import { ApiError } from "@/lib/api/errors";
import { API_CACHE_CONTROL } from "@/lib/port-shims/contract-routes";
import { checkRateLimit } from "@/lib/rate-limit";
import { getClientIP } from "@/lib/api/rate-limit-middleware";
import { createCounter, createService, readQueueSetup, updateCounter, updateQueueSettings, updateService } from "@/lib/queue/queue-setup";
import {
  callNext,
  issueChoices,
  issueTicket,
  leaveTicket,
  noShowTicket,
  readBoard,
  readConsole,
  readPublicTicket,
  recallTicket,
  setCounterOpen,
  transferTicket,
} from "@/lib/queue/queue-tickets";
import { auditContextOf, memberSession } from "@/lib/port-shims/contract-routes";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { defineModule } from "@/lib/port-shims/contract-routes";

/**
 * CG3 W4-T8 (G10.2; OPS-D4 to OPS-D7): the queue (packages/contracts/src/routes/queue.ts). HTTP only: set-up, tickets,
 * the counter console and the board are core's (queue/). Staff routes are a member's (`queue.manage`, `queue.operate`,
 * checked by the contract's gate; a branch outside the member's scope is not found); the public routes reach the
 * business by its handle and are rate limited per network address; the board is a paired `display` device whose branch
 * comes from its device row, never from the request.
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;
const ISSUE_LIMIT = { windowMs: 10 * 60_000, max: 20 };

/** The paired queue board behind a device token: a `display` device whose Shows is the queue board, at a branch. */
export default defineModule({
  name: "queue",
  contracts: QUEUE_CONTRACTS,
  register(app) {
    // ── Set-up ───────────────────────────────────────────────────────────────
    registerContractRoute(app, queueSetupGetContract, async ({ request, query }) => {
      const { user } = await memberSession(request);
      return respond(await readQueueSetup(scopeOf(user), query.locationId), NO_STORE);
    });

    registerContractRoute(app, queueSettingsUpdateContract, async ({ request, body }) => {
      const { user } = await memberSession(request);
      const { locationId, ...input } = body;
      return updateQueueSettings(scopeOf(user), locationId, input, auditContextOf(request, user));
    });

    registerContractRoute(app, queueServiceCreateContract, async ({ request, body }) => {
      const { user } = await memberSession(request);
      const { locationId, ...input } = body;
      return respond(await createService(scopeOf(user), locationId, input, auditContextOf(request, user)), { status: 201 });
    });

    registerContractRoute(app, queueServiceUpdateContract, async ({ request, params, body }) => {
      const { user } = await memberSession(request);
      return updateService(scopeOf(user), params.id, body, auditContextOf(request, user));
    });

    registerContractRoute(app, queueCounterCreateContract, async ({ request, body }) => {
      const { user } = await memberSession(request);
      const { locationId, ...input } = body;
      return respond(await createCounter(scopeOf(user), locationId, input, auditContextOf(request, user)), { status: 201 });
    });

    registerContractRoute(app, queueCounterUpdateContract, async ({ request, params, body }) => {
      const { user } = await memberSession(request);
      return updateCounter(scopeOf(user), params.id, body, auditContextOf(request, user));
    });

    // ── The counter console ──────────────────────────────────────────────────
    registerContractRoute(app, queueConsoleContract, async ({ request, params }) => {
      const { user } = await memberSession(request);
      return respond(await readConsole(scopeOf(user), params.id), NO_STORE);
    });

    registerContractRoute(app, queueOptionsContract, async ({ request, query }) => {
      const { user } = await memberSession(request);
      const { counters, services } = await readQueueSetup(scopeOf(user), query.locationId);
      return respond({ counters, services }, NO_STORE);
    });

    registerContractRoute(app, queueCounterOpenContract, async ({ request, params }) => {
      const { user } = await memberSession(request);
      return setCounterOpen(scopeOf(user), params.id, true, user.id);
    });

    registerContractRoute(app, queueCounterCloseContract, async ({ request, params }) => {
      const { user } = await memberSession(request);
      return setCounterOpen(scopeOf(user), params.id, false, null);
    });

    registerContractRoute(app, queueCallNextContract, async ({ request, params }) => {
      const { user } = await memberSession(request);
      return callNext(scopeOf(user), params.id, user.id);
    });

    registerContractRoute(app, queueRecallContract, async ({ request, params }) => {
      const { user } = await memberSession(request);
      return recallTicket(scopeOf(user), params.id);
    });

    registerContractRoute(app, queueNoShowContract, async ({ request, params }) => {
      const { user } = await memberSession(request);
      return noShowTicket(scopeOf(user), params.id);
    });

    registerContractRoute(app, queueTransferContract, async ({ request, params, body }) => {
      const { user } = await memberSession(request);
      return transferTicket(scopeOf(user), params.id, body.serviceId);
    });

    registerContractRoute(app, queueIssueStaffContract, async ({ request, body }) => {
      await memberSession(request);
      // CLN-B (D-942): the desk may name the patient (a customer, or a typed name).
      return respond(await issueTicket({ locationId: body.locationId, serviceId: body.serviceId, phone: body.phone ?? null, source: "counter", customerId: body.customerId ?? null, name: body.name ?? null }), { status: 201 });
    });

    // ── The public side ──────────────────────────────────────────────────────
    registerContractRoute(app, queueChoicesContract, async ({ request, query }) => {
      return respond(await issueChoices(query.locationId), NO_STORE);
    });

    registerContractRoute(app, queuePublicIssueContract, async ({ request, body }) => {
      const allowance = await checkRateLimit(`queue:issue:${getClientIP(request)}`, ISSUE_LIMIT);
      if (!allowance.allowed) throw new ApiError("Please wait a moment", 429, "RATE_LIMIT_EXCEEDED");
      return respond(await issueTicket({ locationId: body.locationId, serviceId: body.serviceId, phone: body.phone ?? null, source: body.source }), { status: 201, ...NO_STORE });
    });

    registerContractRoute(app, queuePublicTicketContract, async ({ request, params }) => {
      return respond(await readPublicTicket(params.token), NO_STORE);
    });

    registerContractRoute(app, queuePublicLeaveContract, async ({ request, params }) => {
      return respond(await leaveTicket(params.token), NO_STORE);
    });

    // ── The board ────────────────────────────────────────────────────────────
    // BT port: a signed-in browser on the TV reads its branch's board (posmic: a paired display device and its slides).
    registerContractRoute(app, queueBoardContract, async ({ request, query }) => {
      const { user } = await memberSession(request);
      const scope = scopeOf(user);
      if (scope.locationIds && !scope.locationIds.includes(query.locationId)) throw new ApiError("You cannot see this branch", 403, "FORBIDDEN");
      const [view, settings] = await Promise.all([readBoard(query.locationId), getSettingsLean()]);
      const general = settings.general as { businessName?: string; logo?: string | null } | undefined;
      return respond({ ...view, theme: "dark" as const, slides: [], slideSeconds: 8, shop: { name: general?.businessName ?? "", logoUrl: general?.logo ?? null } }, NO_STORE);
    });
  },
});
