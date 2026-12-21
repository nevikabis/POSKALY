import type { PortRequest as FastifyRequest } from "@/lib/restaurant/api/router";
import {
  WHOLESALE_CREDIT_CONTRACTS,
  wholesaleCreditBlockContract,
  wholesaleCreditBlocksContract,
  wholesaleCreditCustomerContract,
  wholesaleCreditLiftContract,
  wholesaleCreditOverridesContract,
  wholesaleCreditPolicyContract,
  wholesaleCreditPolicySaveContract,
  wholesaleCustomerNoteIssueContract,
  wholesaleCustomerNoteReadContract,
  wholesaleCustomerNotesListContract,
  wholesaleCustomerNoteVoidContract,
  wholesaleSupplierNoteIssueContract,
  wholesaleSupplierNoteReadContract,
  wholesaleSupplierNotesListContract,
  wholesaleSupplierNoteVoidContract,
} from "@/lib/contracts/wave3";
import { registerContractRoute, respond } from "@/lib/restaurant/api/router";
import { NotFoundError } from "@/lib/api/errors";
import { API_CACHE_CONTROL } from "@/lib/http-cache-policy";
import { isValidId } from "@/lib/ids";
import { blockCustomerCredit, liftCustomerCreditBlock, listCreditBlocks, listCreditOverrides, readCreditHoldPolicy, saveCreditHoldPolicy, tillCreditView } from "@/lib/wholesale/credit/credit-hold";
import { getWholesaleNote, issueCustomerNote, issueSupplierNote, listWholesaleNotes, voidWholesaleNote } from "@/lib/wholesale/notes/wholesale-notes";
import { auditContextOf, memberSession } from "@/lib/restaurant/api/access";
import { defineModule } from "@/lib/restaurant/api/router";

/**
 * BT W2 Wholesale (D-764; packages/contracts/src/routes/wholesale-credit.ts): the credit hold's policy, a customer's credit
 * standing (the till's warning), the credit blacklist, the overrides, and customer and supplier credit and debit notes.
 * HTTP only: core checks every rule. Never cached.
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;

async function actorOf(request: FastifyRequest) {
  const session = await memberSession(request);
  const user = session.user as typeof session.user & { isOwner?: boolean };
  return {
    userId: isValidId(user.id) ? user.id.toLowerCase() : null,
    permissions: user.permissions,
    isOwner: user.isOwner === true,
    audit: auditContextOf(request, session.user),
  };
}

/** A note read through the other party's route is not found (a supplier's note is not a customer's). */
async function noteOf(id: string, party: "customer" | "supplier") {
  const note = await getWholesaleNote(id);
  if (note.party !== party) throw new NotFoundError("Note");
  return note;
}

export default defineModule({
  name: "wholesale-credit",
  contracts: WHOLESALE_CREDIT_CONTRACTS,
  register(app) {
    registerContractRoute(app, wholesaleCreditPolicyContract, async () => respond(await readCreditHoldPolicy(), NO_STORE));
    registerContractRoute(app, wholesaleCreditPolicySaveContract, async ({ request, body }) => respond(await saveCreditHoldPolicy(body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, wholesaleCreditCustomerContract, async ({ params }) => respond(await tillCreditView(params.customerId), NO_STORE));
    registerContractRoute(app, wholesaleCreditBlocksContract, async ({ query }) => respond(await listCreditBlocks({ includeLifted: query.includeLifted === "true" }), NO_STORE));
    registerContractRoute(app, wholesaleCreditBlockContract, async ({ request, params, body }) => respond(await blockCustomerCredit(params.customerId, body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, wholesaleCreditLiftContract, async ({ request, params, body }) => respond(await liftCustomerCreditBlock(params.customerId, body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, wholesaleCreditOverridesContract, async ({ query }) => respond(await listCreditOverrides(query.customerId ?? null), NO_STORE));

    registerContractRoute(app, wholesaleCustomerNotesListContract, async ({ query }) => respond(await listWholesaleNotes({ party: "customer", partyId: query.partyId ?? null, invoiceId: query.invoiceId ?? null }), NO_STORE));
    registerContractRoute(app, wholesaleCustomerNoteReadContract, async ({ params }) => respond(await noteOf(params.id, "customer"), NO_STORE));
    registerContractRoute(app, wholesaleCustomerNoteIssueContract, async ({ request, body }) => respond(await issueCustomerNote(body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, wholesaleCustomerNoteVoidContract, async ({ request, params, body }) => {
      await noteOf(params.id, "customer");
      return respond(await voidWholesaleNote(params.id, body, await actorOf(request)), NO_STORE);
    });

    registerContractRoute(app, wholesaleSupplierNotesListContract, async ({ query }) => respond(await listWholesaleNotes({ party: "supplier", partyId: query.partyId ?? null, invoiceId: query.invoiceId ?? null }), NO_STORE));
    registerContractRoute(app, wholesaleSupplierNoteReadContract, async ({ params }) => respond(await noteOf(params.id, "supplier"), NO_STORE));
    registerContractRoute(app, wholesaleSupplierNoteIssueContract, async ({ request, body }) => respond(await issueSupplierNote(body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, wholesaleSupplierNoteVoidContract, async ({ request, params, body }) => {
      await noteOf(params.id, "supplier");
      return respond(await voidWholesaleNote(params.id, body, await actorOf(request)), NO_STORE);
    });
  },
});
