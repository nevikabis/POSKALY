import type { LocationScope } from "@/lib/access/scope";
import { canAccessLocation } from "@/lib/access/scope";
import { hasPermission } from "@/lib/access/permissions";
import { AuthorizationError, NotFoundError } from "@/lib/api/errors";
import type { AuditContext } from "@/lib/audit";
import type { InventoryActor } from "@/lib/inventory/inventory-actor";
import type { PosOperator } from "@/lib/pos/operator";
import type { SaleActor } from "@/lib/sales/create-sale";

/**
 * CG3 W3-T5: who acts on a job card. Built by the API from the till actor (`tillActor`, a member at a browser or a cashier or
 * technician on a paired device) with their branch scope; the system acts for the customer's link (`customer`) and the sweeps
 * (`system`). The gates (`jobs.view`, `jobs.create`, `jobs.update`, `jobs.manage`, `jobs.quote`, `jobs.complete`) are the
 * contract's; the services only check what depends on the data (a branch outside the scope is "not found").
 */
export interface JobActor {
  operator: PosOperator;
  sessionUserId: string;
  scope: LocationScope;
  audit: AuditContext;
  kind: "member" | "operator";
  /** `web` or `till`: kept on the history. */
  channel?: "web" | "till";
}

/** The customer on the quote link, or a sweep: no staff member behind it. */
export interface JobPublicActor {
  kind: "customer" | "system";
  name: string;
  audit: AuditContext;
}

export type JobWriter = JobActor | JobPublicActor;

export const isStaff = (actor: JobWriter): actor is JobActor => actor.kind === "member" || actor.kind === "operator";
export const writerId = (actor: JobWriter): string | null => (isStaff(actor) ? actor.operator.id : null);
export const writerName = (actor: JobWriter): string => (isStaff(actor) ? actor.operator.name : actor.name);
export const writerChannel = (actor: JobWriter): string => (isStaff(actor) ? (actor.channel ?? (actor.kind === "operator" ? "till" : "web")) : actor.kind === "customer" ? "portal" : "system");

/** A job outside the actor's branches is not found (never "forbidden": it does not exist for them). */
export function assertJobScope(actor: JobActor, locationId: string): void {
  if (!canAccessLocation(actor.scope, locationId)) throw new NotFoundError("Job");
}

export function mayManage(actor: JobActor): boolean {
  return actor.operator.isOwner || hasPermission(actor.operator.permissions, "jobs.manage");
}

export function requireManage(actor: JobActor): void {
  if (!mayManage(actor)) throw new AuthorizationError("You need access to jobs. Ask an owner.");
}

export function maySellNegative(actor: JobActor): boolean {
  return actor.operator.isOwner || hasPermission(actor.operator.permissions, "inventory.sell_negative");
}

/** The warranty and stock services take an inventory actor. */
export function inventoryActorOf(actor: JobActor): InventoryActor {
  return {
    userId: actor.operator.id,
    name: actor.operator.name,
    scope: actor.scope,
    permissions: actor.operator.isOwner ? ["inventory.warranty", "inventory.view"] : actor.operator.permissions,
    canViewCost: false,
    audit: actor.audit,
  };
}

export function saleActorOf(actor: JobActor): SaleActor {
  return { operator: actor.operator, sessionUserId: actor.sessionUserId, audit: actor.audit };
}
