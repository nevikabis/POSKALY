import type { PortRequest as FastifyRequest } from "@/lib/port-shims/contract-routes";
import {
  CATERING_MONEY_CONTRACTS,
  cateringMoneyAttentionContract,
  cateringMoneyBillContract,
  cateringMoneyCancelPreviewContract,
  cateringMoneyCloseContract,
  cateringMoneyGetContract,
  cateringMoneyRefundContract,
  cateringMoneyScheduleContract,
  cateringMoneyTakeContract,
  cateringMoneyWaiveContract,
} from "@/lib/catering/contracts";
import { registerContractRoute, respond } from "@/lib/port-shims/contract-routes";
import type { CateringActor } from "@/lib/catering/catering-actor";
import { closeEvent, previewEventBill } from "@/lib/catering/close/close-event";
import { previewCancellation } from "@/lib/catering/payments/cancel-settlement";
import { cateringMoneyAttention, payBackEventRefund, readEventPayments, takeEventPayment } from "@/lib/catering/payments/event-receipts";
import { setSchedule, waiveInstalment } from "@/lib/catering/payments/payment-schedule";
import { API_CACHE_CONTROL } from "@/lib/port-shims/contract-routes";
import type { SaleActor } from "@/lib/sales/create-sale";
import { tillActor } from "@/lib/restaurant/api/access";
import { defineModule } from "@/lib/port-shims/contract-routes";

/**
 * BT Catering C2 (D-806; packages/contracts/src/routes/catering-money.ts): an event's money tab (Catering port: no pay links), the cancel
 * dialog's figures, the final bill and the manager's list. Module `catering`, feature `catering.events`. HTTP only: each route
 * calls a core service (packages/core/src/catering/payments, catering/close) with the person's catering actor; the final bill
 * also gets the sale path's actor of the same person (a member at a browser), as the hotel's folio does. Never cached.
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;

interface MoneyActors {
  catering: CateringActor;
  sale: SaleActor;
}

/** Who acts: the till's actor without the till's own key (the contracts named the catering keys). */
async function actorsOf(request: FastifyRequest): Promise<MoneyActors> {
  const actor = await tillActor(request as never, { posAccess: false });
  return {
    catering: {
      operator: { id: actor.operator.id, name: actor.operator.name, isOwner: actor.operator.isOwner, permissions: actor.operator.permissions },
      scope: { locationIds: actor.viewer.scope.locationIds },
      audit: actor.audit,
    },
    sale: { operator: actor.operator, sessionUserId: actor.sessionUserId, audit: actor.audit },
  };
}

async function cateringOf(request: FastifyRequest): Promise<CateringActor> {
  return (await actorsOf(request)).catering;
}

export default defineModule({
  name: "catering-money",
  contracts: CATERING_MONEY_CONTRACTS,
  register(app) {
    registerContractRoute(app, cateringMoneyGetContract, async ({ request, params }) => respond(await readEventPayments(params.id, await cateringOf(request)), NO_STORE));
    registerContractRoute(app, cateringMoneyTakeContract, async ({ request, params, body }) => {
      const actor = await cateringOf(request);
      return respond(
        await takeEventPayment(
          params.id,
          {
            instalmentId: body.instalmentId ?? null,
            amount: body.amount,
            method: body.method,
            reference: body.reference ?? null,
            accountId: body.accountId ?? null,
            day: body.day ?? null,
            note: body.note ?? null,
            clientRequestId: body.clientRequestId,
            registerSessionId: body.registerSessionId ?? null,
          },
          actor,
        ),
        { status: 201, ...NO_STORE },
      );
    });
    registerContractRoute(app, cateringMoneyRefundContract, async ({ request, params, body }) =>
      respond(
        await payBackEventRefund(
          params.id,
          params.rowId,
          { method: body.method, accountId: body.accountId ?? null, reference: body.reference ?? null, allowOverdraw: body.allowOverdraw === true, clientRequestId: body.clientRequestId, registerSessionId: body.registerSessionId ?? null },
          await cateringOf(request),
        ),
        NO_STORE,
      ),
    );
    registerContractRoute(app, cateringMoneyScheduleContract, async ({ request, params, body }) => {
      const actor = await cateringOf(request);
      await setSchedule(params.id, { instalments: body.instalments.map((line) => ({ label: line.label ?? null, dueDay: line.dueDay, amount: line.amount })) }, actor);
      return respond(await readEventPayments(params.id, actor), NO_STORE);
    });
    registerContractRoute(app, cateringMoneyWaiveContract, async ({ request, params, body }) => {
      const actor = await cateringOf(request);
      await waiveInstalment(params.id, params.instalmentId, { reason: body.reason }, actor);
      return respond(await readEventPayments(params.id, actor), NO_STORE);
    });
    registerContractRoute(app, cateringMoneyCancelPreviewContract, async ({ request, params, query }) =>
      respond(await previewCancellation(params.id, query.sessionId ?? null, await cateringOf(request)), NO_STORE),
    );
    registerContractRoute(app, cateringMoneyBillContract, async ({ request, params }) => respond(await previewEventBill(params.id, await cateringOf(request)), NO_STORE));
    registerContractRoute(app, cateringMoneyCloseContract, async ({ request, params, body }) => {
      const actors = await actorsOf(request);
      return respond(
        await closeEvent(
          params.id,
          {
            charges: (body.charges ?? []).map((charge) => ({ code: charge.code, label: charge.label ?? null, amount: charge.amount })),
            serviceCharge: body.serviceCharge ?? null,
            payments: (body.payments ?? []).map((payment) => ({ kind: payment.kind, amount: payment.amount, reference: payment.reference ?? null })),
            onAccount: body.onAccount === true,
            note: body.note ?? null,
            registerSessionId: body.registerSessionId ?? null,
          },
          actors.catering,
          actors.sale,
        ),
        NO_STORE,
      );
    });
    registerContractRoute(app, cateringMoneyAttentionContract, async ({ request }) => respond(await cateringMoneyAttention(await cateringOf(request)), NO_STORE));
  },
});
