import type { Executor } from "@/lib/pg/transaction";
import { audit, createSystemAuditContext, type AuditContext } from "../audit";
import { AuthorizationError } from "../api/errors";
import { tenantHasFeature } from "@/lib/port-shims/entitlements";
import { DIGITAL_GOODS_FEATURE } from "./digital-rules";

/**
 * CG3 W3-T7: who is acting on digital goods, rentals and fulfilments. The routes' gate has checked the plan feature and the
 * permission (`digital.manage`, `digital.fulfil`, `rentals.manage`); the services below take this so a log row and an audit
 * entry name the person, and the jobs act as `systemDigitalActor`.
 */
export interface DigitalActor {
  userId: string | null;
  name: string | null;
  audit: AuditContext;
}

export const systemDigitalActor = (): DigitalActor => ({ userId: null, name: "System", audit: createSystemAuditContext() });

export const RENTALS_FEATURE = "digital.rentals";

type AuditParams = Parameters<typeof audit>[1];

/**
 * One audit entry. The resource names (`digitalItem`, `codePool`, `codeImport`, `fulfilment`, `rentalItem`, `rental`) join the
 * audit vocabulary in W3-J (join note); the cast keeps this file honest until they do.
 */
export async function auditDigital(
  actor: DigitalActor,
  action: AuditParams["action"],
  resource: "digitalItem" | "codePool" | "codeImport" | "fulfilment" | "rentalItem" | "rental",
  id: string,
  name: string,
  summary: string,
  options: { tx?: Executor; before?: Record<string, unknown>; after?: Record<string, unknown> } = {},
): Promise<void> {
  await audit(
    actor.audit,
    { action, resource: resource as AuditParams["resource"], resourceId: id, resourceName: name, changes: { summary, ...(options.before ? { before: options.before } : {}), ...(options.after ? { after: options.after } : {}) } },
    options.tx ? { tx: options.tx } : {},
  );
}

/** Whether the jobs and the sale hook should work at all for this business (the plan leaves digital goods out: nothing is made). */
export const digitalGoodsOn = (): Promise<boolean> => tenantHasFeature(DIGITAL_GOODS_FEATURE);
export const rentalsOn = (): Promise<boolean> => tenantHasFeature(RENTALS_FEATURE);

export async function assertDigitalOn(): Promise<void> {
  if (!(await digitalGoodsOn())) throw new AuthorizationError("Digital goods are not part of this plan");
}

export async function assertRentalsOn(): Promise<void> {
  if (!(await rentalsOn())) throw new AuthorizationError("Rentals are not part of this plan");
}
