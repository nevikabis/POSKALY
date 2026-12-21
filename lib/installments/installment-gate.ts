import { hasPermission } from "@/lib/access/permissions";
import { canAccessLocation, type LocationScope } from "@/lib/access/scope";
import { ApiError, AuthorizationError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { createSystemAuditContext, type AuditContext } from "@/lib/audit";
import { tenantHasFeature } from "@/lib/port-shims/entitlements";
import { featureRefusal } from "@/lib/port-shims/entitlements";
import { isValidId } from "@/lib/ids";

/**
 * CG3 W3-T1 (G7.*, G20.4; Q1 = A; IN-DG Shared "Gates", F8): who may do what with installments, the plan feature that
 * carries them, and the regulated licence.
 *
 *   installments.view        contracts, applications, collections, reports (read)
 *   installments.sell        make and edit an application; the till's "pay in installments"; add a document
 *   installments.approve     approve or decline an application; plans and settings (IN-DG nearest rule)
 *   installments.collect     record a payment, a payment link, an early payoff, log a call
 *   installments.reschedule  reschedule or refinance; waive a late fee
 *   installments.write_off   write a contract off
 *
 * Twice gated (CONTEXT): the plan feature `sales.installments` (REGISTRY's plain `installments`; W3-J adds the catalogue
 * entry under this key) gates every route and service; the permission each route names. Then the law (Q1 = A): where the
 * shop's country regulates installments (Ethiopia, seeded), a live licence recorded by Posmic. **After a lapse only new
 * business stops** (create and approve an application, a till contract, plans, reschedule): reading, collecting, payment
 * links, payoff, write-off and the portal keep working for existing contracts (customers must always be able to pay).
 *
 * The licence is the platform's (`@posify/platform/regulation` `regulatedFeatureStatus`), which core cannot import (the
 * platform depends on core): the platform registers the reader at start (`registerInstallmentLicenceReader`, W3-J wiring
 * beside `registerPlatformEntitlements`). Without a reader (Posify's single business, a unit test) the feature is not
 * regulated: on.
 */

export const INSTALLMENTS_FEATURE = "sales.installments";
export const INSTALLMENTS_MODULE = "sales";
export const INSTALLMENTS_REGULATED_FEATURE = "installments";

export const INSTALLMENT_KEYS = {
  view: "installments.view",
  sell: "installments.sell",
  approve: "installments.approve",
  collect: "installments.collect",
  reschedule: "installments.reschedule",
  writeOff: "installments.write_off",
} as const;
export type InstallmentKey = (typeof INSTALLMENT_KEYS)[keyof typeof INSTALLMENT_KEYS];

/** Someone acting on installments: a member of staff, a customer on the portal, or the system (the job, the webhook). */
export interface InstallmentActor {
  userId: string | null;
  name: string;
  permissions: readonly string[];
  scope: LocationScope;
  audit: AuditContext;
  kind: "member" | "customer" | "system";
}

export function systemInstallmentActor(name = "Installments"): InstallmentActor {
  return { userId: null, name, permissions: Object.values(INSTALLMENT_KEYS), scope: { locationIds: null, registerIds: null }, audit: createSystemAuditContext(), kind: "system" };
}

export function requireInstallmentKey(actor: Pick<InstallmentActor, "permissions">, key: InstallmentKey, words: string): void {
  if (!hasPermission(actor.permissions, key)) {
    const refusal = new AuthorizationError(words);
    refusal.details = { permissions: [key] };
    throw refusal;
  }
}

export function mayInstallment(actor: Pick<InstallmentActor, "permissions">, key: InstallmentKey): boolean {
  return hasPermission(actor.permissions, key);
}

/** Refuses what the plan leaves out: 403 MODULE_DISABLED, as the API's gate answers. */
export async function assertInstallmentsOnPlan(): Promise<void> {
  if (!(await tenantHasFeature(INSTALLMENTS_FEATURE))) throw featureRefusal(INSTALLMENTS_FEATURE, INSTALLMENTS_MODULE);
}

/** A branch the person may work at, else 404 (another branch's records are not named). */
export function assertInstallmentBranch(actor: Pick<InstallmentActor, "scope">, locationId: string, what = "Contract"): void {
  if (!canAccessLocation(actor.scope, locationId)) throw new NotFoundError(what);
}

export function requireId(value: unknown, field: string): string {
  const id = String(value ?? "")
    .trim()
    .toLowerCase();
  if (!isValidId(id)) throw new ValidationError({ [field]: ["Not a record id"] });
  return id;
}

// ── The regulated licence (Q1 = A, F8, IN15) ─────────────────────────────────────────────────────────────────────────

/** `not_regulated`: the country does not regulate installments; `licensed`: a live licence; `needs_licence`: neither. */
export type InstallmentLicenceOutcome = "not_regulated" | "licensed" | "needs_licence";

export interface InstallmentLicenceState {
  outcome: InstallmentLicenceOutcome;
  on: boolean;
  /** The shop's country (ISO alpha-2), null when it has not said. */
  country: string | null;
  /** The newest licence recorded, live or not (IN14's "Licence" card); null when none ever was. */
  licence: { number: string; issuer: string | null; status: string; expiresOn: string | null; revokedAt: string | null } | null;
}

export type InstallmentLicenceReader = (tenantId: number, now: Date) => Promise<InstallmentLicenceState>;

const LICENCE_KEY = Symbol.for("posify.core.installmentLicenceReader");
type WithReader = typeof globalThis & { [LICENCE_KEY]?: InstallmentLicenceReader | null };
const slot = globalThis as WithReader;

/** Installs the platform's reader; returns the one it replaced (tests restore it). */
export function registerInstallmentLicenceReader(reader: InstallmentLicenceReader | null): InstallmentLicenceReader | null {
  const previous = slot[LICENCE_KEY] ?? null;
  slot[LICENCE_KEY] = reader;
  return previous;
}

const NOT_REGULATED: InstallmentLicenceState = { outcome: "not_regulated", on: true, country: null, licence: null };

/** The licence as it stands for the tenant in scope (IN14, IN15's banners). */
export async function installmentLicenceState(now: Date = new Date()): Promise<InstallmentLicenceState> {
  const reader = slot[LICENCE_KEY];
  if (!reader) return NOT_REGULATED;
  // BT port wave 4: Posify has no platform licence register; a shop is never regulated (the reader is never installed).
  const tenantId = 0;
  return reader(tenantId, now);
}

export const REGULATED_LICENCE_REQUIRED = "regulated_licence_required";

/** New business only (create, approve, plans, reschedule, a till contract): refused without a live licence (F8). */
export async function assertInstallmentsLicensed(now: Date = new Date()): Promise<void> {
  const state = await installmentLicenceState(now);
  if (state.on) return;
  const refusal = new ApiError(
    state.country ? `Installments need a licence in ${state.country}. New contracts are paused until the licence is recorded; payments on existing contracts still work.` : "Installments need a licence here.",
    403,
    REGULATED_LICENCE_REQUIRED,
  );
  refusal.details = { feature: INSTALLMENTS_REGULATED_FEATURE, country: state.country, licence: state.licence };
  throw refusal;
}

/** The days before a live licence's end from which IN15's warning shows. */
export const LICENCE_WARNING_DAYS = 30;
