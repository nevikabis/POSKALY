import { ApiClientError } from "./api-client-error";

/**
 * W0.4 (D-187; docs/web-plan.md §2 "Error policy"): what the web does with each refusal the API answers.
 * One table, `POLICY`, keyed by every code of the catalogue (packages/contracts/src/errors.ts
 * `ERROR_CODES`; apps/web/tests/api/error-policy.test.ts holds one case per code); a domain code the
 * catalogue does not list (`PRECONDITION_FAILED`, `ROLE_CHANGED`…) is decided by its status. Pure:
 * `errorPolicyOf` names the action, the screen (or the app's `handleApiError`) acts.
 *
 * A1 (D-196): moved here from apps/web/lib/api/error-policy.ts, so the web app and the admin console
 * (apps/admin) decide every refusal by the one table. What differs is each app's own: where a person
 * signs in again (`createErrorHandler(signInHref)`; the web's names the business). The kit cannot see the
 * catalogue (it does not depend on @posify/contracts), so each app's `lib/api/error-policy.ts` holds this
 * table to `ErrorCode` in its own typecheck: a code without a rule fails both apps'. The imports are
 * relative, so an app's own `@/lib/api/…` never stands in for the kit's files.
 *
 * - 401 session codes: sign in again, with the reason (`/{handle}/login?reason=`).
 * - `AUTHORIZATION_ERROR` (and the refusals like it): a toast for an action, the forbidden page for a page.
 * - `TWO_FACTOR_*`: set up two-step (or turn it on for an Owner's step-up, D-109).
 * - `MODULE_DISABLED`, `PLAN_LIMIT_REACHED`: the plan dialog.
 * - 402 `TENANT_PAST_DUE`, 423 `TENANT_SUSPENDED`: the read-only or the suspended banner.
 * - 409 with `details.retryable`: one retry with the same Idempotency-Key; `REQUEST_IN_PROGRESS`: wait
 *   (`retryAfter`) and send it again (`sendWithRetries`).
 * - 412: "this record changed, reload it".
 * - 422 upload codes and validation: the field errors.
 * - 429: `refusalMessage`, the wait in the page's language.
 * - `TURNSTILE_REQUIRED`: the human check's widget.
 * - `CLIENT_UPGRADE_REQUIRED`: the reload banner (raised by the fetch seam for every call).
 */

export type ErrorAction =
  | { kind: "sign-in"; reason: string }
  | { kind: "forbidden" }
  | { kind: "two-factor-setup" }
  | { kind: "two-factor-step-up"; action: string | null }
  | { kind: "plan"; details: Record<string, unknown> }
  | { kind: "read-only" }
  | { kind: "suspended" }
  | { kind: "retry-same-key"; afterSeconds: number }
  | { kind: "wait-and-retry"; afterSeconds: number }
  | { kind: "reload-record" }
  | { kind: "field-errors"; errors: Record<string, string[]> }
  | { kind: "rate-limited"; afterSeconds: number | null }
  | { kind: "turnstile"; challenge: string | null }
  | { kind: "upgrade" }
  | { kind: "impersonation-ended" }
  | { kind: "operator-pin" }
  | { kind: "device-revoked" }
  | { kind: "resync" }
  | { kind: "not-found" }
  | { kind: "fault"; requestId: string | null }
  | { kind: "message" };

export type ErrorActionKind = ErrorAction["kind"];

/** The facts of a refusal the policy reads. */
export interface Refusal {
  status: number;
  code?: string;
  errors?: Record<string, string[]>;
  details?: Record<string, unknown>;
  retryAfter?: number;
  requestId?: string;
}

export type Rule = (refusal: Refusal) => ErrorAction;

const message: Rule = () => ({ kind: "message" });
const signIn: Rule = (refusal) => ({ kind: "sign-in", reason: refusal.code ?? "AUTHENTICATION_ERROR" });
const forbidden: Rule = () => ({ kind: "forbidden" });
const fieldErrors: Rule = (refusal) => (refusal.errors && Object.keys(refusal.errors).length > 0 ? { kind: "field-errors", errors: refusal.errors } : { kind: "message" });
const rateLimited: Rule = (refusal) => ({ kind: "rate-limited", afterSeconds: refusal.retryAfter ?? null });
const fault: Rule = (refusal) => ({ kind: "fault", requestId: refusal.requestId ?? null });
const plan: Rule = (refusal) => ({ kind: "plan", details: refusal.details ?? {} });
const turnstile: Rule = (refusal) => ({ kind: "turnstile", challenge: typeof refusal.details?.challenge === "string" ? refusal.details.challenge : null });

/** Every catalogue code's action (each app's lib/api/error-policy.ts holds the keys to `ErrorCode`). */
export const POLICY = {
  // Posify's codes (lib/api).
  API_ERROR: message,
  VALIDATION_ERROR: fieldErrors,
  AUTHENTICATION_ERROR: signIn,
  AUTHORIZATION_ERROR: forbidden,
  TWO_FACTOR_SETUP_REQUIRED: () => ({ kind: "two-factor-setup" }),
  DEMO_MODE_READ_ONLY: message,
  NOT_FOUND: () => ({ kind: "not-found" }),
  CONFLICT: (refusal) => (refusal.details?.retryable === true ? { kind: "retry-same-key", afterSeconds: refusal.retryAfter ?? 1 } : { kind: "message" }),
  CURRENCY_RELABEL_BLOCKED: message,
  DUPLICATE_KEY: fieldErrors,
  REQUEST_IN_PROGRESS: (refusal) => ({ kind: "wait-and-retry", afterSeconds: refusal.retryAfter ?? 1 }),
  UNSUPPORTED_MEDIA_TYPE: fault,
  METHOD_NOT_ALLOWED: fault,
  IDEMPOTENCY_KEY_REUSED: message,
  RATE_LIMIT_EXCEEDED: rateLimited,
  INTERNAL_ERROR: fault,
  UNKNOWN_ERROR: fault,
  SERVICE_UNAVAILABLE: (refusal) => (refusal.retryAfter !== undefined ? { kind: "wait-and-retry", afterSeconds: refusal.retryAfter } : fault(refusal)),
  // The hosted platform's.
  PAYLOAD_TOO_LARGE: fieldErrors,
  TENANT_PAST_DUE: () => ({ kind: "read-only" }),
  TENANT_SUSPENDED: () => ({ kind: "suspended" }),
  // A16 (D-354): the shop waits for approval, or was rejected: its sign-in page says so (?reason=, sign-in-reasons.ts).
  TENANT_PENDING_APPROVAL: signIn,
  TENANT_REJECTED: signIn,
  // D-396 (SG-02): the owner closed the business: a page goes to its closed page (the page guard, the fetch seam's
  // signal); an action says so in the server's words.
  TENANT_CLOSED: message,
  // D-332: the till reads the code from its outbox entry and explains the hold; anywhere else the server's message.
  OFFLINE_PROMOTION_REVIEW: () => ({ kind: "message" }),
  MODULE_DISABLED: plan,
  PLAN_LIMIT_REACHED: plan,
  // D-361: the plan and subscription refusals an administrator meets in the console; the server says why.
  PLAN_ARCHIVED: message,
  PLAN_IN_USE: message,
  PLAN_NOT_FOR_SHOP: message,
  SUBSCRIPTION_STATE: message,
  NOTHING_SCHEDULED: message,
  DEVICE_REVOKED: () => ({ kind: "device-revoked" }),
  OPERATOR_TOKEN_EXPIRED: () => ({ kind: "operator-pin" }),
  SYNC_CURSOR_EXPIRED: () => ({ kind: "resync" }),
  CLIENT_UPGRADE_REQUIRED: () => ({ kind: "upgrade" }),
  IDEMPOTENCY_KEY_MISMATCH: fault,
  TENANT_REQUIRED: fault,
  SESSION_EXPIRED: signIn,
  SESSION_REVOKED: signIn,
  ACCESS_ENDED: signIn,
  ACCOUNT_SUSPENDED: signIn,
  OUTSIDE_SIGN_IN_HOURS: signIn,
  OUTSIDE_ROSTER: signIn,
  IMPERSONATION_INVALID: () => ({ kind: "impersonation-ended" }),
  IMPERSONATION_REFUSED: forbidden,
  PASSWORD_BELONGS_TO_PERSON: forbidden,
  TURNSTILE_REQUIRED: turnstile,
  TURNSTILE_FAILED: turnstile,
  INVALID_TOKEN: message,
  INVITATION_WITHDRAWN: message,
  SIGNUP_NOT_FOUND: message,
  SIGNUP_EXPIRED: message,
  SIGNUP_NOT_RETRYABLE: message,
  SETUP_LINK_NOT_VALID: message,
  SETUP_PIN_WRONG: message,
  SETUP_PIN_ENDED: message,
  SIGNUP_CODE_INVALID: fieldErrors,
  ACCOUNT_EXISTS: message,
  PHONE_IN_USE: fieldErrors,
  SIGNUP_REJECTED_BEFORE: message,
  // D-470: the sign-up form says it in its own words (apps/web/lib/signup/signup-refusals.ts).
  SMS_UNAVAILABLE: message,
  // D-563 (PS-SU): the console's sign-up rules; the sign-up form says them in its own words.
  SIGNUPS_CLOSED: message,
  EMAIL_DOMAIN_REFUSED: fieldErrors,
  EMAIL_DISPOSABLE: fieldErrors,
  // A18 (D-356): a shop with sales keeps its currency.
  TENANT_CURRENCY_LOCKED: message,
  HANDLE_INVALID: fieldErrors,
  HANDLE_RESERVED: fieldErrors,
  HANDLE_TAKEN: fieldErrors,
  HANDLE_IMMUTABLE: message,
  BILLING_PROVIDER_UNAVAILABLE: message,
  GATEWAY_ERROR: message,
  // A6 (D-340): the dialogs that send a preview's hash or a price read these themselves; elsewhere the message.
  PREVIEW_STALE: message,
  PLAN_PRICE_CHANGED: message,
  FILE_NOT_ACCEPTED: fieldErrors,
  UPLOAD_MISMATCH: fieldErrors,
  REPLACEMENT_NOT_STARTED: message,
  TWO_FACTOR_CHANGED: message,
  TOTP_NOT_ENABLED: () => ({ kind: "two-factor-setup" }),
  ACCOUNT_TEMPORARILY_LOCKED: rateLimited,
  // A wrong code is the form's answer, not a session's end: these 401s never send anyone to sign in.
  INVALID_CODE: fieldErrors,
  INVALID_BACKUP_CODE: fieldErrors,
  TWO_FACTOR_REQUIRED_FOR_ACTION: (refusal) => ({ kind: "two-factor-step-up", action: typeof refusal.details?.action === "string" ? refusal.details.action : null }),
  // A5 (D-339): the console's administrators. An invitee's refusals are the forbidden page (the console's layout
  // reads `admin.me.get` itself and shows what is left to do); the guards of a write are the server's message.
  ADMIN_INVITATION_PENDING: forbidden,
  ADMIN_INVITATION_EXPIRED: forbidden,
  ADMIN_INVITATION_OPEN: message,
  ADMIN_EXISTS: message,
  SELF_CHANGE: message,
  LAST_OWNER: message,
  // CS-03 (D-386): the console's custom roles.
  ADMIN_ROLE_IN_USE: message,
  // D-389 (CS-E): the shops' backups.
  BACKUP_NOT_READY: message,
  BACKUP_SCHEMA_NEWER: message,
  ADMIN_ROLE_NAME_TAKEN: message,
  ADMIN_ROLE_CHANGED: message,
  // RL (D-652): a plan's or a shop's own request limits saved by someone else since the page read them.
  RATE_LIMITS_CHANGED: message,
  // GOV-R W3-T8: the console's saved reports (the builder words each in its own dialog, UI-SPEC-builder §5, §9).
  SAVED_REPORT_NAME_TAKEN: message,
  SAVED_REPORT_CHANGED: message,
  SAVED_REPORT_NOT_MAPPABLE: message,
  // CS-05 (D-388): the console's leads.
  LEAD_CONTACT_TAKEN: message,
  LEAD_CHANGED: message,
  LEAD_STAGE_LOCKED: message,
  // P04: quotation lifecycle refusals are actionable server messages rather than generic 5xx faults.
  QUOTATION_DATE: message,
  QUOTATION_STATUS: message,
  QUOTATION_EXPIRED: message,
  TAB_OWNED_ELSEWHERE: message,
  DRAWER_OPEN: message,
  // Delivery 2: a remote approval that does not approve the sale, and service jobs' refusals, read as the server says them.
  APPROVAL_REFUSED: message,
  JOB_STAGE_BACKWARD: message,
  JOB_BALANCE_DUE: message,
  JOB_CLOSED: message,
  // D-385 (CS-A): the console's settings pages say these in their own words; elsewhere the server's message.
  SET_ON_SERVER: message,
  SETTINGS_STALE: message,
  GATEWAY_LIVE_REFUSED: message,
  // PS-SEC (D-560): the console does not open from this address: the forbidden page, with the server's message.
  CONSOLE_IP_NOT_ALLOWED: forbidden,
  // A8 (D-342): the refund form's refusals are the server's message (what is left, what to decide first).
  PAYMENT_NOT_CAPTURED: message,
  PAYMENT_HELD: message,
  REFUND_EXCEEDS_PAYMENT: message,
  REFUND_ALREADY_RECORDED: message,
  // RST9 (D-375): a restaurant tab is refused on the generic order routes; a payment found items not yet sent
  // (the pay dialog reads TAB_HAS_UNSENT's lines itself and offers send, skip or cancel).
  RESTAURANT_ORDER: message,
  TAB_HAS_UNSENT: message,
  // CG-09 (D-460): an item out of its menu window now: the server's message names it.
  MENU_ITEM_OFF_HOURS: message,
  // CG-17 (D-463): a seat of a tab paid already.
  SEAT_ALREADY_PAID: message,
  // CG-47 (D-500): a tab paid in parts: the server's sentence says to pay the rest as a part or void the parts.
  TAB_HAS_PARTS: message,
  // CG-34 (D-468): a table's QR code and its orders: the guest's page reads the codes itself; the floor's refusals
  // (decided already, lapsed) are the server's message.
  TABLE_QR_INVALID: () => ({ kind: "not-found" }),
  QR_ITEM_UNAVAILABLE: message,
  QR_REQUEST_MISMATCH: message,
  QR_TABLE_BLOCKED: message,
  QR_TABLE_ORDERS_WAITING: message,
  QR_ORDER_DECIDED: message,
  QR_ORDER_LAPSED: message,
  // CG-35 (D-469): channels and deliveries, said as messages.
  ITEM_NOT_ON_CHANNEL: message,
  // CG-32 (D-465): a recipe on a product that keeps stock: the server's sentence says what to switch off.
  TRACKS_STOCK: message,
  // CG-41 (D-494): a referral refused: the server's sentence says which rule (the till words it from the code).
  REFERRAL_REFUSED: message,
  // CG-46 (D-499): the batch route holds such a write for review; said as it is wherever it is read.
  SYNC_SEQUENCE_CONFLICT: message,
  DELIVERY_MOVE: message,
  DELIVERY_NOT_SENT: message,
  DELIVERY_UNPAID: message,
  DELIVERY_PAID: message,
  DELIVERY_CLOSED: message,
  DELIVERY_FIRED: message,
  DELIVERY_NOT_COLLECTED: message,
  DELIVERY_SHORT: message,
  // RST15 (D-351): the pay-tips dialog says what the person is owed and reads the list again.
  TIP_PAYOUT_OVER_OWED: message,
  // D-410 (W5.T4): a tender correction refused: the server's sentence says why (the Android till words each code itself).
  SALE_PAID_IN_PARTS: message,
  SALE_OTHER_DRAWER: message,
  TENDER_NOT_CORRECTABLE: message,
  // S0-REDS (D-383): a kiosk that is not one (any more) is not found, as its status said before; a claim's
  // refusal and the portal's and a PDF's are the server's message (the claim dialog reads KIOSK_ORDER_TAKEN itself).
  KIOSK_DEVICE_REQUIRED: () => ({ kind: "not-found" }),
  KIOSK_DEVICE_INVALID: () => ({ kind: "not-found" }),
  KIOSK_DEVICE_REVOKED: () => ({ kind: "not-found" }),
  KIOSK_OFF: () => ({ kind: "not-found" }),
  KIOSK_LOCATION_REQUIRED: () => ({ kind: "not-found" }),
  KIOSK_INTAKE_DISABLED: () => ({ kind: "not-found" }),
  KIOSK_ORDER_TAKEN: message,
  KIOSK_CLAIM_LOST: message,
  KIOSK_ORDER_CUTOFF: message,
  KIOSK_REQUEST_MISMATCH: message,
  PORTAL_LINKS_UNAVAILABLE: message,
  PDF_UNAVAILABLE: message,
  // EF-A (D-391): e-invoicing's completeness; the server names what is missing (the setting's form, the till's sale).
  EINVOICING_INCOMPLETE: message,
  EINVOICING_BUYER_TIN_REQUIRED: message,
  // RUX O2: online orders; the till words these, elsewhere the server's message.
  ONLINE_ORDER: message,
  ONLINE_ORDER_STATE: message,
  ONLINE_ORDER_EXPIRED: message,
  ONLINE_STORE_PAUSED: message,
  // OW-B (D-399): the profile's email and ownership cards and the customer's erasure dialog word these themselves; elsewhere the server's message.
  EMAIL_TAKEN: message,
  EMAIL_CHANGE_NOT_STARTED: message,
  OWNERSHIP_OFFER_OPEN: message,
  OWNERSHIP_NOT_ELIGIBLE: message,
  OWNERSHIP_OFFER_CLOSED: message,
  CUSTOMER_ERASE_BLOCKED: message,
  CUSTOMER_ERASED: message,
  // CG-11, CG-13 (D-461): the screen shows the server's sentence (the bill form reads BILL_MATCH_EXCEEDED's details too).
  PO_APPROVAL_SAME_PERSON: message,
  BILL_MATCH_EXCEEDED: message,
  // CG-39 (D-492): the customer page words these itself; elsewhere the server's sentence.
  PORTAL_SIGN_IN_OFF: message,
  PORTAL_CODE_INVALID: message,
  BOOKING_NOT_CANCELLABLE: message,
  // CG-42 (D-495): a campaign's approval and push: the server's sentence (the maker's own approval is a message, not the forbidden page).
  CAMPAIGN_NEEDS_APPROVAL: message,
  CAMPAIGN_OWN_APPROVAL: message,
  CAMPAIGN_CHANGED: message,
  CAMPAIGN_NOT_AWAITING: message,
  CAMPAIGN_APPROVAL_OFF: message,
  PUSH_NOT_READY: message,
  // SP-A (D-502): online payments' refusals are shown as they are said.
  ONLINE_PAYMENTS_OFF: message,
  PAYMENT_TARGET_PAID: message,
  PAYMENT_AMOUNT_OVER_DUE: message,
  PAYMENT_REQUEST_CLOSED: message,
  PAYMATE_REFUND_REFUSED: message,
  // SP-C (D-504): payment at the kiosk and for a table's QR bill.
  KIOSK_ONLINE_PAY_OFF: message,
  QR_PAY_OFF: message,
  QR_BILL_NOTHING: message,
  QR_BILL_AT_TILL: message,
  QR_BILL_CHANGED: message,
  QR_BILL_BEING_PAID: message,
  QR_BILL_PAID: message,
  TAB_NOT_PAID_ONLINE: message,
  TAB_PAID_ONLINE_SHORT: message,
  TAB_PAID_ONLINE_OVER: message,
  // CG3 (W4-J): the fourth wave's refusals; each is explained in the server's words (the till reads OFFLINE_PRICE_REVIEW from its outbox entry, like the promotion one).
  OFFLINE_PRICE_REVIEW: message,
  WRITE_OFF_APPROVAL_REQUIRED: message,
  SUPPORT_ACCESS_REQUIRED: message,
  SSO_REQUIRED: message,
  SSO_DOMAIN_TAKEN: message,
  SSO_DOMAIN_UNVERIFIED: message,
  SSO_TEST_REQUIRED: message,
  SSO_NOT_ON: message,
  RECEIPT_EXPIRED: message,
  CHANNEL_NOT_CONNECTED: message,
  // CG3 (displays, appointments, B2B, payment providers, queue, sales orders, shop subscriptions): each in the server's words.
  BRANCH_QR_OFF: message,
  QR_PAY_FIRST_UNAVAILABLE: message,
  RESOURCE_FULL: message,
  PERSON_BUSY: message,
  NOT_WORKING: message,
  NO_RESOURCE: message,
  RESOURCE_BLOCKED: message,
  B2B_SELF_APPROVAL: message,
  NOT_A_COMPANY: message,
  PROVIDER_NOT_READY: message,
  PROVIDER_FAILING: message,
  QUEUE_SERVICE_PAUSED: message,
  QUEUE_COUNTER_CLOSED: message,
  QUEUE_TICKET_STATE: message,
  QUEUE_RECALL_LIMIT: message,
  BALANCE_CHANGED: message,
  SALES_ORDER_STATUS: message,
  SALES_ORDER_DELIVERY: message,
  SUBSCRIPTION_PREVIEW_STALE: message,
  // TAX-D3a: a registered sale voided without a cancellation ground; the server's words offer the credit note.
  FISCAL_CANCEL_GROUND_REQUIRED: message,
  // TAX W1-T1: a shop's tax write; the server's words say the platform manages it (not the forbidden page).
  TAX_PLATFORM_ONLY: message,
  // D-828 (POS-099): the platform fixed the receipt.
  RECEIPT_LOCKED: message,
  // PS-SEC (D-560): two-step cannot be turned off while the platform's policy requires it.
  TWO_FACTOR_REQUIRED_BY_POLICY: message,
} as const satisfies Record<string, Rule>;

/** A code the table has a rule for. */
export type PolicyCode = keyof typeof POLICY;

/** A domain service's own code (not in the catalogue): its status decides. */
function byStatus(refusal: Refusal): ErrorAction {
  const { status } = refusal;
  if (status === 409 && refusal.details?.retryable === true) return { kind: "retry-same-key", afterSeconds: refusal.retryAfter ?? 1 };
  if (status === 412) return { kind: "reload-record" };
  if (status === 422 || status === 400) return fieldErrors(refusal);
  if (status === 403) return { kind: "forbidden" };
  if (status === 404) return { kind: "not-found" };
  if (status === 429) return rateLimited(refusal);
  if (status >= 500) return fault(refusal);
  return { kind: "message" };
}

/** The facts of whatever a call threw: Posify's ApiClientError, or no answer at all (the network). */
export function refusalOf(error: unknown): Refusal | null {
  if (error instanceof ApiClientError) {
    return { status: error.status, code: error.code, errors: error.errors, details: error.details, retryAfter: error.retryAfter, requestId: error.requestId };
  }
  return null;
}

/** What to do with what a call threw. No answer (offline, a dropped line) is a fault without a request id. */
export function errorPolicyOf(error: unknown): ErrorAction {
  const refusal = refusalOf(error);
  if (!refusal) return { kind: "fault", requestId: null };
  const rule = refusal.code && Object.prototype.hasOwnProperty.call(POLICY, refusal.code) ? POLICY[refusal.code as PolicyCode] : null;
  return rule ? rule(refusal) : byStatus(refusal);
}

/**
 * Sends a write again as the policy allows: once after a retryable 409 (the same Idempotency-Key, so a
 * write that did land is answered, never made twice), and after `REQUEST_IN_PROGRESS` (the first request
 * with that key still running) up to `inProgressTries` times, each after its `retryAfter`. `send` must
 * reuse its key on every call. Anything else is thrown as it came.
 */
export async function sendWithRetries<T>(
  send: () => Promise<T>,
  options: { inProgressTries?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<T> {
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let retriedConflict = false;
  let inProgress = 0;
  for (;;) {
    try {
      return await send();
    } catch (error) {
      const action = errorPolicyOf(error);
      if (action.kind === "retry-same-key" && !retriedConflict) {
        retriedConflict = true;
        await sleep(action.afterSeconds * 1000);
        continue;
      }
      if (action.kind === "wait-and-retry" && inProgress < (options.inProgressTries ?? 5)) {
        inProgress += 1;
        await sleep(action.afterSeconds * 1000);
        continue;
      }
      throw error;
    }
  }
}

/**
 * Where a person goes to sign in again from the page they are on, with the reason (and the page to come
 * back to): each app's own. The web's is the business's sign-in page (`/{handle}/login?reason=…`), the
 * admin console's its one sign-in page (`/login?reason=…`).
 */
export type SignInHref = (reason: string, from: { pathname: string; search?: string }) => string;

/** What `handleApiError` needs from the page: a toast always, the rest where the page has it (W0.7's banners, dialogs). */
export interface ErrorPolicyHandlers {
  toast: (message: string) => void;
  /** The plan dialog (W0.7, W1.2). */
  plan?: (details: Record<string, unknown>) => void;
  /** The human check's widget (W0.6, W1.1). */
  turnstile?: (challenge: string | null) => void;
  /** The two-step set-up (W0.6). */
  twoFactor?: (stepUpAction: string | null) => void;
  /** A document navigation; `window.location.assign` when absent. */
  navigate?: (href: string) => void;
}

export type HandleApiError = (error: unknown, ui: ErrorPolicyHandlers, fallback?: string) => ErrorAction;

/**
 * The policy carried out for a refusal a screen did not handle itself, with the app's own sign-in page:
 * sign-in is a new document there, the rest a toast of the server's message (the field errors' first,
 * the 429's wait) unless the page has the dialog for it. The handler returns the action taken.
 */
export function createErrorHandler(signInHref: SignInHref): HandleApiError {
  return (error, ui, fallback = "Something went wrong.") => carryOut(error, ui, fallback, signInHref);
}

function carryOut(error: unknown, ui: ErrorPolicyHandlers, fallback: string, signInHref: SignInHref): ErrorAction {
  const action = errorPolicyOf(error);
  const text = error instanceof Error && error.message ? error.message : fallback;
  const firstFieldError = action.kind === "field-errors" ? Object.values(action.errors).flat().find((entry) => entry.trim()) : undefined;
  const navigate = ui.navigate ?? ((href: string) => window.location.assign(href));
  switch (action.kind) {
    case "sign-in":
      navigate(signInHref(action.reason, { pathname: window.location.pathname, search: window.location.search }));
      break;
    case "plan":
      if (ui.plan) ui.plan(action.details);
      else ui.toast(text);
      break;
    case "turnstile":
      if (ui.turnstile) ui.turnstile(action.challenge);
      else ui.toast(text);
      break;
    case "two-factor-setup":
    case "two-factor-step-up":
      if (ui.twoFactor) ui.twoFactor(action.kind === "two-factor-step-up" ? action.action : null);
      else ui.toast(text);
      break;
    case "upgrade":
    case "impersonation-ended":
      // The fetch seam has raised the reload banner, or dropped the token and reloads.
      break;
    case "fault":
      ui.toast(action.requestId ? `${fallback} (${action.requestId})` : fallback);
      break;
    case "field-errors":
      ui.toast(firstFieldError ?? text);
      break;
    default:
      ui.toast(text);
  }
  return action;
}
