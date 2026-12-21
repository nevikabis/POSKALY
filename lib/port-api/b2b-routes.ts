import type { PortReply as FastifyReply, PortRequest as FastifyRequest } from "@/lib/restaurant/api/router";
import {
  B2B_CONTRACTS,
  b2bAccountTypeContract,
  b2bApprovalDecideContract,
  b2bApprovalsListContract,
  b2bCartAddContract,
  b2bCartDetailsContract,
  b2bCartGetContract,
  b2bCartSetContract,
  b2bCatalogueContract,
  b2bChooseAccountContract,
  b2bCodeContract,
  b2bCompanyGetContract,
  b2bCompanyOrdersContract,
  b2bCompanyRequestsContract,
  b2bCompanyUpdateContract,
  b2bContactActiveContract,
  b2bContactCreateContract,
  b2bContactsListContract,
  b2bContactUpdateContract,
  b2bHomeContract,
  b2bOrderGetContract,
  b2bOrdersListContract,
  b2bPayContract,
  b2bPlaceOrderContract,
  b2bPortalUserActiveContract,
  b2bPortalUserChangeContract,
  b2bPortalUserInviteContract,
  b2bPortalUserResendContract,
  b2bPortalUsersListContract,
  b2bProductTiersContract,
  b2bQuickOrderCheckContract,
  b2bQuoteAcceptContract,
  b2bQuoteGetContract,
  b2bQuoteRequestAnswerContract,
  b2bQuoteRequestContract,
  b2bQuotesListContract,
  b2bSessionContract,
  b2bSignInContract,
  b2bSignOutContract,
  b2bStatementContract,
} from "@/lib/contracts/wave3";
import { registerContractRoute, respond } from "@/lib/restaurant/api/router";
import { createSystemAuditContext } from "@/lib/audit";
import { quotationActorOf } from "@/lib/sales/quotations/quotations";
import { isValidId } from "@/lib/ids";
import { b2bCatalogue, b2bProductTiers, checkQuickOrder } from "@/lib/b2b/b2b-catalogue";
import { addToCart, decideApproval, listApprovals, placeOrder, readCart, requestQuote, setCartLines, updateCartDetails } from "@/lib/b2b/b2b-orders";
import { acceptQuote, b2bHome, listOrders, listQuotes, payInvoices, readOrder, readQuote, readStatement } from "@/lib/b2b/b2b-reads";
import { B2B_SESSION_COOKIE_PATH, b2bSessionCookieName } from "@/lib/b2b/b2b-token";
import { b2bAccounts, chooseB2bAccount, requestB2bCode, verifyB2bCode } from "@/lib/b2b/b2b-sign-in";
import { requireB2bSession, resolveB2bSession, type B2bKey } from "@/lib/b2b/b2b-session";
import { listCompanyOrders, listCompanyRequests, makeQuotationFromRequest } from "@/lib/b2b/b2b-staff";
import { createContact, listContacts, readCompanyProfile, setAccountType, setContactActive, updateCompanyProfile, updateContact } from "@/lib/b2b/contacts";
import { changePortalUser, invitePortalUser, listPortalUsers, resendInvitation, setPortalUserActive } from "@/lib/b2b/portal-users";
import { API_CACHE_CONTROL } from "@/lib/http-cache-policy";
import { auditContextOf, auditOriginOf, memberSession, requestCookiesOf, tenantOf } from "@/lib/restaurant/api/access";
import { defineModule } from "@/lib/restaurant/api/router";

/**
 * CG3 W3-T10 (G6.4, G13.3, G2.3): company accounts and the B2B portal. HTTP only: the services are core's
 * (`@posify/core/b2b/*`). Two halves:
 *
 * - the business's (`/api/v1/b2b/…`, a member; the contract gate has checked the key and the plan feature);
 * - the company's (`/api/v1/public/b2b/…`, anonymous to the resolver with the business by `X-Tenant-Handle`): this module
 *   reads the business's B2B session cookie and hands the services the raw value, which they open and check again
 *   (the seal, the business, the portal user's token version, the contact's address). Every answer is `no-store`.
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;

async function staffActor(request: FastifyRequest) {
  const session = await memberSession(request);
  return { audit: auditContextOf(request, session.user), userId: isValidId(session.user.id) ? session.user.id.toLowerCase() : null, permissions: session.user.permissions };
}

// BT port: Posify's quotation actor (its scope and name), from the signed-in member.
async function quotationActor(request: FastifyRequest) {
  const session = await memberSession(request);
  return quotationActorOf(request.next, session as unknown as Parameters<typeof quotationActorOf>[1]);
}

/** The company's side: whom the request is for, from the business's B2B cookie. */
function keyOf(request: FastifyRequest): B2bKey {
  const tenant = request.scope.tenant;
  return { session: tenant ? (requestCookiesOf(request).get(b2bSessionCookieName(tenant.handle))?.value ?? null) : null };
}

function cookie(request: FastifyRequest, handle: string, value: string, maxAgeSeconds: number): string {
  // Strict: only the business's own page sends it; http-only: no script reads it; the B2B routes only.
  return `${b2bSessionCookieName(handle)}=${encodeURIComponent(value)}; Path=${B2B_SESSION_COOKIE_PATH}; HttpOnly; SameSite=Strict; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}${request.protocol === "https" ? "; Secure" : ""}`;
}

function setSession(request: FastifyRequest, reply: FastifyReply, handle: string, token: string, expiresAt: Date): void {
  reply.header("set-cookie", cookie(request, handle, token, (expiresAt.getTime() - Date.now()) / 1000));
}

/** The audit of something a company's user did: no person of the business, the request's origin. */
const customerAudit = (request: FastifyRequest) => ({ ...createSystemAuditContext(), origin: auditOriginOf(request) });

const accountView = (accounts: Awaited<ReturnType<typeof b2bAccounts>>) => accounts?.accounts ?? [];

export default defineModule({
  name: "b2b",
  contracts: B2B_CONTRACTS,
  register(app) {
    // ── The business's side ────────────────────────────────────────────────
    registerContractRoute(app, b2bCompanyGetContract, async ({ params }) => respond(await readCompanyProfile(params.id), NO_STORE));
    registerContractRoute(app, b2bCompanyUpdateContract, async ({ request, params, body }) => updateCompanyProfile(params.id, body, await staffActor(request)));
    registerContractRoute(app, b2bAccountTypeContract, async ({ request, params, body }) => setAccountType(params.id, body.accountType, body.profile ?? {}, await staffActor(request)));

    registerContractRoute(app, b2bContactsListContract, async ({ params }) => respond({ items: await listContacts(params.id) }, NO_STORE));
    registerContractRoute(app, b2bContactCreateContract, async ({ request, params, body }) => createContact(params.id, body, await staffActor(request)));
    registerContractRoute(app, b2bContactUpdateContract, async ({ request, params, body }) => updateContact(params.id, body, await staffActor(request)));
    registerContractRoute(app, b2bContactActiveContract, async ({ request, params, body }) => setContactActive(params.id, body.active, await staffActor(request)));

    registerContractRoute(app, b2bPortalUsersListContract, async ({ params }) => respond(await listPortalUsers(params.id), NO_STORE));
    registerContractRoute(app, b2bPortalUserInviteContract, async ({ request, params, body }) => invitePortalUser(params.id, body, await staffActor(request)));
    registerContractRoute(app, b2bPortalUserChangeContract, async ({ request, params, body }) => changePortalUser(params.id, body, await staffActor(request)));
    registerContractRoute(app, b2bPortalUserActiveContract, async ({ request, params, body }) => setPortalUserActive(params.id, body.active, await staffActor(request)));
    registerContractRoute(app, b2bPortalUserResendContract, async ({ request, params, body }) => resendInvitation(params.id, await staffActor(request), body.channel));

    registerContractRoute(app, b2bCompanyRequestsContract, async ({ params }) => respond(await listCompanyRequests(params.id), NO_STORE));
    registerContractRoute(app, b2bCompanyOrdersContract, async ({ params }) => respond(await listCompanyOrders(params.id), NO_STORE));
    registerContractRoute(app, b2bQuoteRequestAnswerContract, async ({ request, params, body }) => makeQuotationFromRequest(params.id, body, await quotationActor(request)));

    // ── The company's side: signing in ─────────────────────────────────────
    registerContractRoute(app, b2bCodeContract, async ({ request, body }) => {
      tenantOf(request);
      return respond(await requestB2bCode({ address: body.address, ip: request.scope.ip ?? null }), NO_STORE);
    });

    registerContractRoute(app, b2bSignInContract, async ({ request, reply, body }) => {
      const tenant = tenantOf(request);
      const session = await verifyB2bCode({ address: body.address, code: body.code, ip: request.scope.ip ?? null, audit: customerAudit(request) });
      setSession(request, reply, tenant.handle, session.token, session.expiresAt);
      return respond({ signedIn: true as const, expiresAt: session.expiresAt.toISOString(), needsChoice: session.portalUserId === null, accounts: session.accounts }, NO_STORE);
    });

    registerContractRoute(app, b2bSignOutContract, async ({ request, reply }) => {
      reply.header("set-cookie", cookie(request, tenantOf(request).handle, "", 0));
      return respond({ signedOut: true as const }, NO_STORE);
    });

    registerContractRoute(app, b2bSessionContract, async ({ request }) => {
      tenantOf(request);
      const key = keyOf(request);
      const listed = await b2bAccounts(key);
      if (!listed) return respond({ signedIn: false as const }, NO_STORE);
      const current = await resolveB2bSession(key);
      return respond(
        {
          signedIn: true as const,
          current: current ? { portalUserId: current.portalUserId, customerId: current.customerId, companyName: current.companyName, contactName: current.contactName, role: current.role, approvalOver: current.approvalOver, companyApprovalOver: current.companyApprovalOver } : null,
          accounts: accountView(listed),
        },
        NO_STORE,
      );
    });

    registerContractRoute(app, b2bChooseAccountContract, async ({ request, reply, body }) => {
      const tenant = tenantOf(request);
      const next = await chooseB2bAccount(keyOf(request), body.portalUserId, { audit: customerAudit(request) });
      setSession(request, reply, tenant.handle, next.token, next.expiresAt);
      return respond({ expiresAt: next.expiresAt.toISOString(), portalUserId: body.portalUserId }, NO_STORE);
    });

    // ── The company's side: reads and orders ───────────────────────────────
    registerContractRoute(app, b2bHomeContract, async ({ request }) => respond(await b2bHome(keyOf(request)), NO_STORE));
    registerContractRoute(app, b2bCatalogueContract, async ({ request, query }) => {
      const session = await requireB2bSession(keyOf(request));
      return respond(await b2bCatalogue(session, { search: query.search, categoryId: query.categoryId, orderedBefore: query.orderedBefore === "true", after: query.after, limit: query.limit }), NO_STORE);
    });
    registerContractRoute(app, b2bProductTiersContract, async ({ request, params }) => {
      const session = await requireB2bSession(keyOf(request));
      return respond(await b2bProductTiers(session, params.id), NO_STORE);
    });
    registerContractRoute(app, b2bQuickOrderCheckContract, async ({ request, body }) => {
      const session = await requireB2bSession(keyOf(request));
      return respond(await checkQuickOrder(session, body.text), NO_STORE);
    });

    registerContractRoute(app, b2bCartGetContract, async ({ request }) => respond(await readCart(keyOf(request)), NO_STORE));
    registerContractRoute(app, b2bCartAddContract, async ({ request, body }) => respond(await addToCart(keyOf(request), body.lines.map((line: { productId: string; variantId?: string | null; qty: number }) => ({ productId: line.productId, variantId: line.variantId ?? null, qty: line.qty }))), NO_STORE));
    registerContractRoute(app, b2bCartSetContract, async ({ request, body }) => respond(await setCartLines(keyOf(request), body.lines), NO_STORE));
    registerContractRoute(app, b2bCartDetailsContract, async ({ request, body }) => respond(await updateCartDetails(keyOf(request), body), NO_STORE));
    registerContractRoute(app, b2bPlaceOrderContract, async ({ request, body }) => respond(await placeOrder(keyOf(request), { requestKey: body.requestKey }), { ...NO_STORE, status: 201 }));
    registerContractRoute(app, b2bQuoteRequestContract, async ({ request, body }) => respond(await requestQuote(keyOf(request), { requestKey: body.requestKey }), { ...NO_STORE, status: 201 }));

    registerContractRoute(app, b2bOrdersListContract, async ({ request, query }) => respond(await listOrders(keyOf(request), { status: query.status, placedBy: query.placedBy }), NO_STORE));
    registerContractRoute(app, b2bOrderGetContract, async ({ request, params }) => respond(await readOrder(keyOf(request), params.id), NO_STORE));

    registerContractRoute(app, b2bApprovalsListContract, async ({ request, query }) => respond(await listApprovals(keyOf(request), query.which), NO_STORE));
    registerContractRoute(app, b2bApprovalDecideContract, async ({ request, params, body }) => respond(await decideApproval(keyOf(request), params.id, body.approve ? { approve: true } : { approve: false, reason: body.reason }), NO_STORE));

    registerContractRoute(app, b2bQuotesListContract, async ({ request }) => respond(await listQuotes(keyOf(request)), NO_STORE));
    registerContractRoute(app, b2bQuoteGetContract, async ({ request, params }) => respond(await readQuote(keyOf(request), params.id), NO_STORE));
    registerContractRoute(app, b2bQuoteAcceptContract, async ({ request, params }) => respond(await acceptQuote(keyOf(request), params.id), NO_STORE));

    registerContractRoute(app, b2bStatementContract, async ({ request }) => respond(await readStatement(keyOf(request)), NO_STORE));
    registerContractRoute(app, b2bPayContract, async ({ request, body }) => respond(await payInvoices(keyOf(request), body.saleIds), NO_STORE));
  },
});
